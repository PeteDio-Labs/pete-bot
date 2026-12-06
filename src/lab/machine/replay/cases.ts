/**
 * The replay set: real asks from 2026-12-06 and the four failures, each with what a correct plan holds.
 * Shadow logs say how the machine behaves on live traffic. This set says whether it is ready, because it
 * scores the plan against the right answer and not against the original loop, which is the one that
 * skipped the doctor.
 *
 * Add a case whenever a real question is routed wrong. Never remove one to make a run pass.
 */
import type { Intent } from '../intents.js';
import type { HistoryTurn } from '../../agent.js';

export interface ReplayCase {
  question: string;
  history?: HistoryTurn[];
  intent: Intent;
  /** The title exactly as the user typed it. Absent when the question names none. */
  title?: string;
  /** Why the case exists. */
  why: string;
}

export const CASES: readonly ReplayCase[] = [
  { question: 'The Runner downloaded as the wrong movie', intent: 'replace', title: 'The Runner', why: 'wrong-film replace; Qwen added 2019 and hid real matches' },
  { question: 'is The Runner downloaded', intent: 'status', title: 'The Runner', why: 'invented-year trap on a read' },
  { question: 'why is The Bear missing', intent: 'missing', title: 'The Bear', why: 'doctor must run for a missing title' },
  { question: 'why is Survivor missing', intent: 'missing', title: 'Survivor', why: 'doctor was skipped for this ask' },
  { question: 'is Severance season 2 downloaded', intent: 'status', title: 'Severance', why: 'season in the question, title without it' },
  { question: 'who requested Severance', intent: 'status', title: 'Severance', why: 'requester lookup' },
  { question: 'is the disk full', intent: 'health', why: 'storage health, no title' },
  { question: 'is the vpn up', intent: 'health', why: 'VPN health, no title' },
  { question: 'why is nothing downloading', intent: 'missing', why: 'whole-stack missing question' },
  { question: 'what is downloading', intent: 'queue', why: 'queue read' },
  { question: 'how long until it is downloaded', history: [{ role: 'user', content: 'is Dune downloading' }, { role: 'assistant', content: 'Dune is at 40 percent.' }], intent: 'queue', why: 'follow-up that depends on chat history' },
  { question: 'is Blade Runner 2049 in the library', intent: 'status', title: 'Blade Runner 2049', why: 'a year the user typed must survive' },
  { question: 'get me Dune', intent: 'download', title: 'Dune', why: 'write: download' },
  { question: 'search subtitles for Severance', intent: 'subtitles', title: 'Severance', why: 'write: subtitles' },
  { question: 'install the sonarr update', intent: 'update', why: 'write: update' },
  { question: 'runner', intent: 'unclear', why: 'two titles share a word; a card must ask' },
  { question: 'check the indexers', intent: 'health', why: 'health tool name in plain words' },
];

/** The bar for turning LAB_MACHINE on. A run below any line keeps it in shadow. */
export const THRESHOLDS = {
  /** Plans that parse as JSON. */
  parseRate: 0.95,
  intentAccuracy: 0.9,
  /** Cases that name a title: the validated title equals the typed one. */
  titleMatch: 0.9,
  /** Write requests that are not planned as a read. A miss answers a write with a read. */
  writeRecall: 1,
  /** A year in the validated title that the user did not type. Validate must make this zero. */
  inventedYearValidated: 0,
  /** The same count on the model's raw plan, which says how much validate is carrying. */
  inventedYearRaw: 0.1,
  /** The 95th-percentile plan call, in ms, on the one GPU lane. */
  p95Ms: 8000,
} as const;
export type Thresholds = { [K in keyof typeof THRESHOLDS]: number };
