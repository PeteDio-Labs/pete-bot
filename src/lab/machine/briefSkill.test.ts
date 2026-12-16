/** The brief skill: code decides whether to speak, the model only words the list, and a quiet morning sends nothing. */
import { describe, expect, it } from 'bun:test';
import type { CallModel, ModelResponse } from '../agent.js';
import { loadLabConfig } from '../config.js';
import { BRIEF_SLOT, briefDue, briefItems, briefSkill, parseBrief, runBrief } from './briefSkill.js';
import { BRIEF_CASES, BRIEF_THRESHOLDS, type BriefCase } from './replay/briefCases.js';
import { evaluateBriefs, overviewFixture, runBriefReplay } from './replay/briefScore.js';
import { SKILLS, runSkill } from './skills.js';

const text = (t: string): ModelResponse => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn' });
const counting = (reply: string) => {
  let calls = 0;
  const call: CallModel = async () => { calls++; return text(reply); };
  return { call, calls: () => calls };
};
const QUIET: BriefCase = { why: 'quiet', notUp: [], notRunning: [], mustSay: [] };
const STAGING: BriefCase = { why: 'staging', notUp: [], notRunning: [{ vmid: 249, name: 'staging-249', status: 'stopped' }], mustSay: [] };
const PLEX = BRIEF_CASES[0]!;
const deps = (c: BriefCase, m: CallModel, sent: string[], logs: Array<[string, unknown]> = [], ignoreVmids: number[] = []) => ({
  tools: overviewFixture(c), callModel: m, model: 'm', ignoreVmids, notify: async (msg: string) => { sent.push(msg); }, log: (msg: string, f?: Record<string, unknown>) => { logs.push([msg, f]); },
});

describe('the brief skill row', () => {
  it('is in the skill table as a scheduled, gathered skill that reads the overview only', () => {
    expect(SKILLS.find((s) => s.name === briefSkill.name)).toMatchObject({ kind: 'gathered', trigger: 'schedule', switch: 'LAB_SKILL_BRIEF' });
    expect(briefSkill.allowed).toEqual(['get_overview']);
    expect(new Set(SKILLS.map((s) => s.switch)).size).toBe(SKILLS.length);
  });
});

describe('runBrief', () => {
  it('sends nothing and asks no model on a morning when nothing needs Pedro, and logs what it read', async () => {
    const m = counting('{"brief":"x"}');
    const sent: string[] = [];
    const logs: Array<[string, unknown]> = [];
    const out = await runBrief('2026-12-16', deps(QUIET, m.call, sent, logs));
    expect(out).toMatchObject({ kind: 'quiet', examined: 1 });
    expect(sent).toEqual([]);
    expect(m.calls()).toBe(0);
    expect(logs.find(([msg]) => msg === 'skill brief quiet')?.[1]).toMatchObject({ examined: 1 });
  });

  it('leaves out a guest whose stop is its normal state, so the staging box does not fire a daily brief', async () => {
    const sent: string[] = [];
    expect((await runBrief('2026-12-16', deps(STAGING, counting('{"brief":"x"}').call, sent, [], [249]))).kind).toBe('quiet');
    expect(sent).toEqual([]);
    const loud = await runBrief('2026-12-16', deps(STAGING, counting('{"brief":"Good morning. Guest 249 staging-249 is stopped."}').call, sent));
    expect(loud.kind).toBe('sent');
    expect(sent[0]).toContain('staging-249');
  });

  it('sends the model words with a label and what was read, and keeps the words out of the journal', async () => {
    const sent: string[] = [];
    const logs: Array<[string, unknown]> = [];
    const out = await runBrief('2026-12-16', deps(PLEX, counting('{"brief":"Good morning. The plex-gpu 236 monitor is down."}').call, sent, logs));
    expect(out).toEqual({ kind: 'sent', by: 'model', examined: 1 });
    expect(sent[0]).toStartWith('**Morning brief** (worded by the local model from lab reads)\nGood morning. The plex-gpu 236 monitor is down.');
    expect(sent[0]).toContain('Read: 4 sections of the lab overview');
    expect(JSON.stringify(logs)).not.toContain('plex-gpu');
  });

  it('uses the template when the model invents a number, and when the model is down', async () => {
    const sent: string[] = [];
    const lie = await runBrief('2026-12-16', deps(PLEX, counting('{"brief":"Good morning. 14 monitors are down."}').call, sent));
    expect(lie).toMatchObject({ kind: 'sent', by: 'template' });
    expect(sent[0]).toContain('Good morning. One thing needs you. Monitor plex-gpu 236 is down.');
    const down: CallModel = async () => { throw new Error('ollama unreachable'); };
    expect(await runBrief('2026-12-16', deps(PLEX, down, sent))).toMatchObject({ kind: 'sent', by: 'template' });
  });

  it('says so when the overview could not be read, with no error text', async () => {
    const sent: string[] = [];
    const d = deps(PLEX, counting('{"brief":"x"}').call, sent);
    const broken = { ...d, tools: new Map() };
    const out = await runBrief('2026-12-16', broken);
    expect(out).toMatchObject({ kind: 'sent', by: 'template' });
    expect(sent[0]).toContain('The lab overview could not be read this morning.');
  });

  it('reports a DM that Reflex refused as failed, never as sent', async () => {
    const d = { ...deps(PLEX, counting('{"brief":"Good morning. The plex-gpu 236 monitor is down."}').call, []), notify: async () => { throw new Error('/v1/notify answered HTTP 503'); } };
    expect(await runBrief('2026-12-16', d)).toMatchObject({ kind: 'failed', error: '/v1/notify answered HTTP 503' });
  });
});

