import { describe, expect, test } from 'bun:test';
import { acceptRequestId, currentRequestId, newRequestId, requestIdHeaders, requestIdMiddleware, withRequestId } from './requestId.js';

describe('request id', () => {
  test('makes a 16-hex id', () => {
    expect(newRequestId()).toMatch(/^[0-9a-f]{16}$/);
  });
  test('keeps a safe inbound id', () => {
    expect(acceptRequestId('abc12345-def')).toBe('abc12345-def');
  });
  test('replaces unsafe, short, long and non-string ids', () => {
    for (const bad of ['a b c d e f g h', 'short', 'x'.repeat(65), 'id\nforged line', undefined, 42]) {
      expect(acceptRequestId(bad)).toMatch(/^[0-9a-f]{16}$/);
    }
  });
  test('scopes the id and forwards it in headers', () => {
    expect(currentRequestId()).toBeUndefined();
    expect(requestIdHeaders()).toEqual({});
    withRequestId('abc12345', () => {
      expect(currentRequestId()).toBe('abc12345');
      expect(requestIdHeaders()).toEqual({ 'X-Request-ID': 'abc12345' });
    });
  });
  test('middleware echoes the id and scopes next()', () => {
    const headers: Record<string, string> = {};
    let seen: string | undefined;
    const req = { header: () => 'inbound-id-1' } as never;
    const res = { setHeader: (k: string, v: string) => { headers[k] = v; } } as never;
    requestIdMiddleware(req, res, () => { seen = currentRequestId(); });
    expect(seen).toBe('inbound-id-1');
    expect(headers['X-Request-ID']).toBe('inbound-id-1');
  });
});
