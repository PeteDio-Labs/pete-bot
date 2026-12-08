/**
 * Bazarr for the media assistant (PET-869): two reads and one write.
 *
 * `check_subtitles` and `find_subtitles` are read tools the model may call. `searchMissing` is NOT
 * a tool. Only POST /v1/media/act reaches it, after you tapped Confirm in Discord.
 *
 * ⚠ BAZARR'S API NEEDS THE KEY FOR EVERY CALL (401 without it, MED-3), sent as X-API-KEY.
 * The key lives in lab-agent's env and never reaches pete-bot, the model or a log line.
 *
 * ⚠ THE WRITE IS ONE ACTION ON ONE ITEM. `search-missing` on a series id or `search-missing`
 * on a movie id asks the enabled providers for subtitles the item lacks. It deletes and
 * replaces nothing. The id must be a whole number found by find_subtitles, never a title.
 *
 * ⚠ A FAILED CALL IS AN ERROR. A 401, a timeout or a non-JSON body throws, so it never
 * reads as "no subtitles missing". OpenSubtitles.com's free tier stops at 20 downloads a
 * day (vault 222-bazarr), so a search that finds nothing may be a spent quota; status says so.
 */
import { z } from 'zod';
import { fetchWithTimeout, LabToolError, type LabTool } from './types.js';

export interface BazarrConfig {
  /** Such as http://192.168.50.222:6767 */
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export type BazarrKind = 'series' | 'movie';

async function get(cfg: BazarrConfig, path: string): Promise<unknown> {
  const res = await fetchWithTimeout(
    cfg.fetch ?? fetch,
    `${cfg.baseUrl.replace(/\/$/, '')}${path}`,
    { method: 'GET', headers: { 'x-api-key': cfg.apiKey }, redirect: 'error' },
    cfg.timeoutMs ?? 15_000,
    'bazarr',
  );
  if (res.status === 401 || res.status === 403) throw new LabToolError(`bazarr refused the lab-agent key (HTTP ${res.status})`);
  if (!res.ok) throw new LabToolError(`bazarr answered HTTP ${res.status} for ${path.split('?')[0]}`);
  try {
    return await res.json();
  } catch {
    throw new LabToolError(`bazarr answered ${path.split('?')[0]} with a body that is not JSON`);
  }
}

export interface Item {
  kind: BazarrKind;
  id: number;
  title: string;
  missing: number;
  /** Movies only: the release year, when Bazarr gives one. */
  year?: number;
}

function rows(body: unknown, what: string): Array<Record<string, unknown>> {
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data)) throw new LabToolError(`bazarr answered ${what} with no data list`);
  return data as Array<Record<string, unknown>>;
}

