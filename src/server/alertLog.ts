/**
 * Alert IDs and the append-only alert log (observability phase 2).
 *
 * Every alert pete-bot posts to Discord carries a short ID, such as AL-7K3F9. Pedro pastes it
 * to Claude, and the lab MCP's get_alert tool finds the record here.
 *
 * THE ID. It is five characters of Crockford base32 (no I, L, O or U) from a hash, so it reads
 * aloud and on a phone. An incident batch's ID derives from its batch id, so every edit of one
 * Discord message shows the same ID. A standalone embed derives from its monitor and time.
 *
 * THE LOG. One JSON line per post or edit, appended, never rewritten. Each line holds the
 * monitor names, the probe's message (cut and redacted), the request ID in scope, and the time.
 * A failed write logs a warning and never blocks the alert: the DM is the job. A line is written
 * after the DM or edit succeeds, so the log holds what Discord showed. Past 8 MiB the log rotates
 * to one older generation.
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { config } from '../config.js';
import { currentRequestId, logger } from '../utils/index.js';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** AL- plus five Crockford base32 characters from a SHA-256 of the key. */
export function alertShortId(key: string): string {
  const h = createHash('sha256').update(key).digest();
  let out = '';
  for (let i = 0; i < 5; i++) out += ALPHABET[h[i]! & 31];
  return `AL-${out}`;
}

export interface AlertEvent {
  ts: string;
  id: string;
  kind: 'down' | 'up' | 'info';
  monitors: string[];
  detail: string;
  requestId?: string;
}

/**
 * Secret-shaped strings become [redacted] before a probe message is stored. This is a safety
 * net, not a promise: it cannot know every credential format.
 */
export function redact(text: string): string {
  return text
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]')
    .replace(/\b(?:hvs|hvb|hvr|ghp|gho|ghs|ghu|github_pat|xox[abprs]|sk|AKIA|ASIA)[-_.A-Za-z0-9]{10,}/g, '[redacted]')
    .replace(/\bs\.[A-Za-z0-9]{20,}/g, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{3,}/g, '[redacted]')
    .replace(/(:\/\/)[^\s/@:]+:[^\s/@]+@/g, '$1[redacted]@')
    // key=value, key: value and "key":"value", where the key ends in token, password, secret or key.
    .replace(/(["']?[A-Za-z0-9_-]*(?:token|password|passwd|secret|api[_-]?key)["']?\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1[redacted]');
}

export function alertLogPath(): string {
  if (config.alerts.logPath) return config.alerts.logPath;
  return config.alerts.statePath ? join(dirname(config.alerts.statePath), 'alert-events.jsonl') : '';
}

/** One generation is kept: past this size the log moves to <path>.1 and a new one starts. */
export const ALERT_LOG_MAX_BYTES = 8 * 1024 * 1024;
const madeDirs = new Set<string>();

/** A fresh ID for a standalone alert, which belongs to no batch. */
export function standaloneAlertId(monitor: string): string {
  return alertShortId(`${monitor}:${Date.now()}:${randomBytes(4).toString('hex')}`);
}

/** Append one event under an ID that alertShortId made. Never throws, and never blocks the alert. */
export function recordAlert(kind: AlertEvent['kind'], id: string, monitors: string[], detail: string): void {
  try {
    const names = monitors.slice(0, 40);
    const rid = currentRequestId();
    const event: AlertEvent = {
      ts: new Date().toISOString(),
      id,
      kind,
      monitors: names,
      detail: redact(String(detail ?? '')).slice(0, 900),
      ...(rid ? { requestId: rid } : {}),
    };
    // The journal line ships to Loki and carries request_id too, so the ID is searchable there.
    // The probe detail stays out of it.
    logger.info(`[alert] id=${id} kind=${kind} monitors=${names.join(',')}`);
    const path = alertLogPath();
    if (!path) return;
    const dir = dirname(path);
    if (!madeDirs.has(dir)) {
      mkdirSync(dir, { recursive: true });
      madeDirs.add(dir);
    }
    try {
      if (statSync(path).size > ALERT_LOG_MAX_BYTES) renameSync(path, `${path}.1`);
    } catch {
      // No file yet: nothing to rotate.
    }
    appendFileSync(path, `${JSON.stringify(event)}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch (err) {
    logger.warn(`[alertLog] cannot record ${id}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
