import { describe, expect, it } from 'bun:test';
import express from 'express';
import request from 'supertest';
import { createApp } from '../index.js';
import { cutTracker, trackerHandler, type TrackerReader } from './tracker.js';

const TOKEN = 'test-lab-ask-token';
const auth = { authorization: `Bearer ${TOKEN}` };

const FILE = {
  updated: '2026-12-16T04:40:45Z',
  unread: false,
  coverage: 'Read taps in 2/2 repos and 3 open PRs in 2/2 repos.',
  taps: [
    { repo: 'petedio-iac', run_id: 2, name: 'newer', url: 'https://github.com/x/runs/2', since: '2026-12-16T01:00:00Z', branch: 'main' },
    { repo: 'petedio-iac', run_id: 1, name: 'lab-action', url: 'https://github.com/x/runs/1', since: '2026-12-15T20:56:16Z', branch: 'main' },
  ],
  prs: [
    { repo: 'pdlabs-portfolio', number: 135, title: 'Show last updated', url: 'https://github.com/x/pull/135', author: 'a', updated: '2026-12-15T14:26:04Z', owner: 'pedro', why: 'trust-boundary paths' },
    { repo: 'pete-bot', number: 79, title: 't', url: 'u', author: 'a', updated: '2026-12-01T00:00:00Z', owner: 'reviewer', why: 'no clean review' },
    { repo: 'pete-bot', number: 80, title: 't', url: 'u', author: 'a', updated: '2026-12-01T00:00:00Z', owner: 'reviewer', why: 'no clean review' },
  ],
  errors: [],
  merged_today: { date: '2026-12-15', zone: 'America/New_York', count: 4, repos_read: 2, repos_total: 2, errors: [], items: [] },
};

function app(read: TrackerReader | null, token = TOKEN, now: () => number = Date.now) {
  const x = express();
  x.get('/t', trackerHandler(() => read, () => token, now));
  return x;
}

describe('cutTracker', () => {
  it('keeps the taps oldest first, the PRs routed to Pedro, a count per owner and the merged count', () => {
    const cut = cutTracker(JSON.stringify(FILE));
    expect(cut.taps.map((t) => t.name)).toEqual(['lab-action', 'newer']);
    expect(cut.tapCount).toBe(2);
    expect(cut.pedro.map((p) => p.number)).toEqual([135]);
    expect(cut.openByOwner).toEqual({ pedro: 1, reviewer: 2 });
    expect(cut.mergedToday).toEqual({ date: '2026-12-15', zone: 'America/New_York', count: 4, reposRead: 2, reposTotal: 2, complete: true });
  });

  it('marks a merged count with an unread repo as not complete, and a file without one as null', () => {
    const short = { ...FILE, merged_today: { ...FILE.merged_today, repos_read: 1, errors: ['x: OSError'] } };
    expect(cutTracker(JSON.stringify(short)).mergedToday?.complete).toBe(false);
    const { merged_today: _gone, ...older } = FILE;
    expect(cutTracker(JSON.stringify(older)).mergedToday).toBeNull();
  });

  it('throws on text that is not JSON or not the tracker shape', () => {
    expect(() => cutTracker('<html>')).toThrow('is not JSON');
    expect(() => cutTracker(JSON.stringify({ taps: [] }))).toThrow("not the tracker's shape");
  });
});

describe('/v1/tracker', () => {
  it('refuses a missing or wrong bearer, and every bearer while the ask token is empty', async () => {
    const read = async () => JSON.stringify(FILE);
    await request(app(read)).get('/t').expect(401);
    await request(app(read)).get('/t').set('authorization', 'Bearer nope').expect(401);
    // Same string length as the token, more bytes: a 401, not a thrown 500.
    await request(app(read, 'abcd')).get('/t').set('authorization', 'Bearer abc\u00e9').expect(401);
    await request(app(read, '')).get('/t').set('authorization', 'Bearer ').expect(401);
    await request(app(read, '')).get('/t').expect(401);
  });

  it('is mounted on the app and refuses the other routes\' tokens', async () => {
    for (const t of ['test-notify-token', 'test-alert-token', 'test-codex-review-token']) {
      await request(createApp({} as never)).get('/v1/tracker').set('authorization', `Bearer ${t}`).expect(401);
    }
  });

  it('answers 503 while the desk is off, never an empty list', async () => {
    const res = await request(app(null)).get('/t').set(auth).expect(503);
    expect(res.body.error).toBe('desk_off');
  });

  it('answers 502 for a missing file, a failed read and a wrong shape', async () => {
    expect((await request(app(async () => null)).get('/t').set(auth).expect(502)).body.error).toBe('tracker_missing');
    const boom = async () => {
      throw new Error('GitHub 500');
    };
    expect((await request(app(boom)).get('/t').set(auth).expect(502)).body.error).toBe('tracker_unread');
    expect((await request(app(async () => '{}')).get('/t').set(auth).expect(502)).body.error).toBe('tracker_unread');
  });

  it('answers the cut and reads GitHub once a minute at most', async () => {
    let reads = 0;
    let clock = 1_000_000;
    const a = app(async () => {
      reads += 1;
      return JSON.stringify(FILE);
    }, TOKEN, () => clock);
    const first = await request(a).get('/t').set(auth).expect(200);
    expect(first.body).toMatchObject({ ok: true, cached: false, tapCount: 2, pedroCount: 1, unread: false, source: 'petedio-pm:tracker/open.json' });
    expect((await request(a).get('/t').set(auth).expect(200)).body.cached).toBe(true);
    clock += 61_000;
    await request(a).get('/t').set(auth).expect(200);
    expect(reads).toBe(2);
  });
});
