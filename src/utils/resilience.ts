/**
 * Two small guards for calls to a dependency that can be down.
 *
 * - `withRetry` tries again after a network error, a timeout, a 429 or a 5xx, with
 *   exponential backoff. A 4xx other than 429 is an answer and fails at once.
 * - `circuitBreaker` skips a dependency that failed repeatedly, so a caller fails in
 *   milliseconds with a clear reason instead of waiting out the full timeout every time.
 */

export class HttpStatusError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function isTransient(err: unknown): boolean {
  if (err instanceof HttpStatusError) return err.status === 429 || err.status >= 500;
  return err instanceof Error;
}

export interface RetryOptions {
  /** Total tries, the first included. */
  tries?: number;
  baseMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const tries = opts.tries ?? 3;
  const base = opts.baseMs ?? 500;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= tries || !isTransient(err)) throw err;
      await sleep(base * 2 ** (attempt - 1));
    }
  }
}

export class CircuitOpenError extends Error {
  constructor(
    readonly name_: string,
    readonly retryInMs: number,
  ) {
    super(`${name_} is down: skipped for ${Math.ceil(retryInMs / 1000)} s after repeated failures`);
  }
}

export interface Breaker {
  run<T>(fn: () => Promise<T>): Promise<T>;
  state(): 'closed' | 'open';
}

/** Opens after `threshold` failures in a row, stays open for `openMs`, then lets one call probe. */
export function circuitBreaker(name: string, opts: { threshold?: number; openMs?: number; now?: () => number } = {}): Breaker {
  const threshold = opts.threshold ?? 3;
  const openMs = opts.openMs ?? 30_000;
  const now = opts.now ?? Date.now;
  let failures = 0;
  let openUntil = 0;
  return {
    state: () => (failures >= threshold && now() < openUntil ? 'open' : 'closed'),
    async run(fn) {
      if (failures >= threshold && now() < openUntil) throw new CircuitOpenError(name, openUntil - now());
      try {
        const out = await fn();
        failures = 0;
        return out;
      } catch (err) {
        // Only a failure a retry could fix counts: a 4xx says the dependency is up.
        if (isTransient(err)) {
          failures++;
          if (failures >= threshold) openUntil = now() + openMs;
        }
        throw err;
      }
    },
  };
}
