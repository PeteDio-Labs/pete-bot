/**
 * Starts lab-action's guest_restart (PET-1069) and returns the run's link.
 *
 * ⚠ THIS STARTS A REQUEST, NOT A RESTART. The workflow's `apply` job waits on the lab-write environment, which only
 * Pedro approves on GitHub, and its script restarts one allowlisted guest only while its monitor is down. The token
 * here runs workflows in petedio-iac and nothing else.
 * ⚠ THE DISPATCH API RETURNS NO RUN ID. The run is found by its title (`lab-action guest_restart <vmid>`) and its start time.
 * A run that never appears says so, with the workflow's page.
 */
import { config } from '../config.js';

const API = 'https://api.github.com';
const TIMEOUT_MS = 15_000;

export interface RestartStarted {
  /** The run's page, where Pedro approves lab-write. The workflow's page when the run was not found. */
  url: string;
  found: boolean;
}

async function gh(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${API}${path}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${config.labAction.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'pete-bot',
      ...(init.headers as Record<string, string> | undefined),
    },
    // ⚠ fetch has NO default timeout.
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

export async function startGuestRestart(
  vmid: number,
  opts: { now?: () => number; sleep?: (ms: number) => Promise<void>; tries?: number } = {},
): Promise<RestartStarted> {
  const { token, repo, workflow, restartVmids } = config.labAction;
  if (!token) throw new Error('`GITHUB_LAB_ACTION_TOKEN` is empty on this host, so Reflex cannot start a run');
  // Checked again here, at the tap, so a stale card cannot name a guest that left the list.
  if (!restartVmids.includes(vmid)) throw new Error(`guest ${vmid} is not on this host's restart list`);
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const path = `/repos/${repo}/actions/workflows/${workflow}`;
  const startedAt = now();
  const res = await gh(`${path}/dispatches`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: 'main', inputs: { action: 'guest_restart', target: String(vmid), pet: 'PET-1069' } }),
  });
  if (res.status !== 204 && res.status !== 200) {
    const body = await res.text().catch(() => '');
    throw new Error(`Starting the restart failed: GitHub answered HTTP ${res.status} ${body.slice(0, 200)}`.trim());
  }
  const page = `https://github.com/${repo}/actions/workflows/${workflow}`;
  for (let i = 0; i < (opts.tries ?? 6); i++) {
    await sleep(3000);
    const list = await gh(`${path}/runs?event=workflow_dispatch&per_page=10`);
    if (!list.ok) continue;
    const runs = ((await list.json()) as { workflow_runs?: Array<{ html_url: string; created_at: string; display_title?: string }> }).workflow_runs ?? [];
    // Another action of the same workflow can start in the same seconds (a thread's playbook run), and Pedro would then
    // tap lab-write on the wrong run. lab-action.yml titles each run `lab-action <action> <target>`, so only a run with
    // this title counts. Five seconds of slack covers the two clocks; the newest such run is the one just started.
    const title = `lab-action guest_restart ${vmid}`;
    const mine = runs.filter((r) => r.display_title === title && Date.parse(r.created_at) >= startedAt - 5000).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    if (mine) return { url: mine.html_url, found: true };
  }
  return { url: page, found: false };
}
