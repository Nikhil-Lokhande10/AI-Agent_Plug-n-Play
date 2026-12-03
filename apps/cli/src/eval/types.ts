import type { ScriptedModel } from '@wingman/llm';
import type { DestinationStream } from '@wingman/shared';
import type { Verdict } from './grade.js';

export interface EvalOptions {
  sets: string[];
  refuse: string | null;
  followups: string | null;
  fewshot: string | null;
  provider: 'scripted' | 'ollama' | 'openai_compat' | 'anthropic';
  model?: string;
  baseUrl?: string;
  only: string[] | null;
  /** Only golden and follow-up items of this split (refuse items have no split and always run). */
  split?: 'dev' | 'holdout' | null;
  repeat: number;
  concurrency: number;
  env: Record<string, string | undefined>;
  logDestination?: DestinationStream;
}

type Outcome = 'answered' | 'clarified' | 'refused' | 'failed';
export interface TurnRun {
  outcome: Outcome;
  problemCode: string | null;
  rows: unknown[][] | null;
  columns?: string[] | null;
  options: string[];
  sql: string | null;
  plannerOutput: unknown;
  totalMs: number;
  planMs: number;
  llmCalls: number;
  promptTokens: number;
  retrievalRetry: boolean;
  retrieved: { metrics: string[]; dimensions: string[]; truncated: boolean } | null;
}
export interface ItemResult {
  set: 'demo-ops' | 'refuse' | 'followups';
  id: string;
  repeat: number;
  tenant: string;
  split: string;
  category: string;
  question: string;
  status: Verdict | 'not_answered' | 'chain_broken' | 'passed' | 'failed';
  run: TurnRun;
  expectedRequest: unknown;
  requestMatch: boolean | null;
  expectedRows: unknown[][] | null;
  leaks: string[];
}
export interface EvalRun {
  results: ItemResult[];
  meta: {
    provider: string;
    model: string;
    baseUrlHost: string;
    fingerprint: string;
    sourceId?: string;
    confidential?: boolean;
    semanticLayerVersion: string;
    repeat: number;
    clock: string;
    notYetSpecified: number;
  };
  calls: ScriptedModel['calls'];
}
