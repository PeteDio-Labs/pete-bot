/**
 * The Plane next-up queue as a hub record (PET-868), taken from the morning queue's snapshot, so the
 * dashboard shows the cycle as the morning DM saw it. One record per local day.
 *
 * ⚠ A record says what it read. A cycle item the board read cannot find is counted in `lost`,
 * never dropped, and a day with no covering cycle is stored as `cycle: null` with the reason.
 */
import { clip, isOpenItem, type Snapshot } from './snapshot.js';
import { PEDRO_LABELS } from './morning.js';
import type { PlaneItem } from './plane.js';
import type { HubRecord } from './hub.js';

export const CYCLE_KIND = 'cycle';
const LIST_CAP = 15;

interface Tally {
  total: number;
  done: number;
}
const tally = (rows: PlaneItem[]): Tally => ({ total: rows.length, done: rows.filter((i) => !isOpenItem(i)).length });

/** The label that puts a Plane item in the next-up queue, which replaced the cycle (petedio-pm#38). */
export const NEXT_UP_LABEL = 'next-up';

/**
 * The next-up queue as a record: every item that carries the `next-up` label. Null when the morning snapshot did not
 * read Plane, so nothing is stored. An empty queue is stored as an empty queue, with `total: 0`.
 */
export function cycleRecord(s: Snapshot, date: string): HubRecord | null {
  if (!s.plane.ok) return null;
  const base = { id: date, generatedAt: s.at.toISOString(), examined: { planeItems: s.plane.items.length } };
  const items = s.plane.items.filter((i) => i.labels.includes(NEXT_UP_LABEL)).sort((a, b) => a.seq - b.seq);
  const pedro = items.filter((i) => i.labels.some((l) => PEDRO_LABELS.includes(l)));
  const ai = items.filter((i) => !pedro.includes(i) && i.labels.includes('cloud'));
  const other = items.filter((i) => !pedro.includes(i) && !ai.includes(i));
  const open = items.filter(isOpenItem);
  return {
    ...base,
    // Same shape as the old cycle record, so older readers keep working. A queue has no dates: both are today.
    cycle: { name: 'Next up', start: date, end: date },
    queue: NEXT_UP_LABEL,
    ...tally(items),
    open: open.length,
    inProgress: open.filter((i) => i.stateGroup === 'started').length,
    needsPedro: open.filter((i) => i.labels.includes('needs-pedro')).length,
    inReview: open.filter((i) => /review/i.test(i.stateName)).length,
    lost: 0,
    byRoute: { pedro: tally(pedro), ai: tally(ai), other: tally(other) },
    openItems: open.slice(0, LIST_CAP).map((i) => ({ seq: i.seq, name: clip(i.name, 80), state: i.stateName, labels: i.labels.filter((l) => [...PEDRO_LABELS, 'cloud'].includes(l)) })),
  };
}
