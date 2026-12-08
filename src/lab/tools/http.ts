/**
 * check_http (PET-768 follow-up): one read-only HTTP check of a lab or pdlab.dev URL.
 *
 * Cloud threads cannot reach the lab, so a live check of a staging page, a route or a health
 * endpoint had no tool. This runs the request from 237 and returns the status, the timing and a
 * few headers. It never returns the body, so a page cannot carry text back into a thread.
 *
 * ⚠ ALLOWLISTED HOSTS ONLY. The host must be `pdlab.dev`, a subdomain of it, or an address in
 * 192.168.50.0/24. Anything else is refused before a request leaves, so the tool cannot reach the
 * internet at large, the cloud metadata address or another private range.
 * ⚠ DEFAULT PORTS ONLY, so the tool is not a port scanner for the LAN's admin interfaces.
 * ⚠ GET or HEAD only, no redirect followed (the redirect target is reported), no credential sent.
 * ⚠ A refused connection or a timeout is an error, never an empty success.
 */
import { z } from 'zod';
import { fetchWithTimeout, LabToolError, type LabTool } from './types.js';

export interface HttpProbeConfig {
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** Whether a hostname may be probed. Exported for tests. */
export function hostAllowed(host: string): boolean {
  const h = host.toLowerCase();
  if (h === 'pdlab.dev' || h.endsWith('.pdlab.dev')) return true;
  const m = /^192\.168\.50\.(\d{1,3})$/.exec(h);
  return m !== null && Number(m[1]) <= 255;
}

const input = z.object({
  url: z.string().url().max(500).describe('An http or https URL on pdlab.dev, a subdomain, or 192.168.50.x'),
  method: z.enum(['GET', 'HEAD']).default('GET').describe('GET or HEAD'),
});

const KEEP = ['content-type', 'content-length', 'server', 'location', 'cache-control', 'cf-cache-status'];

export function httpProbeTool(cfg: HttpProbeConfig = {}): LabTool<typeof input> {
  return {
    name: 'check_http',
    description:
      'One live HTTP check from the lab: status code, timing, a few headers and any redirect target. Hosts: pdlab.dev, its subdomains, and 192.168.50.x. ' +
      'It returns no body. Use it to confirm a route, a staging page or a health endpoint answers.',
    input,
    async run({ url, method }) {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new LabToolError('check_http reads only http and https URLs');
      if (u.username || u.password) throw new LabToolError('check_http refuses a URL with credentials');
      if (u.port !== '') throw new LabToolError('check_http reads only the default ports, 80 and 443');
      if (!hostAllowed(u.hostname)) throw new LabToolError(`check_http refuses ${u.hostname}: allowed hosts are pdlab.dev, its subdomains and 192.168.50.x`);
      const start = Date.now();
      let res: Response;
      try {
        res = await fetchWithTimeout(cfg.fetch ?? fetch, u.toString(), { method, redirect: 'manual' }, cfg.timeoutMs ?? 10_000, 'check_http');
      } catch (err) {
        if (err instanceof LabToolError) throw err;
        throw new LabToolError(`check_http could not reach ${u.hostname}: ${(err as Error).message.slice(0, 200)}`);
      }
      const ms = Date.now() - start;
      const headers: Record<string, string> = {};
      for (const k of KEEP) {
        const v = res.headers.get(k);
        if (v) headers[k] = v.slice(0, 200);
      }
      await res.body?.cancel();
      return {
        source: `${method} ${u.origin}${u.pathname} from 237, no body read`,
        data: { status: res.status, ok: res.status >= 200 && res.status < 300, ms, headers },
      };
    },
  };
}