/** Every series and movie, with its missing-subtitle count. Bazarr holds under 200 here. */
export async function listItems(cfg: BazarrConfig): Promise<Item[]> {
  const [series, movies] = await Promise.all([get(cfg, '/api/series?start=0&length=-1'), get(cfg, '/api/movies?start=0&length=-1')]);
  const out: Item[] = [];
  for (const r of rows(series, '/api/series')) {
    if (typeof r.sonarrSeriesId === 'number' && typeof r.title === 'string') {
      out.push({ kind: 'series', id: r.sonarrSeriesId, title: r.title, missing: Number(r.episodeMissingCount ?? 0) });
    }
  }
  for (const r of rows(movies, '/api/movies')) {
    if (typeof r.radarrId === 'number' && typeof r.title === 'string') {
      const year = Number(r.year);
      out.push({ kind: 'movie', id: r.radarrId, title: r.title, missing: Array.isArray(r.missing_subtitles) ? r.missing_subtitles.length : 0, ...(Number.isInteger(year) && year > 1800 ? { year } : {}) });
    }
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Spaces and punctuation removed, so "Yellow Jackets" and "Yellowjackets" compare equal. */
const compact = (s: string) => norm(s).replace(/ /g, '');

function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * Resolves a spoken title to library items, loosest last: exact, then partial, then the same
 * two with spaces and punctuation ignored, then a typo of one letter (two for 9+ letters; queries of 6+
 * letters only, so "Up" cannot match everything). A tier that matches stops the search, so a
 * precise answer is never diluted by a looser one.
 */
export function matchTitle(items: Item[], query: string, opts: { typo?: boolean } = {}): Item[] {
  const q = norm(query);
  if (!q) return [];
  const exact = items.filter((i) => norm(i.title) === q);
  if (exact.length) return exact;
  const partial = items.filter((i) => norm(i.title).includes(q));
  if (partial.length) return partial;
  const c = compact(query);
  const cExact = items.filter((i) => compact(i.title) === c);
  if (cExact.length) return cExact;
  const cPartial = c.length >= 4 ? items.filter((i) => compact(i.title).includes(c)) : [];
  if (cPartial.length) return cPartial;
  if (opts.typo === false || c.length < 6) return [];
  const scored = items
    .map((i) => ({ i, d: editDistance(compact(i.title), c, 2) }))
    .filter((x) => x.d <= (c.length >= 9 ? 2 : 1));
  const best = Math.min(...scored.map((x) => x.d));
  return scored.filter((x) => x.d === best).map((x) => x.i);
}

export function bazarrFindTool(cfg: BazarrConfig): LabTool {
  const input = z.object({
    title: z.string().min(2).max(200).optional().describe('Part or all of the title, such as "Survivor". Never a phrase like "subtitles" or "movies".'),
    missingOnly: z.boolean().optional().describe('true lists the series and movies that lack subtitles. Use it with no title to answer "which titles are missing subtitles".'),
  });
  return {
    name: 'find_subtitles',
    aliases: ['bazarr_find'],
    description:
      'Find a series or movie in Bazarr and see how many subtitles it is missing, or list every title that lacks subtitles (missingOnly). Use it before proposing a subtitle search.',
    input,
    async run({ title, missingOnly }: z.infer<typeof input>) {
      if (title === undefined && missingOnly !== true) throw new LabToolError('give a title, or set missingOnly to true');
      const items = await listItems(cfg);
      const pool = missingOnly ? items.filter((i) => i.missing > 0) : items;
      const matched = title ? matchTitle(pool, title) : pool;
      const hits = matched.slice(0, 10);
      const scope = missingOnly ? `${pool.length} have missing subtitles, ` : '';
      const what = title ? `${matched.length} match "${title.slice(0, 60)}"` : `${matched.length} listed`;
      return { source: `${items.length} titles read from Bazarr, ${scope}${what}`, data: { matches: hits } };
    },
  };
}

export function bazarrStatusTool(cfg: BazarrConfig): LabTool {
  const input = z.object({});
  return {
    name: 'check_subtitles',
    aliases: ['bazarr_status'],
    description: 'Bazarr health: its problems, how many episodes and movies lack subtitles, and whether a subtitle provider is throttled.',
    input,
    async run() {
      const [badges, health, providers] = await Promise.all([get(cfg, '/api/badges'), get(cfg, '/api/system/health'), get(cfg, '/api/providers')]);
      return {
        source: 'Bazarr /api/badges, /api/system/health and /api/providers',
        data: { badges, health, providers },
      };
    },
  };
}

/** The write. Only the confirmed action route calls this. */
export async function searchMissing(cfg: BazarrConfig, kind: BazarrKind, id: number): Promise<string> {
  if (!Number.isInteger(id) || id < 0) throw new LabToolError('bazarr: the id must be a whole number');
  const body = new URLSearchParams(kind === 'series' ? { seriesid: String(id), action: 'search-missing' } : { radarrid: String(id), action: 'search-missing' });
  const res = await fetchWithTimeout(
    cfg.fetch ?? fetch,
    `${cfg.baseUrl.replace(/\/$/, '')}/api/${kind === 'series' ? 'series' : 'movies'}`,
    {
      method: 'PATCH',
      headers: { 'x-api-key': cfg.apiKey, 'content-type': 'application/x-www-form-urlencoded' },
      body,
      redirect: 'error',
    },
    cfg.timeoutMs ?? 15_000,
    'bazarr',
  );
  if (res.status === 401 || res.status === 403) throw new LabToolError(`bazarr refused the lab-agent key (HTTP ${res.status})`);
  // 204 is Bazarr's accepted answer: the search runs in its own task queue.
  if (res.status !== 204 && !res.ok) throw new LabToolError(`bazarr answered HTTP ${res.status} to the subtitle search`);
  return `Bazarr accepted the search (HTTP ${res.status}). It runs in Bazarr's task queue; new subtitles land beside the media and Bazarr refreshes Plex after each one.`;
}
