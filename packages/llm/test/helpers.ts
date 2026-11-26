import type { ChatRequest, FetchFn } from '../src/index.js';

export interface Recorded {
  url: string;
  init: RequestInit;
  body: unknown;
}

/** A fetch mock that answers each call with the next responder and records every call. */
export function mockFetch(...responders: ((init: RequestInit) => Response | Promise<Response>)[]) {
  const calls: Recorded[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const i = init ?? {};
    calls.push({ url: String(input), init: i, body: JSON.parse(String(i.body)) });
    const next = responders[calls.length - 1];
    if (next === undefined) throw new Error('unexpected fetch call');
    return next(i);
  }) as FetchFn;
  return { fetch, calls };
}

export const json =
  (body: unknown, status = 200): (() => Response) =>
  () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const schema = { type: 'object', properties: { kind: { type: 'string' } }, required: ['kind'] };

export const request = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  system: 'SYS',
  messages: [{ role: 'user', content: 'QUESTION: flights last month' }],
  jsonSchema: { name: 'planner_output', schema },
  temperature: 0,
  maxOutputTokens: 800,
  timeoutMs: 60_000,
  ...over,
});

export const noSleep = () => {
  const sleeps: number[] = [];
  return { sleeps, sleep: async (ms: number) => void sleeps.push(ms) };
};
