import { WingmanError } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import { OpenAiCompatModel } from '../src/index.js';
import { json, mockFetch, noSleep, request } from './helpers.js';

const API_KEY = 'sk-very-secret-key';
const BODY_SECRET = 'row-value-from-error-body';
const ok = json({ choices: [{ message: { content: '{"kind":"help"}' } }] });
const fail = (status: number) => () => new Response(`{"error":"${BODY_SECRET}"}`, { status });
const networkError = () => {
  throw new TypeError('fetch failed');
};

function model(fetch: typeof globalThis.fetch, sleep: (ms: number) => Promise<void>) {
  return new OpenAiCompatModel({ model: 'm', baseUrl: 'http://x', apiKey: API_KEY, fetch, sleep });
}

function expectSafe(err: unknown, code: string) {
  expect(err).toBeInstanceOf(WingmanError);
  const e = err as WingmanError;
  expect(e.code).toBe(code);
  const visible = `${e.message} ${JSON.stringify(e.problem)} ${String(e.stack)}`;
  expect(visible).not.toContain(API_KEY);
  expect(visible).not.toContain(BODY_SECRET);
}

describe('retry policy', () => {
  it('retries once on 5xx after 500 ms, then succeeds', async () => {
    const { fetch, calls } = mockFetch(fail(503), ok);
    const { sleep, sleeps } = noSleep();
    const res = await model(fetch, sleep).complete(request());
    expect(res.json).toEqual({ kind: 'help' });
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([500]);
  });

  it('fails after a second 5xx with only the status in the detail', async () => {
    const { fetch, calls } = mockFetch(fail(500), fail(502));
    const err = await model(fetch, noSleep().sleep)
      .complete(request())
      .catch((e) => e);
    expect(calls).toHaveLength(2);
    expectSafe(err, 'PLANNER_FAILED');
    expect(err.problem.detail).toBe('Model request failed: HTTP 502');
  });

  it('does not retry on 4xx', async () => {
    const { fetch, calls } = mockFetch(fail(401), ok);
    const { sleep, sleeps } = noSleep();
    const err = await model(fetch, sleep)
      .complete(request())
      .catch((e) => e);
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
    expectSafe(err, 'PLANNER_FAILED');
    expect(err.problem.detail).toBe('Model request failed: HTTP 401');
  });

  it('retries a network error once', async () => {
    const { fetch, calls } = mockFetch(networkError, ok);
    const { sleep, sleeps } = noSleep();
    const res = await model(fetch, sleep).complete(request());
    expect(res.text).toBe('{"kind":"help"}');
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([500]);
  });

  it('fails after two network errors', async () => {
    const { fetch, calls } = mockFetch(networkError, networkError);
    const err = await model(fetch, noSleep().sleep)
      .complete(request())
      .catch((e) => e);
    expect(calls).toHaveLength(2);
    expectSafe(err, 'PLANNER_FAILED');
  });
});

describe('timeout and abort', () => {
  const hang = (init: RequestInit) =>
    new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    });

  it('maps a timeout to PLANNER_TIMEOUT without retrying', async () => {
    const { fetch, calls } = mockFetch(hang, ok);
    const { sleep, sleeps } = noSleep();
    const err = await model(fetch, sleep)
      .complete(request({ timeoutMs: 20 }))
      .catch((e) => e);
    expectSafe(err, 'PLANNER_TIMEOUT');
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('honours the caller signal', async () => {
    const { fetch, calls } = mockFetch(hang, ok);
    const controller = new AbortController();
    const pending = model(fetch, noSleep().sleep).complete(request({ signal: controller.signal }));
    controller.abort();
    const err = await pending.catch((e) => e);
    expectSafe(err, 'PLANNER_FAILED');
    expect(calls).toHaveLength(1);
  });
});

describe('response body', () => {
  it('fails safely on a non-JSON 200 body', async () => {
    const { fetch } = mockFetch(() => new Response(`<html>${BODY_SECRET}</html>`, { status: 200 }));
    const err = await model(fetch, noSleep().sleep)
      .complete(request())
      .catch((e) => e);
    expectSafe(err, 'PLANNER_FAILED');
  });
});
