import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ChatModel } from '@wingman/llm';
import type { PlannerContribution } from '@wingman/pack-kit';
import { ajvMessages, createAjv, type Logger, monotonicMs, WingmanError } from '@wingman/shared';
import canonicalize from 'canonicalize';

const PROMPT = readFileSync(
  fileURLToPath(new URL('../../src/loop/prompts/planner.system.md', import.meta.url)),
  'utf8',
);
export const CANNOT_MAP = "I couldn't map that question to an approved metric.";
const MAX_CALLS = 3;

export type PlanOutcome =
  | { kind: 'query'; request: unknown; notes: string[] }
  | { kind: 'clarify'; clarification: { question: string; options: string[] }; answers?: Record<string, unknown> }
  | { kind: 'cannot_answer'; reason: string }
  | { kind: 'help' }
  | { kind: 'general' }
  | { kind: 'refused'; reason: string };

export interface PlanResult {
  outcome: PlanOutcome;
  output: unknown;
  calls: number;
  repairs: number;
  retrievalRetry: boolean;
  inputTokens: number;
  outputTokens: number;
  planMs: number;
}

export const systemPrompt = (contextText: string) => PROMPT.replace('{{CONTEXT}}', contextText);

/** Canonical JSON (RFC 8785) of the previous request: stable however the database stored it. */
export const previousJson = (previous: unknown): string => canonicalize(previous) as string;

/** Turn a schema-valid planner output into an outcome, or the problems to send back for repair. */
export async function decide(
  contribution: PlannerContribution,
  output: unknown,
): Promise<PlanOutcome | { repair: string[] }> {
  const out = output as {
    kind: PlanOutcome['kind'];
    clarification: { question: string; options: string[] } | null;
    reason: string | null;
  };
  const v = await contribution.validate(output);
  if ('repair' in v) return v;
  if ('refuse' in v) return { kind: 'refused', reason: v.refuse.reason };
  if ('clarify' in v)
    return { kind: 'clarify', clarification: v.clarify, ...(v.answers ? { answers: v.answers } : {}) };
  if (out.kind === 'query') return { kind: 'query', request: v.request, notes: v.notes };
  if (out.kind === 'clarify' && out.clarification) return { kind: 'clarify', clarification: out.clarification };
  if (out.kind === 'cannot_answer' && out.reason) return { kind: 'cannot_answer', reason: out.reason };
  return out.kind === 'general' ? { kind: 'general' } : { kind: 'help' };
}

/** A clarification answered from precomputed answers: deterministic, no model call. */
export async function planFromAnswer(contribution: PlannerContribution, output: unknown): Promise<PlanResult> {
  const d = await decide(contribution, output);
  const outcome: PlanOutcome = 'repair' in d ? { kind: 'refused', reason: CANNOT_MAP } : d;
  return { outcome, output, calls: 0, repairs: 0, retrievalRetry: false, inputTokens: 0, outputTokens: 0, planMs: 0 };
}

export function userTurn(question: string, previous: unknown | null): string {
  return previous === null
    ? `QUESTION: ${question}`
    : `PREVIOUS REQUEST: ${previousJson(previous)}\nQUESTION: ${question}`;
}

/**
 * 11 §7.2: the per-question catalog comes after the system text and the few-shots, so that prefix stays
 * identical across a tenant's questions and the model server can reuse its cached prompt.
 */
export const questionTurn = (catalog: string, question: string, previous: unknown | null): string =>
  `CATALOG\n${catalog}\n\n${userTurn(question, previous)}`;

const ajv = createAjv();

/** 01 §12.3: one planning call, then at most two repairs (≤ 3 model calls). */
export async function plan(opts: {
  model: ChatModel;
  contribution: PlannerContribution;
  question: string;
  previous: unknown | null;
  signal: AbortSignal;
  deadline: number; // monotonic ms
  logger: Logger;
}): Promise<PlanResult> {
  const { model, contribution, logger } = opts;
  const check = ajv.compile(contribution.outputSchema);
  const messages: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const f of contribution.fewShots)
    messages.push({ role: 'user', content: f.user }, { role: 'assistant', content: f.assistant });
  // Sensitive values in the previous request never reach the model (01 §25).
  const safe =
    opts.previous !== null && contribution.promptSafe
      ? contribution.promptSafe(opts.previous)
      : { request: opts.previous, restore: (o: unknown) => o };
  const qi =
    messages.push({ role: 'user', content: questionTurn(contribution.catalogText, opts.question, safe.request) }) - 1;
  const started = monotonicMs();
  const r: PlanResult = {
    outcome: { kind: 'refused', reason: CANNOT_MAP },
    output: null,
    calls: 0,
    repairs: 0,
    retrievalRetry: false,
    inputTokens: 0,
    outputTokens: 0,
    planMs: 0,
  };
  let retriedFull = false;

  while (r.calls < MAX_CALLS) {
    const timeoutMs = Math.floor(opts.deadline - monotonicMs());
    if (timeoutMs <= 0) throw new WingmanError('PLANNER_TIMEOUT', 'the run took too long');
    r.calls++;
    const res = await model.complete({
      system: systemPrompt(contribution.contextText),
      messages: [...messages],
      jsonSchema: { name: 'planner_output', schema: contribution.outputSchema },
      temperature: 0,
      maxOutputTokens: 800,
      timeoutMs: Math.min(timeoutMs, 60_000),
      signal: opts.signal,
    });
    r.inputTokens += res.usage.inputTokens;
    r.outputTokens += res.usage.outputTokens;
    r.output = res.json;
    logger.info(
      { provider: res.provider, model: res.model, latencyMs: res.latencyMs, attempt: r.calls },
      'planner.call',
    );

    let problems: string[];
    if (res.json === null) problems = ['The output was not valid JSON.'];
    else if (!check(res.json)) problems = ajvMessages(check.errors).slice(0, 10);
    else {
      r.output = safe.restore(res.json);
      const d = await decide(contribution, r.output);
      if ('repair' in d) problems = d.repair;
      else if (
        d.kind === 'cannot_answer' &&
        contribution.retrieval?.truncated &&
        contribution.fullCatalogText &&
        !retriedFull &&
        r.calls < MAX_CALLS
      ) {
        retriedFull = true;
        r.retrievalRetry = true;
        const full = await contribution.fullCatalogText();
        messages[qi] = { role: 'user', content: questionTurn(full, opts.question, safe.request) };
        logger.info({ attempt: r.calls }, 'planner.retrieval_retry');
        continue;
      } else return done(d);
    }
    logger.info({ attempt: r.calls, problemCount: problems.length }, 'planner.repair');
    if (r.calls < MAX_CALLS) {
      r.repairs++;
      messages.push(
        { role: 'assistant', content: res.text },
        {
          role: 'user',
          content: `Your output had these problems:\n${problems.map((p) => `- ${p}`).join('\n')}\nReturn a corrected JSON object.`,
        },
      );
    }
  }
  return done({ kind: 'refused', reason: CANNOT_MAP });

  function done(outcome: PlanOutcome): PlanResult {
    r.outcome = outcome;
    r.planMs = Math.round(monotonicMs() - started);
    return r;
  }
}
