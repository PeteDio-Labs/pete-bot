import { describe, expect, test } from 'bun:test';
import { cachedLlmCalls, parseLoki, readLlmCalls } from './llmCalls.js';

const line = (o: Record<string, unknown>): [string, string] => ['1', JSON.stringify({ event: 'llm_call', caller: 'lab-agent', at: '2026-12-07T10:00:00Z', queueMs: 10, latencyMs: 2000, result: 'ok', promptHash: 'x', ...o })];
const loki = (values: [string, string][]) => ({ status: 'success', data: { resultType: 'streams', result: [{ stream: { job: 'llm-gateway' }, values }] } });
const NOW = new Date('2026-12-07T11:00:00Z');

describe('parseLoki', () => {
  test('keeps lengths and timings, newest first, and counts what it read', () => {
    const s = parseLoki(loki([line({ at: '2026-12-07T09:00:00Z' }), line({ at: '2026-12-07T10:00:00Z', result: 'timeout' })]), NOW)!;
    expect(s.examined).toBe(2);
    expect(s.rows[0]!.at).toBe('2026-12-07T10:00:00Z');
    expect(s.byResult).toEqual({ timeout: 1, ok: 1 });
    expect(Object.keys(s.rows[0]!).sort()).toEqual(['at', 'caller', 'latencyMs', 'queueMs', 'result']);
  });
  test('a line that does not parse is counted, not dropped', () => {
    const s = parseLoki(loki([line({}), ['2', 'not json'], line({ result: 'weird' }), line({ queueMs: -1 })]), NOW)!;
    expect(s.examined).toBe(4);
    expect(s.unparsed).toBe(3);
    expect(s.rows).toHaveLength(1);
  });
  test('an empty answer reads as zero examined, not as a failure', () => {
    expect(parseLoki(loki([]), NOW)).toMatchObject({ examined: 0, unparsed: 0, rows: [] });
  });
  test('a shape that is not Loki is null', () => {
    expect(parseLoki({ nope: 1 }, NOW)).toBeNull();
  });
});

describe('readLlmCalls', () => {
  test('a non-200 answer is a failure that says why', async () => {
    const r = await readLlmCalls('http://loki', NOW, async () => new Response('no', { status: 502 }));
    expect(r).toEqual({ ok: false, why: 'Loki answered 502' });
  });
  test('an unreachable Loki is a failure', async () => {
    const r = await readLlmCalls('http://loki', NOW, async () => { throw new Error('refused'); });
    expect(r).toEqual({ ok: false, why: 'refused' });
  });
  test('no LOKI_URL adds nothing and calls nothing', async () => {
    let called = 0;
    const f = cachedLlmCalls('', () => {}, async () => { called++; return new Response('{}'); });
    expect(await f(NOW)).toBeNull();
    expect(called).toBe(0);
  });
  test('a failed read with a URL set is an error marker, never an omitted section', async () => {
    const f = cachedLlmCalls('http://loki', () => {}, async () => new Response('no', { status: 502 }));
    expect(await f(NOW)).toEqual({ checkedAt: NOW.toISOString(), error: 'Loki answered 502' });
  });
  test('rows sort by time, not by string', () => {
    const s = parseLoki(loki([line({ at: '2026-12-07T10:00:00.500Z' }), line({ at: '2026-12-07T10:00:00Z' }), line({ at: '2026-12-07T05:30:00-05:00' })]), NOW)!;
    expect(s.rows.map((r) => r.at)).toEqual(['2026-12-07T05:30:00-05:00', '2026-12-07T10:00:00.500Z', '2026-12-07T10:00:00Z']);
  });
  test('the answer is cached for a minute', async () => {
    let called = 0;
    const f = cachedLlmCalls('http://loki', () => {}, async () => { called++; return Response.json(loki([line({})])); });
    await f(NOW);
    await f(new Date(NOW.getTime() + 30_000));
    expect(called).toBe(1);
  });
});
