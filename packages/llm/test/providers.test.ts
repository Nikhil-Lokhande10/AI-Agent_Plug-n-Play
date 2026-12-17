import { WingmanError } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import { createChatModel, OllamaModel, OpenAiCompatModel, ScriptedModel } from '../src/index.js';
import { json, mockFetch, request, schema } from './helpers.js';

const ollamaReply = json({ message: { content: '{"kind":"help"}' }, prompt_eval_count: 120, eval_count: 9 });
const openAiReply = json({
  choices: [{ message: { content: '{"kind":"help"}' } }],
  usage: { prompt_tokens: 50, completion_tokens: 7 },
});

describe('ollama', () => {
  it('skips the thinking step of a model that has one, and only then', async () => {
    const { fetch, calls } = mockFetch(ollamaReply);
    await new OllamaModel({ model: 'm', baseUrl: 'http://x', thinks: true, fetch }).complete(request());
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body.think).toBe(false);
    expect(body.messages.at(-1)).toEqual({ role: 'assistant', content: '<think>\n\n</think>\n\n' });
  });

  it('sends the documented body and reads content and usage', async () => {
    const { fetch, calls } = mockFetch(ollamaReply);
    const model = new OllamaModel({ model: 'qwen2.5:7b', baseUrl: 'http://localhost:11434/', fetch });
    const res = await model.complete(request());
    expect(calls[0]?.url).toBe('http://localhost:11434/api/chat');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.body).toEqual({
      model: 'qwen2.5:7b',
      messages: [
        { role: 'system', content: 'SYS' },
        { role: 'user', content: 'QUESTION: flights last month' },
      ],
      stream: false,
      format: schema,
      options: { temperature: 0, num_predict: 800, num_ctx: 8192, seed: 7 },
    });
    expect(res).toMatchObject({
      text: '{"kind":"help"}',
      json: { kind: 'help' },
      usage: { inputTokens: 120, outputTokens: 9 },
      provider: 'ollama',
      model: 'qwen2.5:7b',
    });
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('returns json null for unparsable content', async () => {
    const { fetch } = mockFetch(json({ message: { content: 'not json {' } }));
    const res = await new OllamaModel({ model: 'm', baseUrl: 'http://x', fetch }).complete(request());
    expect(res.text).toBe('not json {');
    expect(res.json).toBeNull();
    expect(res.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  it('fails on an unexpected response shape', async () => {
    const { fetch } = mockFetch(json({ nope: true }));
    const err = await new OllamaModel({ model: 'm', baseUrl: 'http://x', fetch }).complete(request()).catch((e) => e);
    expect(err).toBeInstanceOf(WingmanError);
    expect(err.code).toBe('PLANNER_FAILED');
  });
});

describe('openai_compat', () => {
  it('sends the json_schema body with a bearer token', async () => {
    const { fetch, calls } = mockFetch(openAiReply);
    const model = new OpenAiCompatModel({ model: 'gpt-x', baseUrl: 'http://vllm:8000', apiKey: 'sk-1', fetch });
    const res = await model.complete(request());
    expect(calls[0]?.url).toBe('http://vllm:8000/v1/chat/completions');
    expect(calls[0]?.body).toEqual({
      model: 'gpt-x',
      messages: [
        { role: 'system', content: 'SYS' },
        { role: 'user', content: 'QUESTION: flights last month' },
      ],
      temperature: 0,
      max_tokens: 800,
      response_format: { type: 'json_schema', json_schema: { name: 'planner_output', schema, strict: true } },
    });
    expect(calls[0]?.init.headers).toHaveProperty('authorization', 'Bearer sk-1');
    expect(res).toMatchObject({
      text: '{"kind":"help"}',
      json: { kind: 'help' },
      usage: { inputTokens: 50, outputTokens: 7 },
      provider: 'openai_compat',
      model: 'gpt-x',
    });
  });

  it('json_object mode appends the schema to the system prompt; no key means no auth header', async () => {
    const { fetch, calls } = mockFetch(openAiReply);
    const model = new OpenAiCompatModel({ model: 'm', baseUrl: 'http://lm/', structured: 'json_object', fetch });
    await model.complete(request());
    expect(calls[0]?.url).toBe('http://lm/v1/chat/completions');
    expect(calls[0]?.body).toEqual({
      model: 'm',
      messages: [
        {
          role: 'system',
          content: `SYS\n\nReturn only a JSON object that matches this JSON schema:\n${JSON.stringify(schema)}`,
        },
        { role: 'user', content: 'QUESTION: flights last month' },
      ],
      temperature: 0,
      max_tokens: 800,
      response_format: { type: 'json_object' },
    });
    expect(calls[0]?.init.headers).not.toHaveProperty('authorization');
  });

  it('returns json null for unparsable content', async () => {
    const { fetch } = mockFetch(json({ choices: [{ message: { content: 'oops' } }] }));
    const res = await new OpenAiCompatModel({ model: 'm', baseUrl: 'http://x', fetch }).complete(request());
    expect(res.json).toBeNull();
  });
});

describe('createChatModel', () => {
  it('builds each provider', () => {
    const base = { model: 'm', baseUrl: 'http://x' };
    expect(createChatModel({ ...base, provider: 'ollama' })).toBeInstanceOf(OllamaModel);
    expect(createChatModel({ ...base, provider: 'openai_compat' })).toBeInstanceOf(OpenAiCompatModel);
    expect(createChatModel({ ...base, provider: 'scripted', script: new Map() })).toBeInstanceOf(ScriptedModel);
  });

  it('rejects anthropic and a scripted model without a script', () => {
    const base = { model: 'm', baseUrl: 'http://x' };
    expect(() => createChatModel({ ...base, provider: 'anthropic' })).toThrow(/anthropic provider is not available/);
    expect(() => createChatModel({ ...base, provider: 'scripted' })).toThrow(WingmanError);
  });

  it('uses the injected fetch', async () => {
    const { fetch, calls } = mockFetch(ollamaReply);
    await createChatModel({ provider: 'ollama', model: 'm', baseUrl: 'http://x', fetch }).complete(request());
    expect(calls).toHaveLength(1);
  });
});
