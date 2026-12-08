/**
 * The model call table for the dashboard. llm-gateway pushes one record per call to Loki
 * (`job="llm-gateway"`), so this reads Loki and needs no token of its own (decision, 2026-12-07).
 *
 * ⚠ A RECORD THIS READER CANNOT PARSE IS COUNTED, NEVER DROPPED SILENTLY. `examined` is how many
 * log lines Loki returned, `rows` is how many parsed, so a table that reads empty says why.
 * The gateway stores hashes and lengths only, so no prompt or response text can reach this table.
 */
type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export const LLM_LIMIT = 200;
export const LLM_CACHE_MS = 60_000;
const WINDOW_MS = 24 * 3_600_000;
const SHOWN = 20;
const RESULTS = new Set(['ok', 'error', 'timeout', 'budget_blocked', 'queue_full']);

export interface LlmRow { at: string; caller: string; queueMs: number; latencyMs: number; result: string }
export interface LlmSection { checkedAt: string; examined: number; unparsed: number; rows: LlmRow[]; byResult: Record<string, number> }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Parse Loki's query_range answer. Returns null when the answer is not Loki's shape. */
export function parseLoki(body: unknown, now: Date): LlmSection | null {
  const data = (body as { data?: { result?: unknown } } | null)?.data;
  if (!data || !Array.isArray(data.result)) return null;
  const rows: LlmRow[] = [];
  let examined = 0;
  let unparsed = 0;
  for (const stream of data.result as { values?: unknown }[]) {
    if (!Array.isArray(stream?.values)) continue;
    for (const v of stream.values as unknown[]) {
      examined++;
      try {
        const r = JSON.parse(String((v as unknown[])[1])) as Record<string, unknown>;
        const queueMs = num(r.queueMs), latencyMs = num(r.latencyMs);
        if (typeof r.caller !== 'string' || typeof r.at !== 'string' || queueMs === null || latencyMs === null || typeof r.result !== 'string' || !RESULTS.has(r.result) || Number.isNaN(Date.parse(r.at))) throw new Error('shape');
        rows.push({ at: r.at, caller: r.caller.slice(0, 40), queueMs, latencyMs, result: r.result });
      } catch {
        unparsed++;
      }
    }
  }
  rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const byResult: Record<string, number> = {};
  for (const r of rows) byResult[r.result] = (byResult[r.result] ?? 0) + 1;
  return { checkedAt: now.toISOString(), examined, unparsed, rows: rows.slice(0, SHOWN), byResult };
}

export async function readLlmCalls(lokiUrl: string, now: Date, fetchFn: Fetch = fetch as Fetch): Promise<{ ok: true; section: LlmSection } | { ok: false; why: string }> {
  const end = now.getTime();
  const qs = new URLSearchParams({ query: '{job="llm-gateway"}', limit: String(LLM_LIMIT), direction: 'backward', start: String((end - WINDOW_MS) * 1e6), end: String(end * 1e6) });
  try {
    const res = await fetchFn(`${lokiUrl.replace(/\/$/, '')}/loki/api/v1/query_range?${qs}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { ok: false, why: `Loki answered ${res.status}` };
    const section = parseLoki(await res.json(), now);
    return section ? { ok: true, section } : { ok: false, why: 'Loki answered a shape this reader does not know' };
  } catch (err) {
    return { ok: false, why: err instanceof Error ? err.message : 'unreachable' };
  }
}

/**
 * Cached for a minute. Empty `lokiUrl` returns null always, so a deploy without LOKI_URL adds nothing. With a URL set,
 * a failed read returns `{ checkedAt, error }`, so the page says the table was not read instead of leaving it out.
 */
export function cachedLlmCalls(lokiUrl: string, log: (m: string) => void = () => {}, fetchFn?: Fetch): (now: Date) => Promise<Record<string, unknown> | null> {
  let cached: { at: number; value: Record<string, unknown> | null } | null = null;
  return async (now) => {
    if (!lokiUrl) return null;
    if (cached && now.getTime() - cached.at < LLM_CACHE_MS) return cached.value;
    const r = await readLlmCalls(lokiUrl, now, fetchFn);
    if (!r.ok) log(`llm calls not read: ${r.why}`);
    cached = { at: now.getTime(), value: r.ok ? (r.section as unknown as Record<string, unknown>) : { checkedAt: now.toISOString(), error: r.why.slice(0, 120) } };
    return cached.value;
  };
}
