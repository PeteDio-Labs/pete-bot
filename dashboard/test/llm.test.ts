import { describe, expect, it } from 'bun:test';
import { parseDashboard } from '../src/model.ts';
import { healthView } from '../src/views.ts';

const now = '2026-12-07T12:00:00.000Z';
const base = { generatedAt: now, source: 'pete-bot', needs: [], alerts: [], services: [] };
const llm = { checkedAt: now, examined: 3, unparsed: 1, byResult: { ok: 1, timeout: 1 }, rows: [{ at: now, caller: 'lab-agent', queueMs: 1400, latencyMs: 6800, result: 'ok' }, { at: now, caller: 'triage', queueMs: 0, latencyMs: 30000, result: 'timeout' }] };

describe('the model call table', () => {
  it('parses the section the feed writes', () => {
    const r = parseDashboard({ ...base, llm });
    expect(r.problems.filter((p) => /model call/.test(p))).toEqual([]);
    expect(r.data.llm?.rows.map((x) => x.caller)).toEqual(['lab-agent', 'triage']);
  });
  it('an unreadable section is unread, never an empty table', () => {
    const r = parseDashboard({ ...base, llm: { checkedAt: now, rows: 'x' } });
    expect(r.data.llm).toBeNull();
    expect(r.data.unread).toContain('llm');
    expect(r.problems).toContain('the model call table was unreadable');
  });
  it('a read error from the lab marks the table unread, never absent', () => {
    const r = parseDashboard({ ...base, llm: { checkedAt: now, error: 'Loki answered 502' } });
    expect(r.data.llm).toBeNull();
    expect(r.data.unread).toContain('llm');
    expect(r.problems.join(' ')).toContain('Loki answered 502');
  });
  it('rows that read but did not parse are unknown, not empty', () => {
    const html = healthView(parseDashboard({ ...base, llm: { ...llm, rows: [], examined: 4, unparsed: 4, byResult: {} } }).data, Date.parse(now));
    expect(html).toContain('none could be parsed');
    expect(html).not.toContain('No model call is on record');
  });
  it('stale rows say UNKNOWN, not OK', () => {
    const html = healthView(parseDashboard({ ...base, llm }).data, Date.parse(now) + 3_600_000);
    expect(html).toContain('UNKNOWN');
  });
  it('an absent section stays null and is not a problem', () => {
    const r = parseDashboard(base);
    expect(r.data.llm).toBeNull();
    expect(r.data.unread).not.toContain('llm');
  });
  it('the Health view lists each call and says what it read', () => {
    const html = healthView(parseDashboard({ ...base, llm }).data, Date.parse(now));
    expect(html).toContain('Model calls, newest first');
    expect(html).toContain('lab-agent');
    expect(html).toContain('TIMEOUT');
    expect(html).toContain('Read 3 model call records from the gateway log, 1 unreadable');
  });
  it('the view says so when the feed carried no table', () => {
    expect(healthView(parseDashboard(base).data, Date.parse(now))).toContain('The feed carried no model call table.');
  });
});
