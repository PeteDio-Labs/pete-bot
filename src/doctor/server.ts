import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { diagnose, type DoctorCheck } from './doctor.js';
import type { LabTool } from '../lab/tools/types.js';

const ask = z.object({ title: z.string().trim().min(1).max(200).optional(), season: z.number().int().min(0).max(100).optional(), episode: z.number().int().min(0).max(1000).optional() }).strict().refine((v) => v.title || (v.season === undefined && v.episode === undefined), { message: 'season and episode need a title', path: ['title'] });

function tokenOk(given: string | null, want: string): boolean {
  const a = Buffer.from(given ?? '');
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** POST /v1/diagnose with a bearer token. An empty token refuses every call, so auth never falls open. */
export function createDoctorHandler(opts: { token: string; tools: Map<DoctorCheck, LabTool> }) {
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (url.pathname === '/health') return Response.json({ ok: true, checks: opts.tools.size });
    if (url.pathname !== '/v1/diagnose' || req.method !== 'POST') return Response.json({ error: 'not found' }, { status: 404 });
    const header = req.headers.get('authorization') ?? '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!opts.token || !tokenOk(bearer, opts.token)) return Response.json({ error: 'unauthorized' }, { status: 401 });
    const parsed = ask.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: 'bad request', detail: parsed.error.issues.map((i) => i.path.join('.')).join(',') }, { status: 400 });
    // Log lengths, never the title.
    console.log(JSON.stringify({ msg: 'doctor diagnose', titleLength: parsed.data.title?.length ?? 0 }));
    const d = await diagnose(opts.tools, parsed.data);
    // Reading nothing is a failure, never a 200 that looks like a pass.
    return Response.json(d, { status: d.examined === 0 ? 502 : 200 });
  };
}
