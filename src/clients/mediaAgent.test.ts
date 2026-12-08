import { describe, expect, it } from 'bun:test';
import { actGrabRelease } from './mediaAgent.js';

describe('actGrabRelease', () => {
  it('sends an X-Request-ID, as the other media act calls do', async () => {
    let seen: RequestInit | undefined;
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      seen = init;
      return Response.json({ ok: true, message: 'grabbed' });
    }) as unknown as typeof fetch;
    const out = await actGrabRelease('Movie', { guid: 'g', indexerId: 1 }, { url: 'http://lab', token: 't'.repeat(40), timeoutMs: 1000 }, fetchImpl);
    expect(out).toEqual({ kind: 'done', message: 'grabbed' });
    expect((seen!.headers as Record<string, string>)['X-Request-ID']).toMatch(/^[0-9a-f]{16}$/);
  });
});
