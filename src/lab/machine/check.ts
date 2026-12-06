/**
 * The check state's error classes. The model never sees an error's text, only one of these words,
 * so a tool error cannot leak an address, a token fragment or a stack trace into an answer.
 * The full text stays in the journal (`toolErrors` on the result).
 */
export type ErrorClass = 'auth' | 'timeout' | 'refused' | 'empty' | 'other';

export function classifyError(message: string): ErrorClass {
  const m = message.toLowerCase();
  if (/\b(401|403)\b|refused the .*token|unauthori[sz]ed|forbidden/.test(m)) return 'auth';
  if (/timed out|timeout|aborted/.test(m)) return 'timeout';
  if (/econnrefused|connection refused|unreachable|econnreset|enotfound|connectionrefused/.test(m)) return 'refused';
  if (/no match|read none|returned nothing|empty/.test(m)) return 'empty';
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
