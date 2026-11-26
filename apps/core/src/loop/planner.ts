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
  | { kind: 'clarify'; clarification: { question: string; options: string[] } }
  | { kind: 'cannot_answer'; reason: string }
  | { kind: 'help' }
  | { kind: 'refused'; reason: string };

export interface PlanResult {
  outcome: PlanOutcome;
  output: unknown;
  calls: number;
  repairs: number;
  inputTokens: number;
  outputTokens: number;
  planMs: number;
}

export const systemPrompt = (catalogText: string) => PROMPT.replace('{{CATALOG}}', catalogText);

/** Canonical JSON (RFC 8785) of the previous request: stable however the database stored it. */
export const previousJson = (previous: unknown): string => canonicalize(previous) as string;

export function userTurn(question: string, previous: unknown | null): string {
  return previous === null
    ? `QUESTION: ${question}`
    : `PREVIOUS REQUEST: ${previousJson(previous)}\nQUESTION: ${question}`;
}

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
  messages.push({ role: 'user', content: userTurn(opts.question, opts.previous) });
  const started = monotonicMs();
  const r: PlanResult = {
    outcome: { kind: 'refused', reason: CANNOT_MAP },
    output: null,
    calls: 0,
    repairs: 0,
    inputTokens: 0,
    outputTokens: 0,
    planMs: 0,
  };

  while (r.calls < MAX_CALLS) {
    const timeoutMs = Math.floor(opts.deadline - monotonicMs());
    if (timeoutMs <= 0) throw new WingmanError('PLANNER_TIMEOUT', 'the run took too long');
    r.calls++;
    const res = await model.complete({
      system: systemPrompt(contribution.catalogText),
      messages,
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
      const out = res.json as {
        kind: PlanOutcome['kind'];
        clarification: { question: string; options: string[] } | null;
        reason: string | null;
      };
      const v = await contribution.validate(res.json);
      if ('repair' in v) problems = v.repair;
      else if ('refuse' in v) return done({ kind: 'refused', reason: v.refuse.reason });
      else if ('clarify' in v) return done({ kind: 'clarify', clarification: v.clarify });
      else if (out.kind === 'query') return done({ kind: 'query', request: v.request, notes: v.notes });
      else if (out.kind === 'clarify' && out.clarification)
        return done({ kind: 'clarify', clarification: out.clarification });
      else if (out.kind === 'cannot_answer' && out.reason) return done({ kind: 'cannot_answer', reason: out.reason });
      else return done({ kind: 'help' });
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
