import { describe, expect, test } from 'bun:test';
import { callTool } from './types.js';
import { hostAllowed, httpProbeTool } from './http.js';

const fake = (status: number, headers: Record<string, string> = {}) =>
  (async () => new Response('secret body', { status, headers })) as unknown as typeof fetch;

describe('check_http', () => {
  test('allows only pdlab.dev and 192.168.50.x', () => {
    for (const h of ['pdlab.dev', 'staging.pdlab.dev', '192.168.50.237']) expect(hostAllowed(h)).toBe(true);
    for (const h of ['evilpdlab.dev', 'pdlab.dev.evil.com', '169.254.169.254', '10.0.0.1', '192.168.5.1', '192.168.50.1.evil.com', 'example.com']) expect(hostAllowed(h)).toBe(false);
  });
  test('returns status, timing and headers, never the body', async () => {
    const tool = httpProbeTool({ fetch: fake(200, { 'content-type': 'text/html', 'set-cookie': 'a=b' }) });
    const r = await callTool(tool, { url: 'https://staging.pdlab.dev/health' });
    expect(r.ok).toBe(true);
    const text = (r as { text: string }).text;
    expect(text).toContain('"status": 200');
    expect(text).toContain('text/html');
    expect(text).not.toContain('secret body');
    expect(text).not.toContain('set-cookie');
  });
  test('reports a redirect target without following it', async () => {
    const tool = httpProbeTool({ fetch: fake(302, { location: 'https://pdlab.dev/x' }) });
    const r = await callTool(tool, { url: 'https://pdlab.dev/' });
    expect((r as { text: string }).text).toContain('"status": 302');
    expect((r as { text: string }).text).toContain('https://pdlab.dev/x');
  });
  test('refuses a host off the list before any request', async () => {
    let called = false;
    const tool = httpProbeTool({ fetch: (async () => { called = true; return new Response(); }) as unknown as typeof fetch });
    const r = await callTool(tool, { url: 'http://169.254.169.254/latest' });
    expect(r.ok).toBe(false);
    expect(called).toBe(false);
  });
  test('an unreachable host is an error', async () => {
    const tool = httpProbeTool({ fetch: (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch });
    const r = await callTool(tool, { url: 'https://pdlab.dev/' });
    expect(r.ok).toBe(false);
  });
  test('refuses ports, userinfo, other schemes and look-alike hosts before any request', async () => {
    let called = 0;
    const tool = httpProbeTool({ fetch: (async () => { called++; return new Response(); }) as unknown as typeof fetch });
    for (const url of [
      'http://192.168.50.223:8200/',
      'https://pdlab.dev:8443/',
      'https://user:pw@pdlab.dev/',
      'ftp://pdlab.dev/',
      'https://pdlab.dev./',
      'http://[::1]/',
    ]) {
      const r = await callTool(tool, { url });
      expect(r.ok).toBe(false);
    }
    expect(called).toBe(0);
  });
});
