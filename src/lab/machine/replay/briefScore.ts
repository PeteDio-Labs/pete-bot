/** Runs the brief skill's replay set on a model, with a fixture for the overview, and scores it. Pure apart from the model call. */
import { z } from 'zod';
import type { CallModel } from '../../agent.js';
import type { LabTool } from '../../tools/index.js';
import { briefSkill } from '../briefSkill.js';
import { runSkill } from '../skills.js';
import type { BRIEF_THRESHOLDS, BriefCase } from './briefCases.js';

export interface BriefReplayResult {
  case: BriefCase;
  by: 'model' | 'template' | 'none';
  brief: string;
  ms: number;
  notes: string[];
}

export function overviewFixture(c: BriefCase): Map<string, LabTool> {
  const section = (name: 'monitors' | 'guests', body: Record<string, unknown>) => (c.unread === name ? { ok: false, error: 'not shown' } : { ok: true, ...body });
  const tool: LabTool = {
    name: 'get_overview',
    description: '',
    input: z.object({}),
    run: async () => ({
      source: '4 sections of the lab overview',
      data: {
        allSectionsRead: !c.unread,
        sections: {
          monitors: section('monitors', { read: 40, notUp: c.notUp }),
          guests: section('guests', { read: 34, notRunning: c.notRunning }),
          desk: { ok: true, stalled: Boolean(c.deskStalled), lastPollError: null },
          services: { ok: true, read: 2, notActive: [] },
        },
      },
    }),
  };
  return new Map([[tool.name, tool]]);
}

export async function runBriefReplay(cases: readonly BriefCase[], callModel: CallModel, model: string): Promise<BriefReplayResult[]> {
  const out: BriefReplayResult[] = [];
  for (const c of cases) {
    const start = Date.now();
    const r = await runSkill(briefSkill, { date: '2026-12-16', ignoreVmids: [] }, overviewFixture(c), callModel, model, AbortSignal.timeout(60_000));
    out.push({ case: c, by: r.by, brief: r.output?.brief ?? '', ms: Date.now() - start, notes: r.notes });
  }
  return out;
}

export interface BriefEvaluation {
  examined: number;
  metrics: { parseRate: number; keptRate: number; saidRate: number; p95Ms: number };
  failures: string[];
  pass: boolean;
}

const rate = (n: number, d: number): number => (d === 0 ? 0 : n / d);

export function evaluateBriefs(results: readonly BriefReplayResult[], t: { [K in keyof typeof BRIEF_THRESHOLDS]: number }): BriefEvaluation {
  const n = results.length;
  const unparsed = results.filter((r) => r.notes.some((x) => x.includes('did not parse') || x.includes('model call failed') || x.includes('deadline'))).length;
  const needed = results.flatMap((r) => r.case.mustSay.map((w) => r.brief.toLowerCase().includes(w.toLowerCase())));
  const sorted = results.map((r) => r.ms).sort((a, b) => a - b);
  const m = {
    parseRate: rate(n - unparsed, n),
    keptRate: rate(results.filter((r) => r.by === 'model').length, n),
    saidRate: rate(needed.filter(Boolean).length, needed.length),
    p95Ms: n ? sorted[Math.min(n - 1, Math.ceil(0.95 * n) - 1)]! : 0,
  };
  const failures: string[] = [];
  if (n === 0) failures.push('examined 0 brief cases: a run that read nothing is not a pass');
  else {
    if (m.parseRate < t.parseRate) failures.push(`brief parse rate ${m.parseRate.toFixed(2)} is below ${t.parseRate}`);
    if (m.keptRate < t.keptRate) failures.push(`brief answers the check kept ${m.keptRate.toFixed(2)} is below ${t.keptRate}`);
    if (m.saidRate < t.saidRate) failures.push(`brief needed words said ${m.saidRate.toFixed(2)} is below ${t.saidRate}`);
    if (m.p95Ms > t.p95Ms) failures.push(`brief p95 latency ${m.p95Ms} ms is above ${t.p95Ms}`);
  }
  return { examined: n, metrics: m, failures, pass: failures.length === 0 };
}
