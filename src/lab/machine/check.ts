/**
 * The check state's error classes. The model never sees an error's text, only one of these words,
 * so a tool error cannot leak an address, a token fragment or a stack trace into an answer.
 * The full text stays in the journal (`toolErrors` on the result).
 */
export type ErrorClass = 'auth' | 'timeout' | 'refused' | 'empty' | 'other';

export function classifyError(message: string): ErrorClass {
  const m = message.toLowerCase();
  // Most specific first: a connection error that mentions a timeout is a refusal, and a 401 is read
  // only as an HTTP status ("HTTP 401"), never as a bare number.
  if (/econnrefused|connection refused|connectionrefused|unreachable|econnreset|enotfound/.test(m)) return 'refused';
  if (/http (401|403)\b|\bstatus (401|403)\b|refused the .*token|unauthori[sz]ed|forbidden/.test(m)) return 'auth';
  if (/timed out|timeout|etimedout|aborted/.test(m)) return 'timeout';
  if (/no match|read none|returned nothing|nothing back/.test(m)) return 'empty';
  return 'other';
}

export interface StepRecord {
  tool: string;
  ok: boolean;
  /** What the tool read, from its own `source` line. Present when ok. */
  source?: string;
  /** The tool's data as capped JSON. Present when ok. */
  data?: string;
  /** Present when not ok: a class, never the text. */
  failed?: ErrorClass;
}
