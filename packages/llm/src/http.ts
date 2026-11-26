import { WingmanError } from '@wingman/shared';

export type FetchFn = typeof fetch;
export type SleepFn = (ms: number) => Promise<void>;

export const defaultSleep: SleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const RETRY_BACKOFF_MS = 500;

export interface PostJsonOptions {
  fetch: FetchFn;
  sleep: SleepFn;
  url: string;
  headers?: Record<string, string>;
  body: unknown;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

/** `base` with any trailing slashes removed, followed by `path`. */
export function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + path;
}

/**
 * POST a JSON body and return the parsed JSON response.
 * One retry, only on a network error or HTTP 5xx, after 500 ms. No retry on 4xx or timeout.
 * Error details carry the HTTP status at most: never the response body, URL or headers.
 */
export async function postJson(o: PostJsonOptions): Promise<unknown> {
  const timeout = AbortSignal.timeout(o.timeoutMs);
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
  const init: RequestInit = {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...o.headers },
    body: JSON.stringify(o.body),
    signal,
  };
  const aborted = () =>
    timeout.aborted
      ? new WingmanError('PLANNER_TIMEOUT', `Model request timed out after ${o.timeoutMs} ms`)
      : new WingmanError('PLANNER_FAILED', 'Model request was aborted');

  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await o.fetch(o.url, init);
    } catch {
      if (signal.aborted) throw aborted();
      if (attempt === 0) {
        await o.sleep(RETRY_BACKOFF_MS);
        continue;
      }
      throw new WingmanError('PLANNER_FAILED', 'Model request failed: network error');
    }
    if (res.status >= 500 && attempt === 0) {
      await res.body?.cancel();
      await o.sleep(RETRY_BACKOFF_MS);
      continue;
    }
    if (!res.ok) throw new WingmanError('PLANNER_FAILED', `Model request failed: HTTP ${res.status}`);
    try {
      return await res.json();
    } catch {
      if (signal.aborted) throw aborted();
      throw new WingmanError('PLANNER_FAILED', 'Model response was not valid JSON');
    }
  }
}

export function unexpectedShape(): WingmanError {
  return new WingmanError('PLANNER_FAILED', 'Model response had an unexpected shape');
}

/** A finite, non-negative token count, or 0. */
export function tokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}
