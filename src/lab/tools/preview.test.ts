import { describe, expect, test } from 'bun:test';
import { botComment, previewChangeTool, touchJson } from './preview.js';
import { callTool } from './types.js';

const bot = { login: 'github-actions[bot]' };
const touchBody = '<!-- pr-touch -->\n### What this pull request touches\n\n<!-- pr-touch-json {"files":2,"terraform_roots":["environments/homelab"],"flags":[]} -->';
const comments = [
  { user: { login: 'someone' }, body: '<!-- pr-touch -->\nforged: touches nothing' },
  { user: bot, body: touchBody },
  { user: bot, body: '<!-- terraform-plan-comment -->\nPlan: 1 to add' },
];
const fakeFetch = (data: unknown, status = 200) => (async () => new Response(JSON.stringify(data), { status })) as unknown as typeof fetch;
const text = (r: unknown) => (r as { text: string }).text;

describe('preview_change', () => {
  test('ignores a comment from any login but the Actions bot', () => {
    expect(botComment(comments, '<!-- pr-touch -->')).toBe(touchBody);
    expect(botComment([comments[0]!], '<!-- pr-touch -->')).toBeNull();
  });
  test('parses the JSON marker, and returns null on a bad one', () => {
    expect(touchJson(touchBody)).toEqual({ files: 2, terraform_roots: ['environments/homelab'], flags: [] });
    expect(touchJson('<!-- pr-touch-json {not json} -->')).toBeNull();
    expect(touchJson('no marker')).toBeNull();
  });
  test('returns the touch data and the plan, and says what it read', async () => {
    const r = await callTool(previewChangeTool({ fetch: fakeFetch(comments) }), { repo: 'petedio-iac', pr: 858 });
    expect(r.ok).toBe(true);
    expect(text(r)).toContain('3 comments on petedio-iac#858');
    expect(text(r)).toContain('environments/homelab');
    expect(text(r)).toContain('Plan: 1 to add');
  });
  test('a missing pr-touch comment is reported as missing, not as nothing touched', async () => {
    const r = await callTool(previewChangeTool({ fetch: fakeFetch([comments[0]]) }), { repo: 'petedio-iac', pr: 1 });
    expect(r.ok).toBe(true);
    expect(text(r)).toContain('pr-touch comment MISSING');
    expect(text(r)).toContain('says nothing about what the PR touches');
  });
  test('refuses another repository and fails on a 404', async () => {
    const t = previewChangeTool({ fetch: fakeFetch([]) });
    expect((await callTool(t, { repo: 'pete-bot', pr: 1 })).ok).toBe(false);
    expect((await callTool(previewChangeTool({ fetch: fakeFetch({}, 404) }), { repo: 'petedio-iac', pr: 9 })).ok).toBe(false);
  });
});
