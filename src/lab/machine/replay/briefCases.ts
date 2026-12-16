/**
 * The brief skill's replay set: an overview as the reads would return it, and the words a good brief must
 * say. `bun run replay` words each one on the live model and scores the parse rate, how often the check kept
 * the model's words, and whether each needed word is in the brief.
 *
 * Add a case whenever a real brief leaves something out. Never remove one to make a run pass.
 */
export interface BriefCase {
  why: string;
  notUp: Array<{ name: string; status: string }>;
  notRunning: Array<{ vmid: number; name: string; status: string }>;
  deskStalled?: boolean;
  unread?: 'monitors' | 'guests';
  /** Each must appear in the brief, case ignored. */
  mustSay: string[];
}

export const BRIEF_CASES: readonly BriefCase[] = [
  { why: 'one monitor down', notUp: [{ name: 'plex-gpu 236', status: 'down' }], notRunning: [], mustSay: ['plex'] },
  { why: 'a stopped guest and its monitor', notUp: [{ name: 'sonarr 104', status: 'down' }], notRunning: [{ vmid: 104, name: 'sonarr', status: 'stopped' }], mustSay: ['sonarr', 'stopped'] },
  { why: 'three unrelated items', notUp: [{ name: 'vault 223', status: 'down' }, { name: 'radarr 105', status: 'pending' }], notRunning: [{ vmid: 222, name: 'bazarr', status: 'stopped' }], mustSay: ['vault', 'radarr', 'bazarr'] },
  { why: 'the merge desk stalled', notUp: [], notRunning: [], deskStalled: true, mustSay: ['desk'] },
  { why: 'a section that could not be read is said, not skipped', notUp: [], notRunning: [], unread: 'monitors', mustSay: ['monitors', 'read'] },
];

/** The bar for turning LAB_SKILL_BRIEF on. */
export const BRIEF_THRESHOLDS = {
  parseRate: 0.95,
  /** Cases where the check kept the model's words. Below this the brief is mostly its template. */
  keptRate: 0.6,
  /** Needed words that the brief said, over all cases. The template always says them, so this measures the final brief. */
  saidRate: 0.9,
  p95Ms: 10_000,
} as const;
