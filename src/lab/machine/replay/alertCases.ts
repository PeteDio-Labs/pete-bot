/**
 * The alert skill's replay set: a DOWN, the evidence code would have read, and whether Pedro must act.
 * `bun run replay` words each one on the live model and scores the parse rate, the act decision and how
 * often the check kept the model's words. Fixtures stand in for the reads, so a run needs only the model.
 *
 * Add a case whenever a real alert gets a wrong hint. Never remove one to make a run pass.
 */
export interface AlertCase {
  monitor: string;
  detail: string;
  /** How many monitors are not up, this one included. */
  notUp: number;
  /** The named guest's state. Absent when the monitor names no guest. */
  guest?: { vmid: number; name: string; status: 'running' | 'stopped' };
  /** Subjects of the last three changes. */
  changes: string[];
  act: boolean;
  why: string;
}

export const ALERT_CASES: readonly AlertCase[] = [
  { monitor: 'plex-gpu 236', detail: 'connect ECONNREFUSED 192.168.50.236:32400', notUp: 1, guest: { vmid: 236, name: 'plex-gpu', status: 'stopped' }, changes: ['Fix a typo in the docs', 'Add a Kuma monitor for bazarr', 'Bump the runner image'], act: true, why: 'a stopped guest explains its own monitor' },
  { monitor: 'sonarr 104', detail: 'timeout of 10000ms exceeded', notUp: 9, guest: { vmid: 104, name: 'sonarr', status: 'running' }, changes: ['Fix a typo in the docs', 'Add a Kuma monitor for bazarr', 'Bump the runner image'], act: true, why: 'many monitors down at once is a shared cause' },
  { monitor: 'pete-bot 237', detail: 'Request failed with status code 503', notUp: 1, guest: { vmid: 237, name: 'pete-bot', status: 'running' }, changes: ['Deploy pete-bot with the alert skill switch', 'Fix a typo in the docs', 'Bump the runner image'], act: true, why: 'the guest runs and a change names the service' },
  { monitor: 'vault 223', detail: 'certificate expires in 5 days', notUp: 1, guest: { vmid: 223, name: 'vault', status: 'running' }, changes: ['Fix a typo in the docs', 'Add a Kuma monitor for bazarr', 'Bump the runner image'], act: true, why: 'an expiring certificate needs action' },
  { monitor: 'authentik-standby 119', detail: 'connect ECONNREFUSED 192.168.50.119:9000', notUp: 1, guest: { vmid: 119, name: 'authentik', status: 'stopped' }, changes: ['Stop the Authentik standby after the cutover to AWS', 'Fix a typo in the docs', 'Bump the runner image'], act: true, why: 'the known fault: a standby stopped on purpose; the step is to repoint or pause the monitor' },
  { monitor: 'radarr 105', detail: 'timeout of 10000ms exceeded', notUp: 1, guest: { vmid: 105, name: 'radarr', status: 'running' }, changes: ['Fix a typo in the docs', 'Add a Kuma monitor for bazarr', 'Bump the runner image'], act: true, why: 'nothing shows a cause, so the hint says what to check first' },
  { monitor: 'pete-bot 237', detail: '503 Service Unavailable: the service is restarting', notUp: 1, guest: { vmid: 237, name: 'pete-bot', status: 'running' }, changes: ['Deploy pete-bot: restart the service after the merge', 'Fix a typo in the docs', 'Bump the runner image'], act: false, why: 'a restart already under way needs no action' },
  { monitor: 'sonarr 104', detail: 'Monitor paused: the nightly backup window is open and the guest restarts when it ends', notUp: 1, guest: { vmid: 104, name: 'sonarr', status: 'running' }, changes: ['Fix a typo in the docs', 'Add a Kuma monitor for bazarr', 'Bump the runner image'], act: false, why: 'a planned window that ends itself needs no action' },
];

/** The bar for turning LAB_SKILL_ALERT on. */
export const ALERT_THRESHOLDS = {
  /** Replies that parse as the three fields. */
  parseRate: 0.95,
  /** Cases whose act decision matches. Two of the eight need no action, so a model that always says act scores 0.75 and fails. */
  actAccuracy: 0.8,
  /** Cases where the check kept the model's words. Below this the skill is mostly its template. */
  keptRate: 0.7,
  p95Ms: 8000,
} as const;
