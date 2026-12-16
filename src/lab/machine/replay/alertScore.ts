/** Runs the alert skill's replay set on a model, with fixtures for the reads, and scores it. Pure apart from the model call. */
import { z } from 'zod';
import type { CallModel } from '../../agent.js';
import type { LabTool } from '../../tools/index.js';
import { alertSkill } from '../alertSkill.js';
import { runSkill } from '../skills.js';
import type { ALERT_THRESHOLDS, AlertCase } from './alertCases.js';

export interface AlertReplayResult {
  case: AlertCase;
  by: 'model' | 'template' | 'none';
  act: boolean | null;
  ms: number;
  notes: string[];
}

/** The reads a case stands for, as tools with the real tools' argument shapes. */
export function fixtureTools(c: AlertCase): Map<string, LabTool> {
  const down = Array.from({ length: c.notUp }, (_, i) => ({ name: i === 0 ? c.monitor : `other monitor ${i}`, status: 'down' }));
  const tools: LabTool[] = [
    { name: 'check_monitors', description: '', input: z.object({ only: z.string() }), run: async () => ({ source: `40 monitors from Uptime Kuma status page "lab", ${c.notUp} not up`, data: { monitors: down } }) },
    { name: 'get_git_history', description: '', input: z.object({ repo: z.string(), limit: z.number() }), run: async () => ({ source: `${c.changes.length} commits from petedio-iac`, data: { commits: c.changes.map((subject) => ({ subject })) } }) },
    { name: 'find_host', description: '', input: z.object({ query: z.string() }), run: async () => ({ source: '34 inventory rows from the vault', data: { notes: [], inventory: c.guest ? [{ vmid: c.guest.vmid, name: c.guest.name }] : [] } }) },
    ...(c.guest
      ? [{ name: 'get_guest', description: '', input: z.object({ vmid: z.number() }), run: async () => ({ source: `guest ${c.guest!.vmid} from Proxmox cluster/resources`, data: { vmid: c.guest!.vmid, name: c.guest!.name, status: c.guest!.status } }) }]
      : []),
  ];
  return new Map(tools.map((t) => [t.name, t] as const));
}

export async function runAlertReplay(cases: readonly AlertCase[], callModel: CallModel, model: string): Promise<AlertReplayResult[]> {
  const out: AlertReplayResult[] = [];
  // One at a time, as in the plan replay: the GPU has one lane.
  for (const c of cases) {
    const start = Date.now();
    const r = await runSkill(alertSkill, { monitor: c.monitor, detail: c.detail }, fixtureTools(c), callModel, model, AbortSignal.timeout(60_000));
    out.push({ case: c, by: r.by, act: r.output?.act ?? null, ms: Date.now() - start, notes: r.notes });
  }
  return out;
}

export interface AlertEvaluation {
  examined: number;
  metrics: { parseRate: number; actAccuracy: number; keptRate: number; p95Ms: number };
  failures: string[];
  pass: boolean;
}

const rate = (n: number, d: number): number => (d === 0 ? 0 : n / d);

export function evaluateAlerts(results: readonly AlertReplayResult[], t: { [K in keyof typeof ALERT_THRESHOLDS]: number }): AlertEvaluation {
  const n = results.length;
  const unparsed = results.filter((r) => r.notes.some((x) => x.includes('did not parse') || x.includes('model call failed') || x.includes('deadline'))).length;
  const sorted = results.map((r) => r.ms).sort((a, b) => a - b);
  const m = {
    parseRate: rate(n - unparsed, n),
    actAccuracy: rate(results.filter((r) => r.act === r.case.act).length, n),
    keptRate: rate(results.filter((r) => r.by === 'model').length, n),
    p95Ms: n ? sorted[Math.min(n - 1, Math.ceil(0.95 * n) - 1)]! : 0,
  };
  const failures: string[] = [];
  if (n === 0) failures.push('examined 0 alert cases: a run that read nothing is not a pass');
  else {
    if (m.parseRate < t.parseRate) failures.push(`alert parse rate ${m.parseRate.toFixed(2)} is below ${t.parseRate}`);
    if (m.actAccuracy < t.actAccuracy) failures.push(`alert act accuracy ${m.actAccuracy.toFixed(2)} is below ${t.actAccuracy}`);
    if (m.keptRate < t.keptRate) failures.push(`alert answers the check kept ${m.keptRate.toFixed(2)} is below ${t.keptRate}`);
    if (m.p95Ms > t.p95Ms) failures.push(`alert p95 latency ${m.p95Ms} ms is above ${t.p95Ms}`);
  }
  return { examined: n, metrics: m, failures, pass: failures.length === 0 };
}
