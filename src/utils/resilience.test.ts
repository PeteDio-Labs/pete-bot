import { expect, test } from 'bun:test';
import { circuitBreaker, CircuitOpenError, HttpStatusError, withRetry } from './resilience.js';

const noSleep = async () => {};

test('withRetry retries a network error, then succeeds', async () => {
  let n = 0;
  const out = await withRetry(async () => {
    if (++n < 3) throw new TypeError('fetch failed');
    return 'ok';
  }, { sleep: noSleep });
  expect(out).toBe('ok');
  expect(n).toBe(3);
});

test('withRetry retries a 503 and stops at a 404', async () => {
  let a = 0;
  await expect(withRetry(async () => { a++; throw new HttpStatusError('x', 503); }, { sleep: noSleep })).rejects.toThrow('x');
  expect(a).toBe(3);
  let b = 0;
  await expect(withRetry(async () => { b++; throw new HttpStatusError('y', 404); }, { sleep: noSleep })).rejects.toThrow('y');
  expect(b).toBe(1);
});

test('withRetry backs off exponentially', async () => {
  const waits: number[] = [];
  await withRetry(async () => { throw new TypeError('down'); }, { baseMs: 100, sleep: async (m: number) => { waits.push(m); } }).catch(() => {});
  expect(waits).toEqual([100, 200]);
});

test('breaker opens after three failures, skips fast, then probes after the window', async () => {
  let t = 0;
  const b = circuitBreaker('ollama', { threshold: 3, openMs: 1000, now: () => t });
  let calls = 0;
  const bad = async () => { calls++; throw new TypeError('down'); };
  for (let i = 0; i < 3; i++) await b.run(bad).catch(() => {});
  expect(b.state()).toBe('open');
  await expect(b.run(bad)).rejects.toBeInstanceOf(CircuitOpenError);
  expect(calls).toBe(3);
  t = 1500;
  expect(await b.run(async () => 'up')).toBe('up');
  expect(b.state()).toBe('closed');
});

test('a 4xx does not trip the breaker', async () => {
  const b = circuitBreaker('x', { threshold: 2 });
  for (let i = 0; i < 5; i++) await b.run(async () => { throw new HttpStatusError('no', 400); }).catch(() => {});
  expect(b.state()).toBe('closed');
});
