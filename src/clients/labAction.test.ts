import { describe, it, expect, afterEach } from 'bun:test';
import { startGuestRestart } from './labAction.js';
import { config } from '../config.js';

const saved = { ...config.labAction };
afterEach(() => Object.assign(config.labAction, saved));

function fakeGithub(runs: Array<{ html_url: string; created_at: string; display_title?: string }>, dispatchStatus = 204) {
  const calls: Array<{ url: string; method: string; body?: string; auth?: string }> = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: String(init.method ?? 'GET'), body: init.body as string | undefined, auth: (init.headers as Record<string, string>).Authorization });
    if (String(init.method) === 'POST') return new Response('', { status: dispatchStatus });
    return new Response(JSON.stringify({ workflow_runs: runs }), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = orig; } };
}
const opts = (now: number) => ({ now: () => now, sleep: async () => {}, tries: 2 });

describe('startGuestRestart', () => {
  it('refuses with no token, and for a guest not on the list, before any request', async () => {
    const g = fakeGithub([]);
    try {
      config.labAction.token = '';
      await expect(startGuestRestart(222, opts(0))).rejects.toThrow('GITHUB_LAB_ACTION_TOKEN');
      config.labAction.token = 'tok';
      config.labAction.restartVmids = [222];
      await expect(startGuestRestart(223, opts(0))).rejects.toThrow('restart list');
      expect(g.calls).toEqual([]);
    } finally { g.restore(); }
  });
  it('dispatches guest_restart with the guest as the only target, and returns the newest run since the dispatch', async () => {
    const t = 1_800_000_000_000;
    const g = fakeGithub([
      { html_url: 'https://github.com/o/r/actions/runs/1', created_at: new Date(t - 600_000).toISOString(), display_title: 'lab-action guest_restart 222' },
      { html_url: 'https://github.com/o/r/actions/runs/3', created_at: new Date(t + 4000).toISOString(), display_title: 'lab-action guest_restart 222' },
      { html_url: 'https://github.com/o/r/actions/runs/2', created_at: new Date(t + 1000).toISOString(), display_title: 'lab-action guest_restart 222' },
      // A thread's playbook run, newer than all of them: it must never be picked.
      { html_url: 'https://github.com/o/r/actions/runs/9', created_at: new Date(t + 4500).toISOString(), display_title: 'lab-action playbook_apply base/x.yml' },
    ]);
    try {
      Object.assign(config.labAction, { token: 'tok', restartVmids: [222], repo: 'o/r', workflow: 'lab-action.yml' });
      const r = await startGuestRestart(222, opts(t));
      expect(r).toEqual({ url: 'https://github.com/o/r/actions/runs/3', found: true });
      const post = g.calls[0]!;
      expect(post.method).toBe('POST'); expect(post.url).toContain('/repos/o/r/actions/workflows/lab-action.yml/dispatches');
      expect(JSON.parse(post.body!)).toEqual({ ref: 'main', inputs: { action: 'guest_restart', target: '222', pet: 'PET-1069' } });
      expect(post.auth).toBe('Bearer tok');
    } finally { g.restore(); }
  });
  it('says the run was not found, with the workflow page, and fails on a refused dispatch', async () => {
    const t = 1_800_000_000_000;
    const g = fakeGithub([{ html_url: 'https://github.com/o/r/actions/runs/1', created_at: new Date(t - 600_000).toISOString() }]);
    try {
      Object.assign(config.labAction, { token: 'tok', restartVmids: [222], repo: 'o/r', workflow: 'lab-action.yml' });
      expect(await startGuestRestart(222, opts(t))).toEqual({ url: 'https://github.com/o/r/actions/workflows/lab-action.yml', found: false });
    } finally { g.restore(); }
    const g2 = fakeGithub([], 403);
    try {
      Object.assign(config.labAction, { token: 'tok', restartVmids: [222] });
      await expect(startGuestRestart(222, opts(t))).rejects.toThrow('HTTP 403');
    } finally { g2.restore(); }
  });
});
