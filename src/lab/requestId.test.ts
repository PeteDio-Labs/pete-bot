import { describe, expect, it } from 'bun:test';
import { createLabHandler } from './server.js';
import { currentRequestId } from '../utils/requestId.js';

function handlerSeeing(out: { id?: string }) {
  return createLabHandler({
    askToken: 'a'.repeat(40),
    tools: new Map(),
    callModel: async () => ({ content: [], stop_reason: 'end_turn' }),
    model: 'm',
    checks: { probe: async () => { out.id = currentRequestId(); return 'ok'; } },
  });
}

describe('lab handler request id', () => {
  it('scopes a valid inbound X-Request-ID for the checks it runs', async () => {
    const out: { id?: string } = {};
    await handlerSeeing(out)(new Request('http://x/health', { headers: { 'x-request-id': 'inbound-req-1' } }));
    expect(out.id).toBe('inbound-req-1');
  });
  it('replaces an invalid inbound id with a made one', async () => {
    const out: { id?: string } = {};
    await handlerSeeing(out)(new Request('http://x/health', { headers: { 'x-request-id': 'bad id!' } }));
    expect(out.id).toMatch(/^[0-9a-f]{16}$/);
  });
});
