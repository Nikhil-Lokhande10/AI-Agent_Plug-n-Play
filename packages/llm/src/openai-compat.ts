import { monotonicMs } from '@wingman/shared';
import { defaultSleep, type FetchFn, joinUrl, postJson, type SleepFn, tokenCount, unexpectedShape } from './http.js';
import { type ChatModel, type ChatRequest, type ChatResult, parseJsonOrNull } from './types.js';

export type StructuredMode = 'json_schema' | 'json_object';

export interface OpenAiCompatOptions {
  model: string;
  baseUrl: string;
  apiKey?: string | undefined;
  /** WINGMAN_LLM_STRUCTURED; default json_schema. */
  structured?: StructuredMode | undefined;
  fetch?: FetchFn | undefined;
  sleep?: SleepFn | undefined;
}

interface OpenAiResponse {
  choices?: { message?: { content?: unknown } }[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
}

export class OpenAiCompatModel implements ChatModel {
  readonly provider = 'openai_compat';
  readonly model: string;
  readonly #url: string;
  readonly #apiKey: string;
  readonly #structured: StructuredMode;
  readonly #fetch: FetchFn;
  readonly #sleep: SleepFn;

  constructor(o: OpenAiCompatOptions) {
    this.model = o.model;
    this.#url = joinUrl(o.baseUrl, '/v1/chat/completions');
    this.#apiKey = o.apiKey ?? '';
    this.#structured = o.structured ?? 'json_schema';
    this.#fetch = o.fetch ?? globalThis.fetch;
    this.#sleep = o.sleep ?? defaultSleep;
  }

  async complete(req: ChatRequest): Promise<ChatResult> {
    const started = monotonicMs();
    const { name, schema } = req.jsonSchema;
    const jsonObject = this.#structured === 'json_object';
    const system = jsonObject
      ? `${req.system}\n\nReturn only a JSON object that matches this JSON schema:\n${JSON.stringify(schema)}`
      : req.system;
    const body = {
      model: this.model,
      messages: [
        { role: 'system', content: system },
        ...req.messages.map((m) =>
          m.images?.length
            ? {
                role: m.role,
                content: [
                  { type: 'text', text: m.content },
                  ...m.images.map((b64) => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } })),
                ],
              }
            : { role: m.role, content: m.content },
        ),
      ],
      temperature: req.temperature,
      max_tokens: req.maxOutputTokens,
      response_format: jsonObject
        ? { type: 'json_object' }
        : { type: 'json_schema', json_schema: { name, schema, strict: true } },
    };
    const headers: Record<string, string> = this.#apiKey === '' ? {} : { authorization: `Bearer ${this.#apiKey}` };
    const res = (await postJson({
      fetch: this.#fetch,
      sleep: this.#sleep,
      url: this.#url,
      headers,
      body,
      timeoutMs: req.timeoutMs,
      signal: req.signal,
    })) as OpenAiResponse | null;
    const text = res?.choices?.[0]?.message?.content;
    if (typeof text !== 'string') throw unexpectedShape();
    return {
      text,
      json: parseJsonOrNull(text),
      usage: {
        inputTokens: tokenCount(res?.usage?.prompt_tokens),
        outputTokens: tokenCount(res?.usage?.completion_tokens),
      },
      latencyMs: monotonicMs() - started,
      provider: this.provider,
      model: this.model,
    };
  }
}
