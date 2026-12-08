import { describe, expect, it } from 'bun:test';
import { SYSTEM_PROMPT } from './agent.js';
import { KNOWN_FIXES, KUMA_FIXES, knownFixesBlock } from './knownFixes.js';
import { SYSTEM } from '../server/triage.js';

describe('known fixes', () => {
  it('names the three faults', () => {
    const all = KNOWN_FIXES.join('\n');
    expect(all).toContain('standby');
    expect(all).toContain('us-east-2');
    expect(all).toContain('ansible-galaxy');
  });
  it('reaches both the lab prompt and the Kuma triage prompt', () => {
    expect(SYSTEM_PROMPT).toContain(knownFixesBlock());
    for (const f of KUMA_FIXES) expect(SYSTEM).toContain(f);
    expect(SYSTEM).not.toContain('us-east-2');
  });
  it('gives no tool or button: every fix is plain text under 400 characters', () => {
    for (const f of KNOWN_FIXES) expect(f.length).toBeLessThan(400);
  });
});
