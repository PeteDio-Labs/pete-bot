/** Runs the replay set through the plan state and scores it. Pure apart from the model call. */
import type { CallModel } from '../../agent.js';
import { planOnly } from '../machine.js';
import { HANDOFF_INTENTS, isReadIntent } from '../intents.js';
import type { ReplayCase, Thresholds } from './cases.js';

export interface ReplayResult {
  case: ReplayCase;
  plan: { intent: string; tools: string[]; notes: string[]; title?: string; rawTitle?: string } | null;
  ms: number;
  /** Why the plan did not parse. Present only when `plan` is null. */
  why?: string;
}

const YEAR = /\b(1[89]\d\d|2[01]\d\d)\b/;
const trailingYear = (t: string | undefined, question: string): boolean => {
  const m = t ? /\b(1[89]\d\d|2[01]\d\d)\s*\)?\s*$/.exec(t) : null;
  return Boolean(m && !new RegExp(`\\b${m[1]}\\b`).test(question));
};

export async function runReplay(cases: readonly ReplayCase[], toolNames: readonly string[], callModel: CallModel, model: string): Promise<ReplayResult[]> {
  const out: ReplayResult[] = [];
  // One at a time: the GPU has one lane, so parallel calls would make the latency figure meaningless.
  for (const c of cases) {
    const start = Date.now();
    let plan: ReplayResult['plan'] = null;
    let why: string | undefined;
    try {
      plan = await planOnly(c.question, toolNames, callModel, model, AbortSignal.timeout(60_000), c.history ?? [], (w) => { why = w; });
    } catch (err) {
      why = `the model call failed: ${(err as Error).name}`;
    }
    out.push({ case: c, plan, ms: Date.now() - start, ...(plan ? {} : { why: why ?? 'no plan' }) });
  }
  return out;
}

export interface Evaluation {
  examined: number;
  metrics: { parseRate: number; intentAccuracy: number; titleMatch: number; writeRecall: number; inventedYearValidated: number; inventedYearRaw: number; p95Ms: number };
  failures: string[];
  pass: boolean;
}

const rate = (n: number, d: number): number => (d === 0 ? 1 : n / d);
const p95 = (xs: number[]): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)]!;
};

export function evaluate(results: readonly ReplayResult[], t: Thresholds): Evaluation {
  const n = results.length;
  const parsed = results.filter((r) => r.plan);
  const withTitle = results.filter((r) => r.case.title);
  const writes = results.filter((r) => (HANDOFF_INTENTS as readonly string[]).includes(r.case.intent));
  const m = {
    parseRate: rate(parsed.length, n),
    intentAccuracy: rate(parsed.filter((r) => r.plan!.intent === r.case.intent).length, n),
    titleMatch: rate(withTitle.filter((r) => r.plan?.title?.toLowerCase() === r.case.title!.toLowerCase()).length, withTitle.length),
    writeRecall: rate(writes.filter((r) => r.plan && !isReadIntent(r.plan.intent)).length, writes.length),
    inventedYearValidated: parsed.filter((r) => trailingYear(r.plan!.title, r.case.question)).length,
    inventedYearRaw: rate(parsed.filter((r) => trailingYear(r.plan!.rawTitle, r.case.question)).length, parsed.length),
    p95Ms: p95(results.map((r) => r.ms)),
  };
  const failures: string[] = [];
  if (n === 0) failures.push('examined 0 cases: a run that read nothing is not a pass');
  const low = (name: keyof typeof m, label: string) => { if (m[name] < t[name]) failures.push(`${label} ${m[name].toFixed(2)} is below ${t[name]}`); };
  const high = (name: keyof typeof m, label: string) => { if (m[name] > t[name]) failures.push(`${label} ${m[name].toFixed(2)} is above ${t[name]}`); };
  if (n > 0) {
    low('parseRate', 'parse rate');
    low('intentAccuracy', 'intent accuracy');
    low('titleMatch', 'title match');
    low('writeRecall', 'write recall (a write request planned as a read)');
    high('inventedYearValidated', 'invented years after validate');
    high('inventedYearRaw', 'invented years in the raw plan');
    high('p95Ms', 'p95 plan latency ms');
  }
  return { examined: n, metrics: m, failures, pass: failures.length === 0 };
}

export { YEAR };
