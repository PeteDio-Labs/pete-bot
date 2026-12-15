/**
 * The weekly PR dashboard (PET-868): a read-only page and a JSON feed over the stored weeks.
 *
 *   GET /            the page
 *   GET /api/weeks   every stored week, newest first, plus any file that could not be read
 *   GET /api/reports        the other report kinds that have records
 *   GET /api/reports/:kind  one kind's records, newest first
 *   POST /api/weeks/:week/summary  write a summary of the stored week, or of one repo in it ({repo?}); a stored one is returned unless {regenerate:true}
 *   GET /health      no auth, no data: whether the store reads and when the last run happened
 *
 * ⚠ EVERY ROUTE BUT /health CHECKS THE ACCESS JWT. The listener is separate from the bot's
 * port 3015 so the alert intake is never reachable through this route. The origin firewall on
 * 237 admits only the tunnel host (LXC 112); the JWT check holds even if that rule is lost
 * (the lab MCP uses the same two checks, lab/access.ts).
 */
import { buildDashboardFeed } from './feed.js';
import { cachedServices, cachedSites } from '../failover/services.js';
import { activeBatches } from '../server/alertStore.js';
import express, { type Express } from 'express';
import type { Server } from 'node:http';
import type { AccessResult } from '../lab/access.js';
import { DASHBOARD_HTML } from './dashboardPage.js';
import type { ReportHub } from './hub.js';
import type { Ledger } from './ledger.js';
import type { KeysCache } from '../keys/cache.js';
import { createKeysRouter, type KeysRouteDeps } from '../keys/routes.js';
import { WEEKLY_MODEL, type Summarize, type WeekRecord, type WeekStore, type WeeklyRunner } from './weekly.js';
import { asyncHandler } from '../server/asyncHandler.js';

export interface DashboardDeps {
  store: WeekStore;
  /** The other report kinds. Absent, the page shows the weekly report alone. */
  hub?: ReportHub;
  verify: (jwt: string | null) => Promise<AccessResult>;
  /** Writes a summary on request. Absent, the generate route answers 404. */
  summarize?: Summarize;
  runner?: Pick<WeeklyRunner, 'last' | 'lastFailure'>;
  /** Reads the registry's service rows. Absent, it probes the lab sides. Tests inject a fake so they stay offline. */
  services?: (now: Date) => Promise<unknown[]>;
  sites?: (now: Date) => Promise<unknown[]>;
  /** The newest backup copy per guest. Absent or null, the feed has no `backups` section. */
  backups?: (now: Date) => Promise<Record<string, unknown> | null>;
  /** The model call table (llm-gateway, through Loki). Absent or null, the feed has no `llm` section. */
  llm?: (now: Date) => Promise<Record<string, unknown> | null>;
  /** What the sampler recorded. Absent, the feed has no `history` or `triage`. */
  ledger?: Ledger;
  /** The staging clock (Pulse). Absent, the feed carries no staging section. */
  staging?: (now: Date) => Promise<Record<string, unknown>>;
  /** The key manager's routes (Secrets screen). Absent, /api/keys answers 404. */
  keys?: KeysRouteDeps;
  /** The last key list read, which the feed carries for staging. Absent, the feed has no `keys` section. */
  keysCache?: KeysCache;
  log?: (msg: string) => void;
}

/** The newest stored week, or null when none is stored or it cannot be read: the section is then left out. */
function newestWeek(store: WeekStore): WeekRecord | null {
  try {
    const w = store.weeks()[0];
    return w ? store.get(w) : null;
  } catch {
    return null;
  }
}

export const STAGING_ORIGIN = 'https://staging-dash.pdlab.dev';

