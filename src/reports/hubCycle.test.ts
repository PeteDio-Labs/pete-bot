import { describe, expect, it } from 'bun:test';
import { cycleRecord } from './hubCycle.js';
import type { PlaneItem } from './plane.js';
import type { Snapshot } from './snapshot.js';

const item = (seq: number, over: Partial<PlaneItem> = {}): PlaneItem => ({ id: `i${seq}`, seq, name: `Item ${seq}`, stateName: 'Todo', stateGroup: 'unstarted', labels: [], parent: null, targetDate: null, updatedAt: '', priority: 'none', ...over });
const NU = 'next-up';
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  at: new Date('2026-11-07T12:00:00Z'),
  repos: [],
  plane: {
    ok: true,
    items: [
      item(1, { stateName: 'Done', stateGroup: 'completed', labels: ['cloud', NU] }),
      item(2, { stateGroup: 'started', stateName: 'In Progress', labels: ['cloud', NU] }),
      item(3, { labels: ['needs-pedro', NU] }),
      item(4, { labels: [NU] }),
      item(5, { labels: ['cloud'] }),
    ],
  } as never,
  ...over,
});

describe('cycleRecord (the next-up queue)', () => {
  it('tallies the items that carry next-up by state and route, and leaves out the rest', () => {
    const r = cycleRecord(snap(), '2026-11-07')!;
    expect(r).toMatchObject({ id: '2026-11-07', queue: 'next-up', total: 4, done: 1, open: 3, inProgress: 1, needsPedro: 1, lost: 0 });
    expect(r.cycle).toEqual({ name: 'Next up', start: '2026-11-07', end: '2026-11-07' });
    expect(r.byRoute).toEqual({ pedro: { total: 1, done: 0 }, ai: { total: 2, done: 1 }, other: { total: 1, done: 0 } });
    expect((r.openItems as { seq: number }[]).map((i) => i.seq)).toEqual([2, 3, 4]);
    expect(r.examined).toEqual({ planeItems: 5 });
  });
  it('stores an empty queue as an empty queue, not as nothing', () => {
    const r = cycleRecord(snap({ plane: { ok: true, items: [item(9)] } as never }), '2026-11-07')!;
    expect(r).toMatchObject({ total: 0, open: 0, queue: 'next-up' });
  });
  it('stores nothing when Plane was not read', () => {
    expect(cycleRecord(snap({ plane: { ok: false, error: 'x' } as never }), '2026-11-07')).toBeNull();
  });
});
