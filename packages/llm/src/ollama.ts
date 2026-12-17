import { monotonicMs } from '@wingman/shared';
import { defaultSleep, type FetchFn, joinUrl, postJson, type SleepFn, tokenCount, unexpectedShape } from './http.js';
import { type ChatModel, type ChatRequest, type ChatResult, parseJsonOrNull } from './types.js';

export interface OllamaOptions {
  model: string;
  baseUrl: string;
  /** The model reasons before it answers. We ask for short structured output, so that step is skipped. */
  thinks?: boolean | undefined;
  fetch?: FetchFn | undefined;
  sleep?: SleepFn | undefined;
}

interface OllamaResponse {
  message?: { content?: unknown };
  prompt_eval_count?: unknown;
  eval_count?: unknown;
}

export class OllamaModel implements ChatModel {
  readonly provider = 'ollama';
  readonly model: string;
  readonly #thinks: boolean;
  readonly #url: string;
  readonly #fetch: FetchFn;
  readonly #sleep: SleepFn;

  constructor(o: OllamaOptions) {
    this.model = o.model;
    this.#thinks = o.thinks ?? false;
    this.#url = joinUrl(o.baseUrl, '/api/chat');
    this.#fetch = o.fetch ?? globalThis.fetch;
    this.#sleep = o.sleep ?? defaultSleep;
  }

  async complete(req: ChatRequest): Promise<ChatResult> {
    const started = monotonicMs();
    const body = {
      model: this.model,
      messages: [
        { role: 'system', content: req.system },
        ...req.messages,
        // `think: false` alone is ignored by thinking-only builds; an already closed block is not.
        ...(this.#thinks ? [{ role: 'assistant', content: '<think>\n\n</think>\n\n' }] : []),
      ],
      ...(this.#thinks ? { think: false } : {}),
      stream: false,
      format: req.jsonSchema.schema,
      options: {
        temperature: req.temperature,
        num_predict: req.maxOutputTokens,
        num_ctx: Number(process.env.WINGMAN_OLLAMA_NUM_CTX ?? 8192),
        seed: 7,
      },
    };
    const res = (await postJson({
      fetch: this.#fetch,
      sleep: this.#sleep,
      url: this.#url,
      body,
      timeoutMs: req.timeoutMs,
      signal: req.signal,
    })) as OllamaResponse | null;
    const text = res?.message?.content;
    if (typeof text !== 'string') throw unexpectedShape();
    return {
      text,
      json: parseJsonOrNull(text),
      usage: { inputTokens: tokenCount(res?.prompt_eval_count), outputTokens: tokenCount(res?.eval_count) },
      latencyMs: monotonicMs() - started,
      provider: this.provider,
      model: this.model,
    };
  }
}
