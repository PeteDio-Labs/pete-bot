import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import type { LabTool } from '../tools/index.js';
import type { Proposal } from '../tools/propose.js';
import type { CallModel, ModelResponse } from '../agent.js';
import { proposalFrom, searchIsNextStep } from './missingFix.js';
import { runMachine } from './machine.js';

const f = (check: string, status: string) => ({ check, status, note: 'x' });
const healthy = [f('check_storage_pools', 'ok'), f('check_disk_space', 'ok'), f('check_vpn', 'ok'), f('check_indexers', 'ok'), f('list_queue_errors', 'ok')];

describe('searchIsNextStep', () => {
  it('proposes only when every stack check is ok and the title check flagged', () => {
    expect(searchIsNextStep({ findings: [...healthy, f('trace_request', 'attention')] })).toEqual({ propose: true });
  });
  it('does not propose when any stack check is flagged, unreadable or absent', () => {
    for (const bad of ['attention', 'unreadable']) {
      const r = searchIsNextStep({ findings: [f('check_indexers', bad), ...healthy.filter((h) => h.check !== 'check_indexers'), f('trace_request', 'attention')] });
      expect(r.propose).toBe(false);
    }
    expect(searchIsNextStep({ findings: [...healthy.slice(1), f('trace_request', 'attention')] }).propose).toBe(false);
  });
  it('does not propose when the title looks fine, or no title was read', () => {
    expect(searchIsNextStep({ findings: [...healthy, f('trace_request', 'ok')] }).propose).toBe(false);
    expect(searchIsNextStep({ findings: healthy }).propose).toBe(false);
  });
  it('treats junk as no', () => {
    for (const j of [null, undefined, 'x', {}, { findings: 'x' }]) expect(searchIsNextStep(j).propose).toBe(false);
  });
});

describe('proposalFrom', () => {
  it('reads the proposal from the tool JSON and refuses anything else', () => {
    expect(proposalFrom(JSON.stringify({ data: { proposal: { action: 'download', title: 'X' } } }))?.action).toBe('download');
    expect(proposalFrom('not json')).toBeNull();
    expect(proposalFrom(JSON.stringify({ data: {} }))).toBeNull();
  });
});

const text = (t: string): ModelResponse => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn' });
const scripted = (replies: ModelResponse[]): CallModel => { let i = 0; return async () => { const r = replies[i++]; if (!r) throw new Error('script ran out'); return r; }; };
const tool = (name: string, run: () => Promise<{ source: string; data: unknown }>): LabTool => ({ name, description: name, input: z.object({ title: z.string().optional(), season: z.number().optional(), action: z.string().optional() }), run }) as LabTool;
const planMissing = text(JSON.stringify({ intent: 'missing', title: 'Andor', season: 2, steps: [] }));
const card: Proposal = { action: 'download', kind: 'series', title: 'Andor', season: 2, label: 'Search for season 2 of Andor (Sonarr)', confirm: true };

function run(findings: unknown[], propose: () => Promise<{ source: string; data: unknown }>, seen: Array<Record<string, unknown>> = []) {
  const tools = new Map([
    ['ask_doctor', tool('ask_doctor', async () => ({ source: 'doctor', data: { examined: 6, unreadable: 0, summary: 's', findings } }))],
    ['request_action', { ...tool('request_action', propose), run: async (a: Record<string, unknown>) => { seen.push(a); return propose(); } } as LabTool],
  ]);
  return runMachine('why is Andor season 2 missing', tools, scripted([planMissing, text('Season 2 has no file.')]), 'qwen', new AbortController().signal);
}

describe('missing intent ends in a search card', () => {
  it('adds one Confirm card when the stack is healthy, with the plan title and season', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const out = await run([...healthy, f('trace_request', 'attention')], async () => ({ source: 'library', data: { proposal: card } }), seen);
    if (out.kind !== 'done') throw new Error('expected done');
    expect(out.result.proposals).toEqual([card]);
    expect(seen).toEqual([{ action: 'download', title: 'Andor', season: 2 }]);
    expect(out.result.answer).toContain('Tap Confirm');
  });
  it('adds no card and never calls request_action when an indexer is down', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const out = await run([...healthy.slice(0, 3), f('check_indexers', 'attention'), healthy[4]!, f('trace_request', 'attention')], async () => ({ source: 'library', data: { proposal: card } }), seen);
    if (out.kind !== 'done') throw new Error('expected done');
    expect(out.result.proposals).toEqual([]);
    expect(seen).toEqual([]);
    expect(out.result.machine.notes.join(' ')).toContain('check_indexers is attention');
  });
  it('adds no card, and says why in the journal, when the library refuses', async () => {
    const out = await run([...healthy, f('trace_request', 'attention')], async () => { throw new Error('not a write caller'); });
    if (out.kind !== 'done') throw new Error('expected done');
    expect(out.result.proposals).toEqual([]);
    expect(out.result.answer).not.toContain('Tap Confirm');
    expect((out.result.toolErrors ?? []).some((e) => e.name === 'request_action')).toBe(true);
  });
});
