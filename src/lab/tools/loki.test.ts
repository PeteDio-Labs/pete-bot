import { describe, expect, it, mock } from 'bun:test';
import { LOKI_LINE_CHARS, LOKI_MAX_LINES, queryLogsTool, traceRequestTool } from './loki.js';
import { inputJsonSchema } from '../../mcp-kit/tool.js';

const NOW = 1_800_000_000_000;
const ns = (ms: number) => `${ms}000000`;
const reply = (result: unknown[], status = 200) => new Response(JSON.stringify({ status: 'success', data: { result } }), { status });
const cfgWith = (f: unknown) => ({ baseUrl: 'http://loki:3100', fetch: f as typeof fetch, now: () => NOW });
const urlOf = (f: ReturnType<typeof mock>) => new URL(String((f.mock.calls[0] as unknown as [string])[0]));

describe('query_logs', () => {
  it('builds the selector itself, sorts oldest first, redacts and cuts lines', async () => {
    const f = mock(async () =>
      reply([
        { stream: { host: 'media-dash-237', unit: 'pete-bot.service', level: 'err', job: 'journald' }, values: [[ns(NOW - 1000), 'later Bearer abcdefgh12345'], [ns(NOW - 5000), 'x'.repeat(900)]] },
      ]),
    );
    const t = queryLogsTool(cfgWith(f));
    const res = (await t.run(t.input.parse({ host: 'media-dash-237', unit: 'pete-bot.service', level: 'err', text: 'refused' }))) as { source: string; data: { lines: { line: string; at: string }[] } };
    const q = urlOf(f).searchParams;
    expect(q.get('query')).toBe('{job=~".+", host="media-dash-237", unit="pete-bot.service", level="err"} |= "refused"');
    expect(q.get('direction')).toBe('backward');
    expect(Number(q.get('end'))).toBe(NOW * 1e6);
    expect(Number(q.get('end')) - Number(q.get('start'))).toBe(30 * 60_000 * 1e6);
    expect(res.data.lines[0]!.line.length).toBe(LOKI_LINE_CHARS);
    expect(res.data.lines[1]!.line).toBe('later Bearer [redacted]');
    expect(res.source).toContain('2 line(s) from 1 stream(s)');
  });
  it('escapes quotes and backslashes in text, and refuses control characters', async () => {
    const f = mock(async () => reply([]));
    const t = queryLogsTool(cfgWith(f));
    await t.run(t.input.parse({ text: 'a"} |= "b\\c' }));
    expect(urlOf(f).searchParams.get('query')).toBe('{job=~".+"} |= "a\\"} |= \\"b\\\\c"');
    expect(() => t.input.parse({ text: 'line\nbreak' })).toThrow();
  });
  it('refuses bad hosts, units, levels, windows and limits, and an empty filter', async () => {
    const t = queryLogsTool(cfgWith(mock(async () => reply([]))));
    for (const bad of [{ host: 'a"b' }, { host: 'UPPER' }, { unit: 'x y' }, { level: 'loud' }, { text: 'ok', since_minutes: 361 }, { text: 'ok', limit: LOKI_MAX_LINES + 1 }, { request_id: 'short' }, { text: 'ok', extra: 1 }]) {
      expect(() => t.input.parse(bad)).toThrow();
    }
    await expect(t.run(t.input.parse({}))).rejects.toThrow(/at least one of/);
  });
  it('says when the limit was reached', async () => {
    const values = Array.from({ length: 3 }, (_, i) => [ns(NOW - i), `l${i}`]);
    const t = queryLogsTool(cfgWith(mock(async () => reply([{ stream: {}, values }]))));
    const res = await t.run(t.input.parse({ text: 'l0', limit: 3 }));
    expect(res.source).toContain('limit reached');
  });
  it('throws on HTTP errors, a bad body and an unreachable Loki, and never returns empty for them', async () => {
    for (const f of [mock(async () => reply([], 500)), mock(async () => new Response('nope', { status: 200 })), mock(async () => { throw new Error('ECONNREFUSED'); })]) {
      const t = queryLogsTool(cfgWith(f));
      await expect(t.run(t.input.parse({ text: 'ok' }))).rejects.toThrow();
    }
  });
  it('has a JSON schema for MCP listing', () => {
    expect(inputJsonSchema(queryLogsTool(cfgWith(mock())).input)).toMatchObject({ type: 'object' });
    expect(inputJsonSchema(traceRequestTool(cfgWith(mock())).input)).toMatchObject({ type: 'object', required: ['request_id'] });
  });
});

describe('trace_request', () => {
  it('lists the hops and returns lines for one request ID', async () => {
    const f = mock(async () =>
      reply([
        { stream: { host: 'media-dash-237', unit: 'pete-bot.service' }, values: [[ns(NOW - 3000), '{"request_id":"abcd1234ef"} start']] },
        { stream: { host: 'media-dash-237', unit: 'lab-agent.service' }, values: [[ns(NOW - 2000), '{"request_id":"abcd1234ef"} ask']] },
      ]),
    );
    const t = traceRequestTool(cfgWith(f));
    const res = (await t.run(t.input.parse({ request_id: 'abcd1234ef' }))) as { data: { hops: string[]; lines: { unit: string }[] } };
    expect(urlOf(f).searchParams.get('query')).toBe('{job=~".+"} |= "abcd1234ef"');
    expect(res.data.hops).toEqual(['media-dash-237/pete-bot.service', 'media-dash-237/lab-agent.service']);
    expect(res.data.lines.map((l) => l.unit)).toEqual(['pete-bot.service', 'lab-agent.service']);
  });
  it('refuses a request ID with LogQL in it', () => {
    const t = traceRequestTool(cfgWith(mock()));
    expect(() => t.input.parse({ request_id: 'abcd1234"} |= "x' })).toThrow();
  });
});
