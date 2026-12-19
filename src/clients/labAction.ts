/**
 * Starts lab-action's guest_restart (PET-1069) and returns the run's link.
 *
 * ⚠ THIS STARTS A REQUEST, NOT A RESTART. The workflow's `apply` job waits on the lab-write environment, which only
 * Pedro approves on GitHub, and its script restarts one allowlisted guest only while its monitor is down. The token
 * here is minted from a GitHub App that holds Actions write on petedio-iac and nothing else, cut to that one repository,
 * and it lives one hour.
 * ⚠ THE DISPATCH API RETURNS NO RUN ID. The run is found by its title (`lab-action guest_restart <vmid>`) and its start time.
 * A run that never appears says so, with the workflow's page.
 */
import { readFileSync } from 'node:fs';
import { config } from '../config.js';
import { appJwt } from '../desk/github.js';

const API = 'https://api.github.com';
const TIMEOUT_MS = 15_000;

export interface RestartStarted {
  /** The run's page, where Pedro approves lab-write. The workflow's page when the run was not found. */
  url: string;
  found: boolean;
}

/** True when the App id, installation id and key path are all set. The restart card is off otherwise. */
export function restartCardConfigured(): boolean {
  const { appId, installationId, keyPath } = config.labAction;
  return appId !== '' && installationId !== '' && keyPath !== '';
}

let cached: { value: string; expiresAt: number } | null = null;

/**
 * A fresh installation token for the lab-action App, cut to the one repository and to `actions: write`. GitHub refuses a
 * request for more than the installation holds, so this can only narrow. Cached until five minutes before it expires.
 */
export async function mintRestartToken(now: () => number = Date.now): Promise<string> {
  if (cached && cached.expiresAt - now() > 5 * 60_000) return cached.value;
  const { appId, installationId, keyPath, repo } = config.labAction;
  const pem = readFileSync(keyPath, 'utf8');
  const jwt = appJwt(appId, pem, Math.floor(now() / 1000));
  const res = await fetch(`${API}/app/installations/${installationId}/access_tokens`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${jwt}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'pete-bot',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ repositories: [repo.split('/').pop()], permissions: { actions: 'write' } }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    // GitHub's message names the refusal; it never echoes the JWT.
    const detail = (await res.text().catch(() => '')).slice(0, 200);
    throw new Error(`Minting the restart token failed: GitHub answered HTTP ${res.status} ${detail}`.trim());
  }
  const body = (await res.json()) as { token: string; expires_at: string };
  cached = { value: body.token, expiresAt: Date.parse(body.expires_at) };
  return body.token;
}

async function gh(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${API}${path}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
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
  opts: { now?: () => number; sleep?: (ms: number) => Promise<void>; tries?: number; mint?: () => Promise<string> } = {},
): Promise<RestartStarted> {
  const { repo, workflow, restartVmids } = config.labAction;
  if (!restartCardConfigured()) throw new Error('The lab-action App is not set on this host (`LAB_ACTION_APP_ID`, `LAB_ACTION_INSTALLATION_ID`, `LAB_ACTION_APP_KEY_PATH`), so Reflex cannot start a run');
  // Checked again here, at the tap, so a stale card cannot name a guest that left the list.
  if (!restartVmids.includes(vmid)) throw new Error(`guest ${vmid} is not on this host's restart list`);
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const token = await (opts.mint ?? (() => mintRestartToken(now)))();
  const path = `/repos/${repo}/actions/workflows/${workflow}`;
  const startedAt = now();
  const title = `lab-action guest_restart ${vmid}`;
  type Run = { id: number; html_url: string; created_at: string; display_title?: string };
  const listRuns = async (): Promise<Run[] | null> => {
    try {
      const list = await gh(token, `${path}/runs?event=workflow_dispatch&per_page=20`);
      if (!list.ok) return null;
      return ((await list.json()) as { workflow_runs?: Run[] }).workflow_runs ?? [];
    } catch {
      return null;
    }
  };
  // The runs that already carry this title, read before the dispatch. A same-guest run from a moment earlier is in this
  // set and is never taken for the new one. A read that fails leaves `before` null, and the start time decides alone.
  const before = await listRuns();
  const seen = new Set((before ?? []).filter((r) => r.display_title === title).map((r) => r.id));
  const res = await gh(token, `${path}/dispatches`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: 'main', inputs: { action: 'guest_restart', target: String(vmid), pet: 'PET-1069' } }),
  });
  if (res.status !== 204 && res.status !== 200) {
    const body = await res.text().catch(() => '');
    throw new Error(`Starting the restart failed: GitHub answered HTTP ${res.status} ${body.slice(0, 200)}`.trim());
  }
  const page = `https://github.com/${repo}/actions/workflows/${workflow}`;
  // ⚠ THE DISPATCH IS ACCEPTED FROM HERE ON. A failed run lookup must not read as a failed restart request: it returns
  // the workflow page, where the run waits for Pedro's tap.
  for (let i = 0; i < (opts.tries ?? 6); i++) {
    await sleep(3000);
    const runs = await listRuns();
    if (!runs) continue;
    // Another action of the same workflow can start in the same seconds (a thread's playbook run), and Pedro would then
    // tap lab-write on the wrong run, so only a run with this title counts. A run already listed before the dispatch never
    // counts. Five seconds of slack covers the two clocks when the first read failed; the newest such run is the one just started.
    const mine = runs
      .filter((r) => r.display_title === title && !seen.has(r.id) && (before !== null || Date.parse(r.created_at) >= startedAt - 5000))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    if (mine) return { url: mine.html_url, found: true };
  }
  return { url: page, found: false };
}
