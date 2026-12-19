/**
 * The missing-title fix (PET-1069): when the doctor finds the stack healthy and only the title missing,
 * the machine ends in a Confirm card for one search instead of a paragraph.
 *
 * ⚠ CODE DECIDES, NOT THE MODEL. `searchIsNextStep` reads the doctor's own findings. A stack with a
 * failing indexer, a full volume or a dead VPN gets no card: a search would only queue behind the fault.
 * ⚠ THE CARD COMES FROM request_action. This file builds no proposal. It calls the same tool the chat
 * loop uses, so the library match, the typo rule and tracerr's dry run apply, and a tap runs nothing
 * until Pedro presses Confirm.
 */
import type { Proposal } from '../tools/propose.js';

/** The checks that describe the stack, not the title. Any one of them flagged means fix the stack first. */
const STACK_CHECKS = ['check_storage_pools', 'check_disk_space', 'check_vpn', 'check_indexers', 'list_queue_errors'] as const;

interface DoctorData {
  examined?: unknown;
  unreadable?: unknown;
  findings?: Array<{ check?: unknown; status?: unknown }>;
}

export type SearchDecision = { propose: true } | { propose: false; why: string };

/** True only when every stack check was read and is ok, and the title's own check flagged something. */
export function searchIsNextStep(data: unknown): SearchDecision {
  // A capped result keeps valid JSON but turns `data` into a string prefix. That is "not read whole", not "not reported".
  if (typeof data === 'string') return { propose: false, why: 'the doctor result was cut, so it was not read whole' };
  const d = (data && typeof data === 'object' ? data : {}) as DoctorData;
  const findings = Array.isArray(d.findings) ? d.findings : [];
  const status = (check: string): unknown => findings.find((f) => f.check === check)?.status;
  for (const c of STACK_CHECKS) {
    const s = status(c);
    if (s === undefined) return { propose: false, why: `the doctor did not report ${c}` };
    if (s !== 'ok') return { propose: false, why: `${c} is ${String(s)}, so the stack comes first` };
  }
  const title = status('trace_request');
  if (title === undefined) return { propose: false, why: 'the doctor read no title' };
  if (title !== 'attention') return { propose: false, why: `the title check is ${String(title)}, so nothing points at a search` };
  return { propose: true };
}

/** The proposal inside request_action's own JSON output, or null. */
export function proposalFrom(text: string): Proposal | null {
  try {
    const p = (JSON.parse(text) as { data?: { proposal?: Proposal } }).data?.proposal;
    // Only a search card with a Confirm button counts. A "choose" card (a typo or an ambiguous title) has
    // no Confirm, so the machine must not say "Tap Confirm" over it.
    return p && typeof p === 'object' && p.action === 'download' && p.confirm === true ? p : null;
  } catch {
    return null;
  }
}