export function createDashboardApp(d: DashboardDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  app.get('/health', (_req, res) => {
    try {
      const weeks = d.store.weeks();
      // Flags only: error text can name internal URLs and this route takes no auth.
      res.json({ ok: true, weeks: weeks.length, newest: weeks[0] ?? null, lastRunOk: d.runner?.last ? d.runner.last.ok : null, everFailed: !!d.runner?.lastFailure });
    } catch (err) {
      res.status(503).json({ ok: false, error: (err as Error).message.slice(0, 120) });
    }
  });

  // CORS for the staging SPA's read of the feed. One exact origin, never a wildcard; any other origin gets no header.
  // Sent before the login check so a browser can read even a refusal. The data itself still needs the Access JWT.
  app.use('/api/dashboard', (req, res, next) => {
    res.vary('Origin');
    if (req.header('origin') === STAGING_ORIGIN) {
      res.setHeader('Access-Control-Allow-Origin', STAGING_ORIGIN);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET');
        res.setHeader('Access-Control-Allow-Headers', 'accept');
        res.status(204).end();
        return;
      }
    }
    next();
  });

  app.use(asyncHandler(async (req, res, next) => {
    const access = await d.verify(req.header('cf-access-jwt-assertion') ?? null);
    if (!access.ok) {
      d.log?.(`dashboard refused: ${access.reason}`);
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    // A service token (the staging site's proxy) reads and nothing else: it cannot write a summary or touch keys.
    if (access.kind === 'agent' && (req.method !== 'GET' || req.path.startsWith('/api/keys'))) {
      d.log?.(`dashboard refused: ${access.email} tried ${req.method}`);
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    res.locals.email = access.email;
    next();
  }));

  if (d.keys) app.use('/api/keys', createKeysRouter(d.keys, (req) => (req.res?.locals.email as string | undefined)));

  app.get('/', (_req, res) => {
    res
      .type('html')
      // Inline script and style are this page's own; nothing loads from elsewhere.
      .setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'");
    res.send(DASHBOARD_HTML);
  });

  app.get('/api/weeks', (_req, res) => {
    try {
      res.json(d.store.all());
    } catch (err) {
      res.status(500).json({ error: `cannot read the store: ${(err as Error).message.slice(0, 120)}` });
    }
  });

  let generating = false;
  app.post('/api/weeks/:week/summary', express.json({ limit: '2kb', type: 'application/json' }), asyncHandler(async (req, res) => {
    // A cross-site form cannot send this content type without a CORS preflight, which this app never answers.
    if (!req.is('application/json')) {
      res.status(415).json({ error: 'send application/json' });
      return;
    }
    if (!d.summarize) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    let started = false;
    try {
      const rec = d.store.get(req.params.week ?? '');
      if (!rec) {
        res.status(404).json({ error: 'no such week' });
        return;
      }
      const body = (req.body ?? {}) as { repo?: unknown; regenerate?: unknown };
      const repo = body.repo;
      if (repo !== undefined && typeof repo !== 'string') {
        res.status(400).json({ error: 'repo must be a string' });
        return;
      }
      const merged = rec.merged ?? [];
      if (repo !== undefined && !Object.hasOwn(rec.byRepo ?? {}, repo)) {
        res.status(400).json({ error: `no PR from ${repo.slice(0, 60)} in that week` });
        return;
      }
      const prs = repo === undefined ? merged : merged.filter((p) => p.repo === repo);
      if (prs.length === 0) {
        res.status(400).json({ error: 'no merged PR to summarize' });
        return;
      }
      // Asking again for a summary that is stored returns it; only an explicit regenerate writes a new one.
      // A repo summary counts as stored only while it covers the same number of PRs.
      const storedRepo = repo === undefined ? undefined : rec.repoSummaries?.[repo];
      const stored = repo === undefined ? rec.summary?.source === 'ollama' && !!rec.summary.text : storedRepo?.prs === prs.length;
      if (stored && body.regenerate !== true) {
        res.json({ ...rec, cached: true });
        return;
      }
      if (generating) {
        res.status(429).json({ error: 'a summary is already being written; try again in a minute' });
        return;
      }
      generating = true;
      started = true;
      const text = await d.summarize(prs, rec.week);
      // Read again before saving. A rebuild that finished meanwhile describes other PRs, so the text is dropped.
      const fresh = d.store.get(rec.week);
      if (!fresh || fresh.generatedAt !== rec.generatedAt) {
        res.status(409).json({ error: 'the week was rebuilt while the summary was being written; ask again' });
        return;
      }
      if (repo === undefined) fresh.summary = { source: 'ollama', model: WEEKLY_MODEL, text };
      else fresh.repoSummaries = { ...(fresh.repoSummaries ?? {}), [repo]: { model: WEEKLY_MODEL, text, at: new Date().toISOString(), prs: prs.length } };
      d.store.save(fresh);
      res.json({ ...fresh, cached: false });
    } catch (err) {
      d.log?.(`summary failed: ${(err as Error).message.slice(0, 120)}`);
      res.status(502).json({ error: `the summary was not written: ${(err as Error).message.slice(0, 120)}` });
    } finally {
      if (started) generating = false;
    }
  }));

  app.get('/api/dashboard', asyncHandler(async (_req, res) => {
    try {
      const now = new Date();
      // The key list goes only to a person /api/keys would also serve: the feed passes the general Access check, the keys API the admin list.
      const who = (res.locals.email as string | undefined)?.toLowerCase();
      const keys = who && d.keys?.admins.includes(who) ? (d.keysCache?.get() ?? null) : null;
      res.json(buildDashboardFeed({ hub: d.hub ?? null, batches: activeBatches(), now, services: await (d.services ?? cachedServices)(now), sites: await (d.sites ?? cachedSites)(now), staging: d.staging ? await d.staging(now) : null, week: newestWeek(d.store), keys, backups: d.backups ? await d.backups(now) : null, llm: d.llm ? await d.llm(now) : null, history: d.ledger?.history(now, d.hub ?? null) ?? null, triage: d.ledger ? d.ledger.triage(now) : null }));
    } catch (err) {
      res.status(500).json({ error: `cannot build the feed: ${(err as Error).message.slice(0, 120)}` });
    }
  }));

  app.get('/api/reports', (_req, res) => {
    try {
      res.json({ kinds: d.hub ? d.hub.kinds() : [] });
    } catch (err) {
      res.status(500).json({ error: `cannot read the store: ${(err as Error).message.slice(0, 120)}` });
    }
  });

  app.get('/api/reports/:kind', (req, res) => {
    if (!d.hub) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    try {
      res.json(d.hub.list(req.params.kind));
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.startsWith('bad report kind') ? 404 : 500).json({ error: msg.startsWith('bad report kind') ? 'not_found' : `cannot read the store: ${msg.slice(0, 120)}` });
    }
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });
  return app;
}

export function listenDashboard(app: Express, host: string, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const s = app.listen(port, host, () => resolve(s));
    s.on('error', reject);
  });
}
