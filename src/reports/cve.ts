/**
 * The daily CVE check (PET-770): the homelab's package inventory against OSV and CISA KEV.
 *
 * The inventory is a JSON snapshot that `ansible/playbooks/collect-cve-inventory.yml` in
 * petedio-iac writes. This file only reads it, so a bot on 237 needs no SSH to any host.
 *
 * ⚠ A CLEAN REPORT MUST SAY WHAT IT EXAMINED. "0 findings" after matching 4000 packages and
 * "0 findings" because the snapshot held no hosts must not look alike. A host the collector
 * could not read is listed as unscanned, never counted as clean. A feed that cannot be read
 * marks the report INCOMPLETE; a feed the matching depends on (OSV) throws, so the runner
 * sends a failure DM and the check never reports a green it did not earn.
 *
 * ⚠ fetch HAS NO DEFAULT TIMEOUT. Every call carries one.
 *
 * Container images are listed, not matched: OSV has no image scanner, and the report says so.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { clip } from './snapshot.js';

export const OSV_BASE = 'https://api.osv.dev';
export const KEV_URL = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';
const TIMEOUT_MS = 20_000;
const BATCH = 500;
const DETAIL_CAP = 400;
const DETAIL_CONCURRENCY = 8;
export const STALE_SNAPSHOT_HOURS = 36;
/** A snapshot dated further ahead than this is not trusted (clock skew or a wrong date). */
export const FUTURE_SLACK_HOURS = 1;
/** Whether the snapshot's age is believable enough to file items from it. */
export const snapshotFresh = (ageHours: number): boolean => ageHours <= STALE_SNAPSHOT_HOURS && ageHours >= -FUTURE_SLACK_HOURS;
export const REPORT_CAP = 15;
/** The most PET items one run creates. */
export const FILE_CAP = 5;

const HostSchema = z.object({
  name: z.string().min(1),
  address: z.string().optional(),
  ok: z.boolean(),
  error: z.string().optional(),
  os: z.object({ id: z.string(), version: z.string() }).optional(),
  packages: z.array(z.object({ name: z.string(), version: z.string(), source: z.string().optional(), sourceVersion: z.string().optional() })).default([]),
  images: z.array(z.object({ ref: z.string() })).default([]),
  /** A pinned binary with its OSV identity, e.g. cloudflared as Go `github.com/cloudflare/cloudflared`. */
  apps: z.array(z.object({ name: z.string(), version: z.string(), ecosystem: z.string(), package: z.string() })).default([]),
  /** Why the image list is empty or partial, when the collector could not read it. */
  imagesError: z.string().optional(),
  /** dpkg lines the collector could not split. Those packages were not matched. */
  malformedLines: z.number().default(0),
});
const SnapshotSchema = z.object({ generatedAt: z.string(), hosts: z.array(HostSchema) });
export type HostInventory = z.infer<typeof HostSchema>;
export type InventorySnapshot = z.infer<typeof SnapshotSchema>;

