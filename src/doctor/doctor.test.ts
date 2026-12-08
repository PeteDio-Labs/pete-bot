import { describe, expect, it } from 'bun:test';
import { DOCTOR_CHECKS, diagnose, doctorTools, firstFlag, looksWrong } from './doctor.js';
import { askDoctorTool } from '../lab/tools/doctor.js';
import { createDoctorHandler } from './server.js';
import { TRACERR_SPECS } from '../lab/tools/tracerr.js';

const answer = (texts: Record<string, string | 'throw' | 'fail'>) =>
  (async (url: string) => {
    const name = String(url).split('/').pop()!;
    const t = texts[name] ?? 'fine';
    if (t === 'throw') return new Response('x', { status: 502 });
    if (t === 'fail') return Response.json({ ok: false, error: 'sonarr is not answering' });
    return Response.json({ ok: true, result: { text: t } });
  }) as unknown as typeof fetch;
const tools = (texts: Record<string, string | 'throw' | 'fail'> = {}) => doctorTools({ baseUrl: 'http://t', token: 'k', fetch: answer(texts) });

describe('media-doctor', () => {
  it('holds only the allowlisted tracerr reads and no write tool', () => {
    const t = tools();
    expect([...t.keys()].sort()).toEqual([...DOCTOR_CHECKS].sort());
    expect([...t.keys()].sort()).toEqual(['check_disk_space', 'check_indexers', 'check_storage_pools', 'check_vpn', 'list_queue_errors', 'trace_request']);
    for (const tool of t.values()) expect(tool.readOnly).not.toBe(false);
    for (const name of DOCTOR_CHECKS) expect(TRACERR_SPECS.some((s) => s.name === name)).toBe(true);
    expect([...t.keys()].some((n) => /request_|search_missing|blocklist|update/.test(n))).toBe(false);
  });

  it('says what it examined, flags a problem and an unreadable check', async () => {
    const d = await diagnose(tools({ check_storage_pools: 'pool media SUSPENDED', check_vpn: 'throw', check_indexers: 'fail' }), { title: 'Survivor' });
    expect(d.findings).toHaveLength(6);
    expect(d.findings.find((f) => f.check === 'check_storage_pools')!.status).toBe('attention');
    expect(d.findings.find((f) => f.check === 'check_vpn')!.status).toBe('unreadable');
    expect(d.findings.find((f) => f.check === 'check_indexers')!.status).toBe('unreadable');
    expect(d.summary).toContain('Read 4 of 6 checks.');
    expect(d.summary).toContain('Could not read: check_vpn, check_indexers.');
  });

  it('skips the title check when no title is given and never reports an empty pass', async () => {
    const d = await diagnose(tools());
    expect(d.findings.map((f) => f.check)).not.toContain('trace_request');
    expect(d.summary).toBe('Read 5 of 5 checks. No check matched a failure word. Read each note to confirm.');
    expect(looksWrong('errors: No known data errors')).toBe(false);
    const dead = await diagnose(tools({ check_storage_pools: 'throw', check_disk_space: 'throw', check_vpn: 'throw', check_indexers: 'throw', list_queue_errors: 'throw' }));
    expect(dead.examined).toBe(0);
    expect(dead.summary).toContain('Read 0 of 5 checks.');
    expect(dead.summary).toContain('Nothing was read');
    expect(dead.summary).not.toContain('Nothing looks wrong');
  });

  it('rejects a whitespace title and a season with no title', async () => {
    const h = createDoctorHandler({ token: 'secret', tools: tools() });
    const post = (b: unknown) => h(new Request('http://d/v1/diagnose', { method: 'POST', headers: { authorization: 'Bearer secret' }, body: JSON.stringify(b) }));
    expect((await post({ title: '   ' })).status).toBe(400);
    expect((await post({ season: 2 })).status).toBe(400);
  });

  it('refuses with no token, a wrong token and unknown fields', async () => {
    const post = (h: ReturnType<typeof createDoctorHandler>, token: string | null, body: unknown) =>
      h(new Request('http://d/v1/diagnose', { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }));
    const open = createDoctorHandler({ token: '', tools: tools() });
    expect((await post(open, '', {})).status).toBe(401);
    const h = createDoctorHandler({ token: 'secret', tools: tools() });
    expect((await post(h, 'wrong', {})).status).toBe(401);
    expect((await post(h, 'secret', { title: 'x', delete: true })).status).toBe(400);
    const ok = await post(h, 'secret', { title: 'Survivor' });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { examined: number }).examined).toBe(6);
    const dead = createDoctorHandler({ token: 'secret', tools: tools({ check_storage_pools: 'throw', check_disk_space: 'throw', check_vpn: 'throw', check_indexers: 'throw', list_queue_errors: 'throw' }) });
    expect((await post(dead, 'secret', {})).status).toBe(502);
  });
});

describe('looksWrong', () => {
  it('passes healthy phrasings and catches a failure past 400 characters', async () => {
    for (const t of ['indexer not responding failed', 'no seeders stalled', 'not enough space low']) expect(looksWrong(t)).toBe(true);
    expect(looksWrong('tunnel disconnected, traffic unreachable')).toBe(true);
    const lead = `0 failed ${'row. '.repeat(120)}stalled`;
    expect(firstFlag(lead)).toBeGreaterThan(500);
    for (const t of ['tunnel up, no leak, port matches', '0 failed, 12 ok', '0 stalled, 0 failed', 'warnings: none', 'No queue errors', 'nothing is stuck', 'not low: 40% free', 'down: 0']) expect(looksWrong(t)).toBe(false);
    for (const t of ['indexer unhealthy', '3 errors', 'pool media SUSPENDED']) expect(looksWrong(t)).toBe(true);
    const d = await diagnose(tools({ list_queue_errors: `${'ok row. '.repeat(80)}failed to import` }));
    expect(d.findings.find((f) => f.check === 'list_queue_errors')!.status).toBe('attention');
  });
  it('treats empty tracerr text as unreadable', async () => {
    const d = await diagnose(tools({ check_vpn: '   ' }));
    expect(d.findings.find((f) => f.check === 'check_vpn')!.status).toBe('unreadable');
  });
  it('refuses a call with no Bearer prefix', async () => {
    const h = createDoctorHandler({ token: 'secret', tools: tools() });
    const r = await h(new Request('http://d/v1/diagnose', { method: 'POST', headers: { authorization: 'secret' }, body: '{}' }));
    expect(r.status).toBe(401);
  });
});

describe('ask_doctor', () => {
  it('forwards the question with the bearer and fails on a refusal or a bad body', async () => {
    let seen: { url: string; init?: RequestInit } | undefined;
    const ok = askDoctorTool({ baseUrl: 'http://d', token: 'tok', fetch: (async (url: string, init?: RequestInit) => { seen = { url, init }; return Response.json({ summary: 'Read 5 of 5 checks.', examined: 5 }); }) as unknown as typeof fetch });
    const out = await ok.run({ title: 'Survivor' });
    expect(seen!.url).toBe('http://d/v1/diagnose');
    expect((seen!.init!.headers as Record<string, string>).authorization).toBe('Bearer tok');
    expect(out.source).toContain('Read 5 of 5');
    const bad = (r: Response) => askDoctorTool({ baseUrl: 'http://d', token: 't', fetch: (async () => r) as unknown as typeof fetch });
    await expect(bad(new Response('', { status: 401 })).run({})).rejects.toThrow('refused');
    await expect(bad(Response.json({ nope: 1 })).run({})).rejects.toThrow('without a summary');
    await expect(bad(Response.json({ summary: 's', examined: 0 })).run({})).rejects.toThrow('read none');
  });
});
