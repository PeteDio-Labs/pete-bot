/**
 * bun run replay: score the plan state and the alert skill against their replay sets on the live model.
 *   LAB_OLLAMA_URL (default http://192.168.50.246:11434), LAB_MODEL (default qwen3:8b), and LLM_GATEWAY_URL plus
 *   LLM_GATEWAY_TOKEN to go through the gateway. Exits 1 below any threshold, and prints how many cases it read.
 */
import { gatewayFromEnv } from '../../../clients/llmGateway.js';
import { ollamaCaller } from '../../ollama.js';
import { CASES, THRESHOLDS } from './cases.js';
import { evaluate, runReplay } from './score.js';
import { READ_INTENTS } from '../intents.js';
import { ALERT_CASES, ALERT_THRESHOLDS } from './alertCases.js';
import { evaluateAlerts, runAlertReplay } from './alertScore.js';

const url = process.env.LAB_OLLAMA_URL ?? 'http://192.168.50.246:11434';
const model = process.env.LAB_MODEL ?? 'qwen3:8b';
const gateway = gatewayFromEnv(process.env.LLM_GATEWAY_URL, process.env.LLM_GATEWAY_TOKEN);
const tools = [...new Set(Object.values(READ_INTENTS).flatMap((i) => i.tools))];
const caller = ollamaCaller(url, 8192, fetch, gateway);
const results = await runReplay(CASES, tools, caller, model);
const e = evaluate(results, THRESHOLDS);
for (const r of results) console.log(`${r.plan?.intent === r.case.intent ? 'ok  ' : 'MISS'} ${String(r.ms).padStart(5)} ms  ${r.case.question}  -> ${r.plan ? `${r.plan.intent} ${r.plan.title ?? ''}` : `unparsed (${r.why ?? 'no reason'})`}`);
console.log(`examined ${e.examined} cases on ${model} via ${gateway ? 'the gateway' : 'Ollama direct'}`);
console.log(JSON.stringify(e.metrics));
for (const f of e.failures) console.log(`FAIL: ${f}`);

// The alert skill, on fixtures for its reads. It gates LAB_SKILL_ALERT, as the plan set gates LAB_MACHINE.
const alertResults = await runAlertReplay(ALERT_CASES, caller, model);
const a = evaluateAlerts(alertResults, ALERT_THRESHOLDS);
for (const r of alertResults) console.log(`${r.act === r.case.act ? 'ok  ' : 'MISS'} ${String(r.ms).padStart(5)} ms  alert case ${alertResults.indexOf(r) + 1} (${r.case.why})  -> by ${r.by}, act ${String(r.act)}${r.notes.length ? `, ${r.notes.join('; ')}` : ''}`);
console.log(`examined ${a.examined} alert cases on ${model}`);
console.log(JSON.stringify(a.metrics));
for (const f of a.failures) console.log(`FAIL: ${f}`);
process.exit(e.pass && a.pass ? 0 : 1);