export function parseSnapshot(raw: string): InventorySnapshot {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    throw new Error(`the inventory snapshot is not JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  const parsed = SnapshotSchema.safeParse(json);
  if (!parsed.success) throw new Error(`the inventory snapshot has the wrong shape: ${parsed.error.issues[0]?.message ?? 'unknown'} at ${parsed.error.issues[0]?.path.join('.')}`);
  if (Number.isNaN(Date.parse(parsed.data.generatedAt))) throw new Error('the inventory snapshot has no valid generatedAt');
  return parsed.data;
}

export function readSnapshot(path: string): InventorySnapshot {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`the inventory snapshot cannot be read at ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return parseSnapshot(raw);
}

type Fetch = typeof fetch;

async function json<T>(f: Fetch, what: string, url: string, init?: RequestInit): Promise<T> {
  const res = await f(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export interface Query {
  ecosystem: string;
  name: string;
  version: string;
  /** Host names that run this exact package and version. */
  hosts: Set<string>;
  /** Binary package names behind a Debian source package, for the upgrade command. */
  binaries: Set<string>;
}

const DEBIAN_LIKE = new Set(['debian', 'raspbian']);
/** `Debian:<major>`, or null when the OS is not Debian-like or its version has no numeric major. */
const ecosystemOf = (h: HostInventory): string | null => {
  const major = /^(\d+)/.exec(h.os?.version ?? '')?.[1];
  return h.os && DEBIAN_LIKE.has(h.os.id) && major ? `Debian:${major}` : null;
};

const THIRD_PARTY = /nodesource/i;

/** The OSV queries for the hosts the collector read, deduplicated across hosts. */
export function buildQueries(snap: InventorySnapshot): Query[] {
  const map = new Map<string, Query>();
  const add = (ecosystem: string, name: string, version: string, host: string, binary?: string): void => {
    const key = `${ecosystem}\u0000${name}\u0000${version}`;
    const q = map.get(key) ?? { ecosystem, name, version, hosts: new Set(), binaries: new Set() };
    q.hosts.add(host);
    if (binary) q.binaries.add(binary);
    map.set(key, q);
  };
  for (const h of snap.hosts) {
    if (!h.ok) continue;
    const eco = ecosystemOf(h);
    if (eco) {
      // OSV matches a Debian source package by its source version, which differs from the binary version.
      for (const p of h.packages) {
        // A NodeSource build is not Debian's package: Debian's advisories describe Debian's own nodejs, so they say nothing about it.
        if (THIRD_PARTY.test(p.version)) continue;
        add(eco, (p.source || p.name).split(' ')[0]!, p.sourceVersion || p.version, h.name, p.name);
      }
    }
    // An app on a host the matcher could not read is not matched either, so the host stays unscanned.
    if (eco && h.packages.length > 0) for (const a of h.apps) add(a.ecosystem, a.package, a.version, h.name, a.name);
  }
  return [...map.values()];
}

/**
 * Hosts whose OS packages were queried. Only these count as examined: a host with an unusable
 * VERSION_ID that lists a pinned app would otherwise count as read with its packages skipped.
 */
export const examinedHosts = (snap: InventorySnapshot): Set<string> =>
  new Set(snap.hosts.filter((h) => h.ok && ecosystemOf(h) !== null && h.packages.length > 0).map((h) => h.name));

interface OsvBatchResponse {
  results: { vulns?: { id: string }[]; next_page_token?: string }[];
}

export interface OsvMatch {
  query: Query;
  ids: string[];
}

export async function queryOsv(f: Fetch, queries: Query[]): Promise<{ matches: OsvMatch[]; truncated: number }> {
  const matches: OsvMatch[] = [];
  let truncated = 0;
  for (let i = 0; i < queries.length; i += BATCH) {
    const slice = queries.slice(i, i + BATCH);
    const body = { queries: slice.map((q) => ({ package: { name: q.name, ecosystem: q.ecosystem }, version: q.version })) };
    const res = await json<OsvBatchResponse>(f, 'OSV querybatch', `${OSV_BASE}/v1/querybatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!Array.isArray(res.results) || res.results.length !== slice.length) throw new Error('OSV querybatch returned a different number of results than queries');
    res.results.forEach((r, j) => {
      if (r.next_page_token) truncated++;
      const ids = (r.vulns ?? []).map((v) => v.id);
      if (ids.length) matches.push({ query: slice[j]!, ids });
    });
  }
  return { matches, truncated };
}

interface OsvVuln {
  id: string;
  aliases?: string[];
  /** Debian records name the CVEs they derive from here. */
  upstream?: string[];
  summary?: string;
  severity?: { type?: string; score?: string }[];
  database_specific?: { severity?: string };
  affected?: { package?: { name?: string; ecosystem?: string }; ecosystem_specific?: { urgency?: string }; ranges?: { events?: { introduced?: string; fixed?: string }[] }[] }[];
}

export interface FixRange {
  introduced: string;
  fixed: string;
}

export interface Advisory {
  id: string;
  cves: string[];
  summary: string;
  severity: 'CRITICAL' | 'HIGH' | 'MODERATE' | 'LOW' | 'unrated';
  /** The affected ranges per `ecosystem|package`: introduced (inclusive) and fixed (exclusive). */
  fixed: Map<string, FixRange[]>;
  /** `ecosystem|package` keys that Debian rates `unimportant`: listed as unfixed, but Debian does not treat them as a flaw to fix. */
  unimportant: Set<string>;
}

/** The order of one dpkg version part: letters sort before the end of the string, `~` before everything. */
const order = (c: string | undefined): number => (c === undefined || c === '' ? 0 : c === '~' ? -1 : /\d/.test(c) ? 0 : /[A-Za-z]/.test(c) ? c.charCodeAt(0) : c.charCodeAt(0) + 256);

function cmpPart(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    let diff = 0;
    while ((i < a.length && !/\d/.test(a[i]!)) || (j < b.length && !/\d/.test(b[j]!))) {
      const d = order(a[i]) - order(b[j]);
      if (d !== 0) return d;
      i++;
      j++;
    }
    while (a[i] === '0') i++;
    while (b[j] === '0') j++;
    while (/\d/.test(a[i] ?? '') && /\d/.test(b[j] ?? '')) {
      if (diff === 0) diff = a.charCodeAt(i) - b.charCodeAt(j);
      i++;
      j++;
    }
    if (/\d/.test(a[i] ?? '')) return 1;
    if (/\d/.test(b[j] ?? '')) return -1;
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Compares two Debian-style versions (epoch, upstream, revision). Other ecosystems use the same order, which is close enough to pick the larger fix. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string): [number, string, string] => {
    const colon = v.indexOf(':');
    const epoch = colon > 0 ? Number(v.slice(0, colon)) || 0 : 0;
    const rest = colon > 0 ? v.slice(colon + 1) : v;
    const dash = rest.lastIndexOf('-');
    return [epoch, dash > 0 ? rest.slice(0, dash) : rest, dash > 0 ? rest.slice(dash + 1) : ''];
  };
  const [ea, ua, ra] = split(a);
  const [eb, ub, rb] = split(b);
  return ea - eb || cmpPart(ua, ub) || cmpPart(ra, rb);
}

const SEVERITIES = new Set(['CRITICAL', 'HIGH', 'MODERATE', 'LOW']);

const roundUp = (x: number): number => Math.ceil(Math.round(x * 100000) / 10000) / 10;
const AV: Record<string, number> = { N: 0.85, A: 0.62, L: 0.55, P: 0.2 };
const LOW_HIGH: Record<string, number> = { L: 0.77, H: 0.44 };
const UI: Record<string, number> = { N: 0.85, R: 0.62 };
const CIA: Record<string, number> = { H: 0.56, L: 0.22, N: 0 };

/** The CVSS v3.x base score of a vector string, or null when it is not a v3 vector this can read. */
export function cvss3Score(vector: string): number | null {
  if (!/^CVSS:3\.[01]\//.test(vector)) return null;
  const m = Object.fromEntries(
    vector
      .split('/')
      .slice(1)
      .map((p) => p.split(':') as [string, string]),
  );
  const changed = m.S === 'C';
  const pr = changed ? { N: 0.85, L: 0.68, H: 0.5 }[m.PR as 'N'] : { N: 0.85, L: 0.62, H: 0.27 }[m.PR as 'N'];
  const parts = [AV[m.AV!], LOW_HIGH[m.AC!], pr, UI[m.UI!], CIA[m.C!], CIA[m.I!], CIA[m.A!]];
  if (parts.some((x) => x === undefined) || (m.S !== 'U' && m.S !== 'C')) return null;
  const [av, ac, prv, ui, c, i, a] = parts as number[];
  const iss = 1 - (1 - c!) * (1 - i!) * (1 - a!);
  const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
  if (impact <= 0) return 0;
  const expl = 8.22 * av! * ac! * prv! * ui!;
  return roundUp(Math.min(changed ? 1.08 * (impact + expl) : impact + expl, 10));
}

export function bandOf(score: number): Advisory['severity'] {
  return score >= 9 ? 'CRITICAL' : score >= 7 ? 'HIGH' : score >= 4 ? 'MODERATE' : 'LOW';
}

/** Debian, DSA and DEBIAN-CVE records carry CVSS in the top-level `severity[]`; GHSA records use `database_specific`. */
function severityOf(v: OsvVuln): Advisory['severity'] {
  const named = (v.database_specific?.severity ?? '').toUpperCase();
  if (SEVERITIES.has(named)) return named as Advisory['severity'];
  const scores = (v.severity ?? []).map((x) => cvss3Score(x.score ?? '')).filter((x): x is number => x !== null);
  return scores.length ? bandOf(Math.max(...scores)) : 'unrated';
}

export function toAdvisory(v: OsvVuln): Advisory {
  const fixed = new Map<string, FixRange[]>();
  const unimportant = new Set<string>();
  for (const a of v.affected ?? []) {
    if (!a.package?.name || !a.package.ecosystem) continue;
    const key = `${a.package.ecosystem}|${a.package.name}`;
    if ((a.ecosystem_specific?.urgency ?? '').toLowerCase() === 'unimportant') unimportant.add(key);
    // Keep each range's bounds: a branch fixed at 2.3 says nothing about an install at 1.2.
    for (const r of a.ranges ?? []) {
      let introduced = '0';
      for (const e of r.events ?? []) {
        if (e.introduced !== undefined) introduced = e.introduced;
        if (e.fixed) fixed.set(key, [...(fixed.get(key) ?? []), { introduced, fixed: e.fixed }]);
      }
    }
  }
  return {
    id: v.id,
    cves: [v.id, ...(v.aliases ?? []), ...(v.upstream ?? [])].filter((x) => /^CVE-\d{4}-\d+$/.test(x)),
    summary: v.summary ?? '',
    severity: severityOf(v),
    fixed,
    unimportant,
  };
}

const cveInId = (id: string): string | null => /CVE-\d{4}-\d+/.exec(id)?.[0] ?? null;

/** Puts the advisories whose id names a KEV entry first, so the fetch cap never drops an exploited one. */
export function orderForFetch(ids: string[], kev: Set<string> | null): string[] {
  const hot = (id: string): number => (kev && kev.has(cveInId(id) ?? '') ? 0 : 1);
  return [...ids].sort((a, b) => hot(a) - hot(b) || a.localeCompare(b));
}

export async function fetchAdvisories(f: Fetch, ids: string[]): Promise<{ byId: Map<string, Advisory>; failed: string[]; skipped: number }> {
  const byId = new Map<string, Advisory>();
  const failed: string[] = [];
  const todo = ids.slice(0, DETAIL_CAP);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < todo.length) {
      const id = todo[next++]!;
      try {
        byId.set(id, toAdvisory(await json<OsvVuln>(f, `OSV ${id}`, `${OSV_BASE}/v1/vulns/${encodeURIComponent(id)}`)));
      } catch {
        failed.push(id);
      }
    }
  };
  await Promise.all(Array.from({ length: DETAIL_CONCURRENCY }, worker));
  return { byId, failed, skipped: Math.max(0, ids.length - DETAIL_CAP) };
}

export async function fetchKev(f: Fetch): Promise<Set<string>> {
  const res = await json<{ vulnerabilities?: { cveID: string }[] }>(f, 'CISA KEV', KEV_URL);
  if (!Array.isArray(res.vulnerabilities) || res.vulnerabilities.length === 0) throw new Error('CISA KEV: the catalog held no entries');
  return new Set(res.vulnerabilities.map((v) => v.cveID));
}

export interface Finding {
  /** Stable across days, so a filed item is not filed twice. */
  key: string;
  ecosystem: string;
  package: string;
  installed: string;
  /** The highest fixed version across the advisories that have a fix; installing it fixes all of those. */
  fixed: string | null;
  /** Advisories that have no fix for this package. The `fixed` upgrade does not close them. */
  unfixed: string[];
  hosts: string[];
  binaries: string[];
  advisories: string[];
  cves: string[];
  /** CISA lists an advisory that has a fix. Set only from fixed advisories, so `fixed` closes it. */
  kev: boolean;
  /** CISA lists an advisory that has no fix. The `fixed` upgrade does not close it. */
  kevUnfixed: boolean;
  /** The CVE ids that CISA lists among this finding's advisories. */
  kevCves: string[];
  /** Unfixed KEV CVEs that Debian rates unimportant: kept off the page, counted in the gaps. */
  kevUnimportant: string[];
  /** The highest severity among the advisories that have a fix. */
  severity: Advisory['severity'];
  summary: string;
}

const RANK: Record<Advisory['severity'], number> = { CRITICAL: 4, HIGH: 3, MODERATE: 2, LOW: 1, unrated: 0 };

/**
 * Folds matches into one finding per package and installed version. The key leaves the fixed
 * version out on purpose: it is the item's dedup key, and a fixed version that changes between
 * days must not file the same upgrade twice. An exploited finding keys apart from the same
 * package unexploited, so a later KEV listing files its own item.
 *
 * `fixed` is the highest fixed version among the advisories that have one: installing it fixes
 * all of them. An advisory with no fix stays in `unfixed`, so it never inherits another's fix.
 */
export function buildFindings(matches: OsvMatch[], advisories: Map<string, Advisory>, kev: Set<string> | null): Finding[] {
  const out = new Map<string, Finding>();
  // Unfixed advisories wait here: one whose every CVE another advisory of the same package fixes is not open.
  const pending = new Map<string, Advisory>();
  const covered = new Set<string>();
  for (const m of matches) {
    for (const id of m.ids) {
      const adv = advisories.get(id);
      if (!adv) continue;
      const key = `${m.query.ecosystem}|${m.query.name}|${m.query.version}`;
      const f =
        out.get(key) ??
        ({
          key,
          ecosystem: m.query.ecosystem,
          package: m.query.name,
          installed: m.query.version,
          fixed: null,
          unfixed: [],
          hosts: [...m.query.hosts].sort(),
          binaries: [...m.query.binaries].sort(),
          advisories: [],
          cves: [],
          kev: false,
          kevUnfixed: false,
          kevCves: [],
          kevUnimportant: [],
          severity: 'unrated',
          summary: '',
        } satisfies Finding);
      // Only the ranges that cover the installed version count: another branch's fix is not this install's.
      const fixes = (adv.fixed.get(`${m.query.ecosystem}|${m.query.name}`) ?? [])
        .filter((r) => compareVersions(m.query.version, r.introduced) >= 0 && compareVersions(m.query.version, r.fixed) < 0)
        .map((r) => r.fixed);
      f.advisories.push(id);
      for (const c of adv.cves) if (!f.cves.includes(c)) f.cves.push(c);
      if (!f.summary && adv.summary) f.summary = adv.summary;
      const listed = kev === null ? [] : adv.cves.filter((c) => kev.has(c));
      for (const c of listed) if (!f.kevCves.includes(c)) f.kevCves.push(c);
      if (fixes.length === 0) {
        f.unfixed.push(id);
        pending.set(id, adv);
      } else {
        for (const v of fixes) if (f.fixed === null || compareVersions(v, f.fixed) > 0) f.fixed = v;
        for (const c of adv.cves) covered.add(`${key}\u0000${c}`);
        if (listed.length > 0) f.kev = true;
        if (RANK[adv.severity] > RANK[f.severity]) f.severity = adv.severity;
      }
      out.set(key, f);
    }
  }
  for (const f of out.values()) {
    f.unfixed = f.unfixed.filter((id) => {
      const adv = pending.get(id)!;
      return adv.cves.length === 0 || adv.cves.some((c) => !covered.has(`${f.key}\u0000${c}`));
    });
    const open = f.unfixed.map((id) => pending.get(id)!);
    // An exploited advisory with no fix is open only when a CVE of it no fixed advisory covers.
    // Debian rates some old KEV entries `unimportant` and never fixes them: they stay in the "no fix" count, not on the page.
    const exploited = (a: Advisory): boolean => !a.unimportant.has(`${f.ecosystem}|${f.package}`) && a.cves.some((c) => f.kevCves.includes(c) && !covered.has(`${f.key}\u0000${c}`));
    f.kevUnfixed = open.some(exploited);
    for (const a of open) if (a.unimportant.has(`${f.ecosystem}|${f.package}`)) for (const c of a.cves) if (f.kevCves.includes(c) && !f.kevUnimportant.includes(c)) f.kevUnimportant.push(c);
    f.unfixed.sort((a, b) => Number(exploited(pending.get(b)!)) - Number(exploited(pending.get(a)!)));
  }
  for (const f of out.values()) if (f.kev) f.key = `${f.key}|kev`;
  return [...out.values()];
}

/** What deserves Pedro's eyes: exploited in the wild, or high severity with a fix to apply. */
export const isActionable = (f: Finding): boolean => f.kev || f.kevUnfixed || (f.fixed !== null && RANK[f.severity] >= RANK.HIGH);

/** An actionable finding with an upgrade that closes it; these are the ones the filing step may file. */
export const isFileable = (f: Finding): boolean => f.fixed !== null && (f.kev || RANK[f.severity] >= RANK.HIGH);

export function sortFindings(fs: Finding[]): Finding[] {
  return [...fs].sort(
    (a, b) => Number(b.kev || b.kevUnfixed) - Number(a.kev || a.kevUnfixed) || RANK[b.severity] - RANK[a.severity] || b.hosts.length - a.hosts.length || a.package.localeCompare(b.package),
  );
}

export function upgradeHint(f: Finding): string {
  if (!f.fixed) return f.kevUnfixed ? 'exploited, and no fixed version is published: mitigate or isolate the host' : 'no fixed version published yet';
  // The unfixed list puts an exploited advisory first, so the first id names it.
  const open = f.unfixed.length
    ? `; does not close ${f.unfixed.length} ${f.unfixed.length === 1 ? 'advisory' : 'advisories'} with no fix (${f.unfixed.slice(0, 2).join(', ')}${f.unfixed.length > 2 ? ', …' : ''})${f.kevUnfixed ? `, exploited: ${f.unfixed[0]}` : ''}`
    : '';
  // `--only-upgrade` skips a binary a host does not have, so the union across hosts is safe to list.
  const shown = f.binaries.slice(0, 12);
  const more = f.binaries.length > shown.length ? `, plus ${f.binaries.length - shown.length} more binaries of source package ${f.package}` : '';
  if (f.ecosystem.startsWith('Debian')) return `\`apt-get install --only-upgrade ${shown.join(' ') || f.package}\` (fixed in ${f.fixed}${open}${more})`;
  return `pin ${f.package} at ${f.fixed} or later in petedio-iac${open}`;
}

export interface CveRun {
  snapshot: InventorySnapshot;
  hostsRead: number;
  hostsUnread: { name: string; error: string }[];
  queries: number;
  uniqueAdvisories: number;
  advisoriesFetched: number;
  /** Gaps that make the findings unreliable: filing waits for a run without them. */
  advisoryGaps: string[];
  /** Gaps that leave something unexamined but do not change what was found. */
  inventoryGaps: string[];
  kevSize: number | null;
  kevError: string | null;
  truncated: number;
  imageCount: number;
  findings: Finding[];
  snapshotAgeHours: number;
}

export async function runCveCheck(snapshot: InventorySnapshot, now: Date, f: Fetch = fetch): Promise<CveRun> {
  if (snapshot.hosts.length === 0) throw new Error('the inventory snapshot lists no hosts, so nothing was examined');
  const queries = buildQueries(snapshot);
  const examined = examinedHosts(snapshot);
  if (queries.length === 0 || examined.size === 0) throw new Error('no host produced a package that OSV can match (unread hosts, unsupported OS or no packages), so nothing was examined');
  const readHosts = snapshot.hosts.filter((h) => examined.has(h.name));
  const { matches, truncated } = await queryOsv(f, queries);
  const ids = [...new Set(matches.flatMap((m) => m.ids))];
  let kev: Set<string> | null = null;
  let kevError: string | null = null;
  try {
    kev = await fetchKev(f);
  } catch (err) {
    kevError = err instanceof Error ? err.message : String(err);
  }
  const { byId, failed, skipped } = await fetchAdvisories(f, orderForFetch(ids, kev));
  const advisoryGaps: string[] = [];
  const inventoryGaps: string[] = [];
  for (const h of readHosts) {
    const fallback = h.packages.filter((p) => !p.sourceVersion).length;
    if (fallback > 0) advisoryGaps.push(`${h.name}: ${fallback} packages had no source version, so the binary version was matched and the result may be wrong`);
  }
  for (const h of readHosts) if (h.imagesError) inventoryGaps.push(`${h.name}: the image list could not be read (${clip(h.imagesError, 80)})`);
  for (const h of readHosts) if (h.malformedLines > 0) inventoryGaps.push(`${h.name}: ${h.malformedLines} package lines could not be read, so those packages were not matched`);
  if (failed.length) advisoryGaps.push(`${failed.length} advisories could not be fetched (${failed.slice(0, 3).join(', ')}${failed.length > 3 ? ', …' : ''})`);
  const thirdParty = readHosts.reduce((n, h) => n + h.packages.filter((p) => THIRD_PARTY.test(p.version)).length, 0);
  if (thirdParty) inventoryGaps.push(`${thirdParty} NodeSource packages were not matched: Debian advisories do not describe NodeSource builds`);
  const findings = sortFindings(buildFindings(matches, byId, kev));
  const quieted = findings.reduce((n, x) => n + x.kevUnimportant.length, 0);
  if (quieted) inventoryGaps.push(`${quieted} exploited-listed advisories were not paged because Debian rates them unimportant`);
  if (skipped) advisoryGaps.push(`${skipped} advisories were not fetched because the daily cap is ${DETAIL_CAP} (advisories whose id names a KEV entry went first)`);
  return {
    snapshot,
    hostsRead: readHosts.length,
    hostsUnread: snapshot.hosts
      .filter((h) => !readHosts.includes(h))
      .map((h) => ({
        name: h.name,
        error: !h.ok ? (h.error ?? 'no reason recorded') : ecosystemOf(h) === null ? `OS "${h.os?.id ?? 'unknown'}" is not one the matcher supports` : 'it listed no installed packages',
      })),
    queries: queries.length,
    uniqueAdvisories: ids.length,
    advisoriesFetched: byId.size,
    advisoryGaps,
    inventoryGaps,
    kevSize: kev?.size ?? null,
    kevError,
    truncated,
    imageCount: readHosts.reduce((n, h) => n + h.images.length, 0),
    findings,
    snapshotAgeHours: (now.getTime() - Date.parse(snapshot.generatedAt)) / 3_600_000,
  };
}

/** What the filing step did, so the DM never hides a dedup, a cap or a failure. */
export interface Filing {
  enabled: boolean;
  created: string[];
  existing: number;
  /** Candidates not tried because the daily cap of created items was reached. */
  overCap: number;
  gaps: string[];
}

export const NO_FILING: Filing = { enabled: false, created: [], existing: 0, overCap: 0, gaps: [] };
const GAP_LINES = 10;

/**
 * The Discord text. Null means nothing needs Pedro, so nothing is sent: the dashboard CVE page
 * holds the full record (examined counts, gaps, every finding) from the same run. A page needs a
 * real exploited finding, or an inventory too old to trust.
 */
export function buildCvePage(run: CveRun, day: string, filing: Filing = NO_FILING): string | null {
  const exploited = run.findings.filter((x) => x.kev || x.kevUnfixed);
  const stale = run.snapshotAgeHours > STALE_SNAPSHOT_HOURS;
  // A feed that failed cannot say "none exploited", so it pages like a finding.
  // The daily cap is expected (KEV advisories are fetched first); a failed fetch or a binary-version match is not.
  const unreliable = run.advisoryGaps.filter((g) => !/daily cap/.test(g));
  const unreadHosts = run.hostsUnread.filter((h) => !/is not one the matcher supports/.test(h.error));
  const future = !snapshotFresh(run.snapshotAgeHours) && !stale;
  const blind = unreliable.length > 0 || unreadHosts.length > 0 || future || run.truncated > 0;
  if (exploited.length === 0 && !stale && !run.kevError && !blind) return null;
  const lines = [`**CVE check ${day}: ${exploited.length} exploited**`];
  if (run.kevError) lines.push(`${run.kevError}, so nothing is marked as exploited.`);
  for (const x of exploited.slice(0, 5)) {
    const hosts = x.hosts.length > 3 ? `${x.hosts.slice(0, 3).join(', ')} +${x.hosts.length - 3}` : x.hosts.join(', ');
    lines.push(`- \`${x.package}\` on ${hosts}: ${x.kevCves[0] ?? x.cves[0] ?? x.advisories[0]}. ${upgradeHint(x)}`);
  }
  if (exploited.length > 5) lines.push(`- … ${exploited.length - 5} more`);
  if (blind) lines.push(`Part of the scan failed: ${[...unreliable.map((g) => clip(g, 90)), ...unreadHosts.map((h) => `${h.name} unread`), run.truncated ? 'OSV answers were paged' : null, future ? 'inventory is dated in the future' : null].filter(Boolean).slice(0, 3).join('; ')}.`);
  if (stale) lines.push(`Inventory is ${Math.round(run.snapshotAgeHours / 24)} days old, so this may be out of date.`);
  if (filing.enabled && (filing.created.length || filing.gaps.length || filing.overCap)) {
    const parts = [filing.created.length ? `filed ${filing.created.join(', ')}` : null, filing.overCap ? `${filing.overCap} not tried (daily cap)` : null, ...filing.gaps].filter(Boolean);
    lines.push(`Items: ${parts.join('; ')}.`);
  }
  lines.push('Full list: dashboard CVE page.');
  return lines.join('\n');
}

export function buildCveReport(run: CveRun, day: string, filing: Filing = NO_FILING): string {
  const actionable = run.findings.filter(isActionable);
  const fixable = run.findings.filter((x) => x.fixed !== null && !isActionable(x));
  const unratedFix = fixable.filter((x) => x.severity === 'unrated').length;
  // Filing's gaps come first: they say why nothing was filed, and the cap below drops the tail.
  const gaps = [...filing.gaps, ...run.advisoryGaps, ...run.inventoryGaps];
  for (const h of run.hostsUnread) gaps.push(`${h.name} was not scanned: ${clip(h.error, 100)}`);
  if (run.kevError) gaps.push(`${run.kevError}, so nothing is marked as exploited`);
  if (run.truncated) gaps.push(`${run.truncated} OSV answers were paged and only the first page was read`);
  if (run.snapshotAgeHours < -FUTURE_SLACK_HOURS) gaps.push(`the inventory is dated ${Math.round(-run.snapshotAgeHours)} hours in the future, so its age cannot be trusted`);
  if (run.snapshotAgeHours > STALE_SNAPSHOT_HOURS) gaps.push(`the inventory is ${Math.round(run.snapshotAgeHours)} hours old, so installed versions may have changed`);

  const lines = [
    `${gaps.length ? '⚠ INCOMPLETE ' : ''}**CVE check, ${day}**`,
    `Examined ${run.hostsRead} of ${run.snapshot.hosts.length} hosts, ${run.queries} package versions, ${run.uniqueAdvisories} advisories (${run.advisoriesFetched} read), ${run.kevSize ?? 'no'} CISA KEV entries. Inventory age ${Math.round(run.snapshotAgeHours)} h. ${run.imageCount} container images are listed but not matched (no image scanner). Filing: ${filing.enabled ? 'on' : 'off'}.`,
    '',
    `**Act on (${actionable.length})**`,
  ];
  if (actionable.length === 0) lines.push(`- none of the ${run.findings.length} matched findings is exploited or high severity with a fix`);
  for (const x of actionable.slice(0, REPORT_CAP)) {
    const tag = [x.kev || x.kevUnfixed ? 'KEV' : null, x.severity !== 'unrated' ? x.severity : null].filter(Boolean).join(' ');
    lines.push(`- ${tag ? `**${tag}** ` : ''}\`${x.package}\` ${x.installed} on ${x.hosts.join(', ')}: ${x.cves.slice(0, 3).join(', ') || x.advisories[0]}${x.cves.length > 3 ? ` +${x.cves.length - 3}` : ''}. ${upgradeHint(x)}`);
  }
  if (actionable.length > REPORT_CAP) lines.push(`- … ${actionable.length - REPORT_CAP} more not shown`);
  lines.push(
    '',
    `Fix available, lower severity: ${fixable.length - unratedFix}. Fix available, severity unrated: ${unratedFix}. No fix published: ${run.findings.length - actionable.length - fixable.length}.`,
  );
  if (filing.enabled) {
    const parts = [`filed ${filing.created.length ? filing.created.join(', ') : 'none'}`, `already filed ${filing.existing}`];
    if (filing.overCap) parts.push(`not tried, daily cap of ${FILE_CAP} reached: ${filing.overCap}`);
    lines.push('', `**Items:** ${parts.join('; ')}.`);
  }
  if (gaps.length) {
    lines.push('', '**Not checked**', ...gaps.slice(0, GAP_LINES).map((g) => `- ${g}`));
    if (gaps.length > GAP_LINES) lines.push(`- … ${gaps.length - GAP_LINES} more`);
  }
  return lines.join('\n');
}
