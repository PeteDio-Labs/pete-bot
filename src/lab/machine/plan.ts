/**
 * The plan state's output and the validate state.
 *
 * ⚠ VALIDATE IS CODE. It trusts nothing in the plan. It keeps only tools the intent allows,
 * adds a required tool the model left out, and drops a year the user never typed. This is where
 * three of the 2026-12-06 failures stop: a year Qwen invented ("The Runner" 2019), a missing-title
 * question that skipped the doctor, and a tool named for a different job.
 */
import { z } from 'zod';
import { ALL_INTENTS, READ_INTENTS, isReadIntent } from './intents.js';

const Step = z.object({ tool: z.string().min(1).max(60), args: z.record(z.string(), z.unknown()).default({}) });
const AskUser = z.object({
  question: z.string().min(3).max(200),
  options: z.array(z.object({ label: z.string().min(1).max(40), reply: z.string().min(3).max(200) })).min(2).max(4),
});
export const PlanSchema = z.object({
  intent: z.enum(ALL_INTENTS),
  title: z.string().min(1).max(200).optional(),
  year: z.number().int().min(1888).max(2200).optional(),
  steps: z.array(Step).max(6).default([]),
  ask_user: AskUser.optional(),
});
export type Plan = z.infer<typeof PlanSchema>;

/** The first JSON object in the text, in a fence or in prose. Null when there is none or it is not a plan. */
export function parsePlan(text: string): Plan | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  for (let end = text.lastIndexOf('}'); end > start; end = text.lastIndexOf('}', end - 1)) {
    try {
      const parsed = PlanSchema.safeParse(JSON.parse(text.slice(start, end + 1)));
      return parsed.success ? parsed.data : null;
    } catch {
      // A shorter slice may still be the object.
    }
  }
  return null;
}

const stripYear = (t: string): string => t.replace(/\s*\(?\b(1[89]\d\d|2[01]\d\d)\b\)?\s*$/, '').trim();

export function validatePlan(plan: Plan, question: string, available: ReadonlySet<string>): { plan: Plan; notes: string[] } {
  const notes: string[] = [];
  const out: Plan = { ...plan, steps: [] };
  // A year counts only when the user typed it.
  if (plan.year !== undefined && !new RegExp(`\\b${plan.year}\\b`).test(question)) {
    delete out.year;
    notes.push(`dropped year ${plan.year}: the question does not contain it`);
  }
  const spec = READ_INTENTS[plan.intent];
  if (!spec) return { plan: out, notes };
  const typedYear = out.year !== undefined;
  if (out.title && !typedYear) out.title = stripYear(out.title) || out.title;
  const seen = new Set<string>();
  for (const s of plan.steps) {
    if (!available.has(s.tool)) { notes.push(`dropped ${s.tool}: not a tool`); continue; }
    if (!spec.tools.includes(s.tool)) { notes.push(`dropped ${s.tool}: not allowed for ${plan.intent}`); continue; }
    if (seen.has(s.tool)) continue;
    seen.add(s.tool);
    const args = { ...s.args };
    if (typeof args.title === 'string' && !typedYear) args.title = stripYear(args.title) || args.title;
    out.steps.push({ tool: s.tool, args });
  }
  for (const req of spec.required) {
    if (!available.has(req) || seen.has(req)) continue;
    out.steps.unshift({ tool: req, args: out.title ? { title: out.title } : {} });
    notes.push(`added ${req}: required for ${plan.intent}`);
  }
  // Required tools run first.
  out.steps.sort((a, b) => Number(spec.required.includes(b.tool)) - Number(spec.required.includes(a.tool)));
  return { plan: out, notes };
}

export { isReadIntent };
