/**
 * bun run replay: score the plan state against the replay set on the live model.
 *   LAB_OLLAMA_URL (default http://192.168.50.246:11434), LAB_MODEL (default qwen3:8b), and LLM_GATEWAY_URL plus
 *   LLM_GATEWAY_TOKEN to go through the gateway. Exits 1 below any threshold, and prints how many cases it read.
 */
import { gatewayFromEnv } from '../../../clients/llmGateway.js';
import { ollamaCaller } from '../../ollama.js';
import { CASES, THRESHOLDS } from './cases.js';
import { evaluate, runReplay } from './score.js';
import { READ_INTENTS } from '../intents.js';

const url = process.env.LAB_OLLAMA_URL ?? 'http://192.168.50.246:11434';
const model = process.env.LAB_MODEL ?? 'qwen3:8b';
const gateway = gatewayFromEnv(process.env.LLM_GATEWAY_URL, process.env.LLM_GATEWAY_TOKEN);
const tools = [...new Set(Object.values(READ_INTENTS).flatMap((i) => i.tools))];
const results = await runReplay(CASES, tools, ollamaCaller(url, 8192, fetch, gateway), model);
const e = evaluate(results, THRESHOLDS);
for (const r of results) console.log(`${r.plan?.intent === r.case.intent ? 'ok  ' : 'MISS'} ${String(r.ms).padStart(5)} ms  ${r.case.question}  -> ${r.plan ? `${r.plan.intent} ${r.plan.title ?? ''}` : `unparsed (${r.why ?? 'no reason'})`}`);
console.log(`examined ${e.examined} cases on ${model} via ${gateway ? 'the gateway' : 'Ollama direct'}`);
console.log(JSON.stringify(e.metrics));
for (const f of e.failures) console.log(`FAIL: ${f}`);
process.exit(e.pass ? 0 : 1);
