/**
 * media-doctor: the read-only "why is this missing" check, in its own process.
 *
 * ⚠ WHY A SEPARATE HARNESS. lab-agent's model sees a long tool list and can act through a Confirm
 * card. The doctor holds one fixed list of tracerr reads and no write tool, so a wrong or steered
 * question can only read. lab-agent gets one tool, `ask_doctor`, instead of the whole list.
 *
 * ⚠ THE CODE DECIDES. No model picks a check or a verdict. The checks run together and the findings
 * come back in a fixed order, root causes first (storage, disk, VPN, indexers, queue, then the named
 * title). tracerr's own text is the evidence for each.
 *
 * ⚠ SAY WHAT WAS EXAMINED. The summary names how many checks it read, how many it could not, and
 * which matched a failure word, so "0 problems" and "read nothing" never look alike. A check that throws is
 * `unreadable`, never a quiet pass.
 */
import { tracerrTools, type TracerrConfig } from '../lab/tools/tracerr.js';
import type { LabTool } from '../lab/tools/types.js';

/** The only tracerr tools the doctor can call. A test fails if one of these is not read-only in tracerr. */
export const DOCTOR_CHECKS = [
  'check_storage_pools',
  'check_disk_space',
  'check_vpn',
  'check_indexers',
  'list_queue_errors',
  'trace_request',
] as const;
export type DoctorCheck = (typeof DOCTOR_CHECKS)[number];

export type Status = 'ok' | 'attention' | 'unreadable';
export interface Finding {
  check: DoctorCheck;
  status: Status;
  /** tracerr's own words, capped. */
  note: string;
}
export interface Diagnosis {
  summary: string;
  examined: number;
  unreadable: number;
  attention: number;
  findings: Finding[];
}

export interface DoctorQuestion {
  title?: string;
  season?: number;
  episode?: number;
}

// Words in tracerr's text that mean a human should look. A heuristic, so the finding carries the
// text itself and the summary calls it "looks wrong", not "is broken".
const ATTENTION = /\b(suspended|degraded|faulted|offline|unhealthy|unavailable|critical|low|full|leaks?|leaking|down|backed off|backoff|disabled|failed|failing|errors?|stalled|stuck|blocked|not answering|unreachable|disconnected|not connected|inaccessible|time(d)? ?out|warnings?|missing|no file)\b/i;
// Healthy phrasings that contain a failure word: "no leak", "0 failed", "not low", "down: 0".
const HEALTHY = /\b(errors?\s*:\s*)?no known (data )?errors\b|\b(nothing(\s+(is|was))?|no|not|without|zero|0|none)\s+((queue|data|items?|more|indexers?)\s+)?(leaks?|errors?|failed|failing|failures?|down|low|full|stalled|stuck|blocked|missing|backoff|problems?|warnings?|disabled|critical)\b|\b(leaks?|errors?|failed|failing|failures?|down|low|full|stalled|stuck|blocked|missing|backoff|problems?|warnings?|disabled|critical)\s*[:=]\s*(0|none|no)\b|\b(errors?\s*:\s*)?no known (data )?errors\b|\b0\s*\/\s*\d+\s+\w+\s+(disabled|down|failed)\b/gi;

/** Index of the first failure word left after healthy phrasings are blanked out, or -1. Blanking keeps offsets. */
export function firstFlag(text: string): number {
  return text.replace(HEALTHY, (m) => ' '.repeat(m.length)).search(ATTENTION);
}
export const looksWrong = (text: string): boolean => firstFlag(text) >= 0;

/** The full text, so the match sees all of it. Only the stored note is cut. */
function noteOf(data: unknown): { text: string; failed: boolean } {
  const body = data as { ok?: unknown; error?: unknown; result?: { text?: unknown } } | null;
  if (body?.ok === false) return { text: String(body.error ?? 'tracerr reported ok=false'), failed: true };
  // Only tracerr's own text field is scanned. A body without it is unreadable, not a JSON dump to match words in.
  const text = typeof body?.result?.text === 'string' ? body.result.text : '';
  return { text, failed: false };
}

/** Throws when tracerr's list no longer has one of the six, so a rename stops startup instead of degrading quietly. */
export function doctorTools(cfg: TracerrConfig): Map<DoctorCheck, LabTool> {
  const allow = new Set<string>(DOCTOR_CHECKS);
  const map = new Map(tracerrTools(cfg).filter((t) => allow.has(t.name)).map((t) => [t.name as DoctorCheck, t] as const));
  const missing = DOCTOR_CHECKS.filter((c) => !map.has(c));
  if (missing.length) throw new Error(`media-doctor: tracerr has no tool named ${missing.join(', ')}`);
  return map;
}

export async function diagnose(tools: Map<DoctorCheck, LabTool>, q: DoctorQuestion = {}): Promise<Diagnosis> {
  const title = q.title?.trim();
  const order = DOCTOR_CHECKS.filter((c) => c !== 'trace_request' || title);
  const findings = await Promise.all(
    order.map(async (check): Promise<Finding> => {
      const tool = tools.get(check);
      if (!tool) return { check, status: 'unreadable', note: 'this check is not configured' };
      try {
        const input = check === 'trace_request' ? { title, ...(q.season !== undefined ? { season: q.season } : {}), ...(q.episode !== undefined ? { episode: q.episode } : {}) } : {};
        const out = await tool.run(tool.input.parse(input));
        const { text, failed } = noteOf(out.data);
        // tracerr says ok:false when it cannot read its own backend, so nothing was examined.
        if (failed) return { check, status: 'unreadable', note: text.slice(0, 300) };
        if (!text.trim()) return { check, status: 'unreadable', note: 'tracerr answered with no text' };
        const wrong = looksWrong(text);
        // Show the window around the first failure word, so the note carries the reason even past 400 characters.
        const at = wrong ? Math.max(0, firstFlag(text) - 120) : 0;
        return { check, status: wrong ? 'attention' : 'ok', note: text.slice(at, at + 400) };
      } catch (err) {
        return { check, status: 'unreadable', note: (err as Error).message.slice(0, 300) };
      }
    }),
  );
  const unreadable = findings.filter((f) => f.status === 'unreadable').length;
  const attention = findings.filter((f) => f.status === 'attention');
  const parts = [`Read ${findings.length - unreadable} of ${findings.length} checks.`];
  const none = findings.length - unreadable === 0;
  if (attention.length) parts.push(`Looks wrong: ${attention.map((f) => f.check).join(', ')}.`);
  // A keyword match cannot prove health, so the summary never says "nothing is wrong". Read the notes.
  else parts.push(none ? 'Nothing was read, so nothing can be said.' : 'No check matched a failure word. Read each note to confirm.');
  if (unreadable) parts.push(`Could not read: ${findings.filter((f) => f.status === 'unreadable').map((f) => f.check).join(', ')}.`);
  return { summary: parts.join(' '), examined: findings.length - unreadable, unreadable, attention: attention.length, findings };
}
