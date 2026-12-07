import { sha256, WingmanError } from '@wingman/shared';
import type { ChatModel, ChatRequest, ChatResult } from './types.js';

export type Script = Map<string, unknown> | ((req: ChatRequest) => unknown);

export interface PlannerTurn {
  question: string;
  previous: string | null;
}

const QUESTION = 'QUESTION: ';
const PREVIOUS = 'PREVIOUS REQUEST: ';
const REPAIR = 'Your output had these problems:';
const CATALOG = 'CATALOG\n';

export class ScriptMissingError extends WingmanError {
  constructor() {
    super('PLANNER_FAILED', 'SCRIPT_MISSING');
    this.name = 'ScriptMissingError';
  }
}

/** Script key: identical follow-up texts with different previous requests do not collide. */
export function scriptKey(questionText: string, previousRequestJson: string | null): string {
  return sha256(`${questionText}\n${previousRequestJson ?? ''}`);
}

/**
 * Parse `QUESTION: <text>` or `PREVIOUS REQUEST: <json>\nQUESTION: <text>`, optionally after a leading
 * `CATALOG\n…\n\n` block (11 §7.2); null for any other form.
 */
export function parsePlannerTurn(content: string): PlannerTurn | null {
  if (content.startsWith(CATALOG)) {
    const ends = [`\n\n${PREVIOUS}`, `\n\n${QUESTION}`].map((m) => content.indexOf(m)).filter((i) => i >= 0);
    return ends.length === 0 ? null : parsePlannerTurn(content.slice(Math.min(...ends) + 2));
  }
  if (content.startsWith(QUESTION)) return { question: content.slice(QUESTION.length), previous: null };
  if (!content.startsWith(PREVIOUS)) return null;
  const nl = content.indexOf('\n');
  if (nl < 0 || !content.startsWith(QUESTION, nl + 1)) return null;
  return { question: content.slice(nl + 1 + QUESTION.length), previous: content.slice(PREVIOUS.length, nl) };
}

/** The planner turn of the last user message; for a repair turn, of the most recent earlier question. */
export function findPlannerTurn(messages: ChatRequest['messages']): PlannerTurn | null {
  const users = messages.filter((m) => m.role === 'user');
  const last = users.at(-1);
  if (last === undefined) return null;
  if (!last.content.startsWith(REPAIR)) return parsePlannerTurn(last.content);
  for (let i = users.length - 2; i >= 0; i--) {
    const turn = parsePlannerTurn(users[i]!.content);
    if (turn) return turn;
  }
  return null;
}

/** Deterministic model for tests and evals. Records every request in `calls`. */
export class ScriptedModel implements ChatModel {
  readonly provider = 'scripted';
  readonly model = 'scripted';
  readonly calls: ChatRequest[] = [];
  readonly #script: Script;

  constructor(script: Script) {
    this.#script = script;
  }

  async complete(req: ChatRequest): Promise<ChatResult> {
    this.calls.push(req);
    const output = typeof this.#script === 'function' ? await this.#script(req) : this.#lookup(this.#script, req);
    if (output === undefined) throw new ScriptMissingError();
    return {
      text: JSON.stringify(output),
      json: output,
      usage: { inputTokens: 0, outputTokens: 0 },
      latencyMs: 0,
      provider: this.provider,
      model: this.model,
    };
  }

  #lookup(map: Map<string, unknown>, req: ChatRequest): unknown {
    const turn = findPlannerTurn(req.messages);
    return turn ? map.get(scriptKey(turn.question, turn.previous)) : undefined;
  }
}
