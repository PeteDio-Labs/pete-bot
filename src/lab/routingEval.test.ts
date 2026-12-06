import { describe, expect, it } from 'bun:test';
import { TRACERR_SPECS } from './tools/tracerr.js';
import { CASES } from './routingCases.js';
import { MEDIA_TOOLKITS } from './toolkits.js';
import { MEDIA_SYSTEM_PROMPT } from './agent.js';

describe('routing eval cases', () => {
  it('expect only tools tracerr offers or ask_doctor, and cover every media tool but the two broad ones', () => {
    const names = new Set(TRACERR_SPECS.map((s) => s.name));
    for (const c of CASES) for (const n of c.expect) expect(names.has(n) || MEDIA_TOOLKITS.doctor!.includes(n)).toBe(true);
    const covered = new Set(CASES.flatMap((c) => c.expect));
    expect([...names].filter((n) => !covered.has(n))).toEqual(['list_partial_files']);
  });
  it('puts the doctor rule first and keeps the trace_request fallback', () => {
    expect(MEDIA_SYSTEM_PROMPT).toContain('If you have ask_doctor, call it first');
    expect(MEDIA_SYSTEM_PROMPT).toContain('Without ask_doctor, for a named title, call trace_request');
  });
});