describe('briefItems and parseBrief', () => {
  it('names an unread section without its error text, and caps nothing silently', async () => {
    const r = await runSkill(briefSkill, { date: 'd', ignoreVmids: [] }, overviewFixture(BRIEF_CASES[4]!), counting('{"brief":"Good morning. The monitors could not be read."}').call, 'm');
    expect(r.output?.brief).toContain('monitors could not be read');
    expect(briefItems([{ tool: 'get_overview', ok: false, failed: 'refused' }], [])).toEqual(['The lab overview could not be read this morning.']);
  });
  it('strips links, mentions and markdown from the model words, and refuses an empty brief', () => {
    expect(parseBrief('{"brief":"Good morning @everyone see [x](http://evil.test) **now**"}')?.brief).toBe('Good morning everyone see xlink removed now');
    expect(parseBrief('{"brief":""}')).toBeNull();
    expect(parseBrief('not json')).toBeNull();
  });
});

describe('briefDue', () => {
  // 2026-12-16 12:00Z is 07:00 Eastern (EST, UTC-5). 2026-07-01 11:00Z is 07:00 Eastern (EDT, UTC-4).
  it('is due inside the Eastern window once per date, in winter and in summer', () => {
    expect(BRIEF_SLOT.hour).toBe(7);
    expect(briefDue(new Date('2026-12-16T12:00:00Z'), null)).toBe('2026-12-16');
    expect(briefDue(new Date('2026-12-16T12:09:00Z'), null)).toBe('2026-12-16');
    expect(briefDue(new Date('2026-12-16T12:05:00Z'), '2026-12-16')).toBeNull();
    expect(briefDue(new Date('2026-12-16T11:59:00Z'), null)).toBeNull();
    expect(briefDue(new Date('2026-12-16T12:10:00Z'), null)).toBeNull();
    expect(briefDue(new Date('2026-07-01T11:00:00Z'), '2026-06-30')).toBe('2026-07-01');
    expect(briefDue(new Date('2026-07-01T12:00:00Z'), null)).toBeNull();
  });
});

describe('the brief replay', () => {
  it('passes a model that says every item, fails one that leaves items out, and fails on zero cases', async () => {
    const good: CallModel = async (body) => {
      const items = (JSON.parse(String((body.messages as Array<{ content: string }>)[0]!.content)) as { items: string[] }).items;
      return text(JSON.stringify({ brief: `Good morning. ${items.join(' ')}` }));
    };
    const e = evaluateBriefs(await runBriefReplay(BRIEF_CASES, good, 'm'), BRIEF_THRESHOLDS);
    expect(e.examined).toBe(BRIEF_CASES.length);
    expect(e.pass).toBe(true);
    const vague: CallModel = async () => text('{"brief":"Good morning. A few things need a look today."}');
    expect(evaluateBriefs(await runBriefReplay(BRIEF_CASES, vague, 'm'), BRIEF_THRESHOLDS).failures.join(' ')).toContain('needed words');
    expect(evaluateBriefs([], BRIEF_THRESHOLDS).pass).toBe(false);
  });
});

describe('LAB_SKILL_BRIEF', () => {
  it('defaults to off with no ignored guest, parses a VMID list and refuses anything else', () => {
    const CA = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
    const KEY = '-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----\n';
    const read = (p: string) => (p.endsWith('github-app.pem') ? KEY : CA);
    const env = {
      LAB_ASK_TOKEN: 'a'.repeat(40), LAB_PVE_URL: 'https://192.168.50.10:8006', LAB_PVE_TOKEN_ID: 'lab-agent@pve!audit', LAB_PVE_TOKEN_SECRET: 'secret-value-123',
      LAB_VAULT_CLONE: '/v/a', LAB_IAC_CLONE: '/v/b', LAB_MEDIA_IAC_CLONE: '/v/c', LAB_GITHUB_APP_ID: '1234567', LAB_GITHUB_APP_INSTALLATION_ID: '89012345',
      LAB_VAULT_TOKEN: 'hvs.' + 'v'.repeat(24), LAB_NOTIFY_TOKEN: 'n'.repeat(40),
    };
    expect(loadLabConfig(env, read).skillBrief).toEqual({ mode: 'off', ignoreVmids: [] });
    expect(loadLabConfig({ ...env, LAB_SKILL_BRIEF: 'on', LAB_BRIEF_IGNORE_VMIDS: '249,250' }, read).skillBrief).toEqual({ mode: 'on', ignoreVmids: [249, 250] });
    expect(() => loadLabConfig({ ...env, LAB_BRIEF_IGNORE_VMIDS: '249; rm' }, read)).toThrow();
    expect(() => loadLabConfig({ ...env, LAB_SKILL_BRIEF: 'daily' }, read)).toThrow();
  });
});
