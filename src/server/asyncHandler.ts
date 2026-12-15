/**
 * Catch what an async Express 4 handler throws.
 *
 * Express 4 ignores the promise an `async` handler returns. A throw that escapes it becomes an
 * unhandled rejection: the request hangs with no response and no log line. Wrap each async
 * handler in `asyncHandler` so the throw becomes a logged 500 instead.
 *
 * The log carries the error's name and the length of its message, never the message. A message
 * can quote a token or a DM body, and this repo logs lengths and ids only.
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { logger } from '../utils/index.js';

export function describeError(err: unknown): string {
  if (err instanceof Error) return `${err.name} (message of ${err.message.length} characters)`;
  return `non-Error value of type ${typeof err}`;
}

/** The handler for a floating promise from a non-Express caller, such as a Discord event. */
export function logRejection(where: string): (err: unknown) => void {
  return (err) => logger.error(`${where} rejected: ${describeError(err)}`);
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve()
      .then(() => fn(req, res, next))
      .catch((err: unknown) => {
        // The route pattern, never req.path: a path can carry a caller's own segment.
        const route = typeof req.route?.path === 'string' ? req.route.path : 'middleware';
        logger.error(`${req.method} ${route} threw: ${describeError(err)}`);
        if (!res.headersSent) res.status(500).json({ error: 'internal error' });
        else res.end();
      });
  };
}
