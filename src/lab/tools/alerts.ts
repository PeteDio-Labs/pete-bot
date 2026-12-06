/**
 * get_alert: look up one pete-bot Discord alert by the short ID it shows (AL-7K3F9).
 *
 * Read-only. It reads the append-only alert log that pete-bot writes on the same host; it
 * holds no credential and calls nothing. A missing log or an unknown ID is an error that says
 * what was read, never an empty answer that looks like "no such alert".
 *
 * The record holds the monitors, the probe's message (redacted by pete-bot), the request ID,
 * and the time of each post or edit. Related logs and metrics around that time are the next step.
 */
import { open } from 'node:fs/promises';
import { z } from 'zod';
import { LabToolError, type LabTool } from './types.js';

/** Read at most this much from the end of the log. */
export const ALERT_LOG_TAIL_BYTES = 4 * 1024 * 1024;
const MAX_EVENTS = 20;

const ID = /^AL-[0-9A-HJKMNP-TV-Z]{5}$/;

export function alertTool(logPath: string): LabTool {
  const input = z.object({
    // A plain string: the MCP schema builder supports no transforms. run() trims and upper-cases it.
    id: z.string().min(5).max(20).describe('The alert ID shown in the Discord message footer, such as AL-7K3F9'),
  });
  return {
    name: 'get_alert',
    description:
      'Look up one pete-bot Discord alert by the ID in its footer (AL-XXXXX): the monitors, the probe message, the request ID and the time of each post or edit. ' +
      'The result says how many log lines it examined, so an unknown ID reads as not found, not as a quiet system.',
    input,
    async run({ id: raw }: z.infer<typeof input>) {
      // Crockford base32: read aloud or typed on a phone, I and L mean 1 and O means 0.
      const id = raw.trim().toUpperCase().replace(/^AL-(.*)$/, (_m, rest: string) => `AL-${rest.replace(/[IL]/g, '1').replace(/O/g, '0')}`);
      if (!ID.test(id)) throw new LabToolError('the ID must look like AL-7K3F9 (five characters, no I, L, O or U)');
      const events: unknown[] = [];
      const notes: string[] = [];
      let total = 0;
      // The live log first, then the one rotated generation. Only the live log must exist.
      for (const [i, path] of [logPath, `${logPath}.1`].entries()) {
        let tail: { lines: string[]; bytes: number; whole: boolean };
        try {
          tail = await readTail(path);
        } catch (err) {
          if (i === 0) throw new LabToolError(`the alert log ${path} cannot be read: ${(err as Error).message}`);
          notes.push('no rotated log');
          continue;
        }
        let unreadable = 0;
        for (const line of tail.lines) {
          try {
            const e = JSON.parse(line) as { id?: string };
            if (e.id === id) events.push(e);
          } catch {
            unreadable++;
          }
        }
        total += tail.lines.length;
        notes.push(`${tail.lines.length} lines from ${i === 0 ? 'the log' : 'the rotated log'} (${tail.whole ? 'all ' : 'last '}${tail.bytes} bytes, ${unreadable} unreadable)`);
      }
      const examined = `${total} log lines: ${notes.join('; ')}`;
      if (events.length === 0) throw new LabToolError(`no alert ${id} in ${examined}`);
      // Each event carries the request ID in scope when it was posted. The same ID sits on the
      // journal lines pete-bot wrote then, so it is the key for the logs of that request in Loki.
      const requestIds = [...new Set(events.map((e) => (e as { requestId?: string }).requestId).filter((v): v is string => typeof v === 'string'))];
      return { source: `alert log: ${events.length} event(s) for ${id}, from ${examined}`, data: { id, requestIds, events: events.slice(-MAX_EVENTS) } };
    },
  };
}

/** The last ALERT_LOG_TAIL_BYTES of a file as whole lines. Throws when the file cannot be read. */
async function readTail(path: string): Promise<{ lines: string[]; bytes: number; whole: boolean }> {
  const fh = await open(path, 'r');
  try {
    const size = (await fh.stat()).size;
    const start = Math.max(0, size - ALERT_LOG_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n').filter((l) => l.length > 0);
    // A tail read can start mid-line: drop the first partial line.
    if (start > 0 && !(await startsOnLineBoundary(path, start))) lines.shift();
    return { lines, bytes: bytesRead, whole: start === 0 };
  } finally {
    await fh.close();
  }
}

/** True when the byte before `start` is a newline, so the first line of the tail is whole. */
async function startsOnLineBoundary(path: string, start: number): Promise<boolean> {
  const fh = await open(path, 'r');
  try {
    const b = Buffer.alloc(1);
    const { bytesRead } = await fh.read(b, 0, 1, start - 1);
    return bytesRead === 1 && b[0] === 0x0a;
  } finally {
    await fh.close();
  }
}
