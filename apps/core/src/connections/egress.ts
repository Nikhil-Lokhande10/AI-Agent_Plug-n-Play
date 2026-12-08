import { WingmanError } from '@wingman/shared';

// T4.04 egress allowlist: the only way the core calls an outside host. HTTPS only (plain HTTP to a loopback
// host in dev mode, for local test servers), host on the allowlist, no redirects followed, a timeout.
const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);

export function checkEgress(url: string, allowed: Set<string>, devMode: boolean): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new WingmanError('FORBIDDEN', 'outbound address is invalid');
  }
  const okScheme = u.protocol === 'https:' || (devMode && u.protocol === 'http:' && LOOPBACK.has(u.hostname));
  if (!okScheme || u.username || u.password || !allowed.has(u.host))
    throw new WingmanError('FORBIDDEN', `outbound call to ${u.host} is not allowed`);
  return u;
}

export async function egressFetch(
  url: string,
  allowed: Set<string>,
  devMode: boolean,
  init: {
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    body?: URLSearchParams | string;
    headers?: Record<string, string>;
  },
): Promise<Response> {
  const u = checkEgress(url, allowed, devMode);
  return fetch(u, { ...init, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
}
