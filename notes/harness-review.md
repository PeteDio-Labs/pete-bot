# Harness review for the Qwen stack

This page applies Anthropic's "Agent Harness Design" article to pete-bot (Reflex), lab-agent
(Pulse), `llm-gateway` and the Qwen tool loop on CT 246. Each row is a rule to retest, not a
change that already shipped.

## Retest the stale assumptions

The loop in `src/lab/agent.ts` carries limits chosen for earlier behavior. Retest each one when
the Qwen model or the tool list changes. Run `src/lab/routingEval.test.ts` before and after.

| Assumption in the harness | Where | Retest by |
|---|---|---|
| `MAX_TURNS = 8` | `agent.ts` | Lower it to 5 and compare the `incomplete` rate |
| `MAX_TOKENS = 1024` | `agent.ts` | Count answers cut at `max_tokens` |
| Tool kits split by name | `toolkits.ts` | Compare routing metrics with all kits against one kit |
| Rules in `SYSTEM_PROMPT` | `agent.ts` | Remove one rule at a time and rerun the eval |

Remove a limit when the eval shows no loss without it. Keep the deadline, the error
pass-through and the `incomplete` mark: they enforce safety, not model weakness.

## Filter tool output before it reaches the model

Every tool result enters the context. A queue list of 200 rows costs tokens on an 8B model to
answer one question. The article's largest gain came from letting the model filter results before
they entered context. Do this in steps:

1. Add `limit` and `fields` arguments to `list_queue`, `list_queue_errors` and `list_partial_files`.
2. Cut a result to a stated cap in `callTool`, with a line that says how many rows it dropped.
3. Add a read-only filter tool, only after step 2 shows the cap is not enough.

## Keep the prefix cacheable

- Keep the system prompt and tool list first and unchanged. `agent.ts` already marks them with
  `cache_control`.
- Add state as new messages. Do not edit the prompt per request.
- Keep one model for a whole conversation. Use a second model as its own call, not a switch.
- Read `usage.cacheRead` in the ledger row. A value of zero for a hosted model means the prefix
  is under the model's minimum or something in it changes per call.

## Gateway follow-up

`llm-gateway` sends no `cache_control` on hosted calls and prices cache reads at the full input
rate. Ollama has no such cache. Before hosted use grows, add cache read and write tokens to
`CallRecord`, and price them at the cached rate in `costUsd`. This touches the cost cap, so it
needs its own PR and a test on the price table.
