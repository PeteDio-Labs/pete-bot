import { describe, expect, test } from 'bun:test';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { asyncHandler, describeError } from './asyncHandler.js';

async function withApp(setup: (app: express.Express) => void, run: (base: string) => Promise<void>) {
  const app = express();
  setup(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

describe('asyncHandler', () => {
  test('a throw becomes a 500 and the message stays out of the body', async () => {
    await withApp(
      (app) =>
        app.get('/boom', asyncHandler(async () => {
          throw new Error('secret-token-123');
        })),
      async (base) => {
        const res = await fetch(`${base}/boom`);
        expect(res.status).toBe(500);
        const text = await res.text();
        expect(text).toContain('internal error');
        expect(text).not.toContain('secret-token-123');
      },
    );
  });

  test('a handler that answers is left alone', async () => {
    await withApp(
      (app) => app.get('/ok', asyncHandler(async (_req, res) => void res.json({ ok: true }))),
      async (base) => {
        const res = await fetch(`${base}/ok`);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ok: true });
      },
    );
  });

  test('a synchronous throw is caught too', async () => {
    await withApp(
      (app) =>
        app.get('/sync', asyncHandler(() => {
          throw new TypeError('x');
        })),
      async (base) => expect((await fetch(`${base}/sync`)).status).toBe(500),
    );
  });
});

describe('describeError', () => {
  test('names the error and counts the message without quoting it', () => {
    const out = describeError(new RangeError('Bearer abc123'));
    expect(out).toBe('RangeError (message of 13 characters)');
    expect(out).not.toContain('abc123');
  });
  test('describes a non-Error value by its type', () => {
    expect(describeError('oops')).toBe('non-Error value of type string');
  });
});
