import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkEgress, egressFetch } from '../src/connections/egress.js';
import { ask, H, type Harness, key, newConversation, out, startHarness } from './harness.js';

// T6.08 backend security suites (SEC-09/10): SSRF via the egress path, and secret leakage through logs,
// errors and health. (Executor escape: apps/executor/test/container.int.test.ts. Tokens: token-vault and
// connections suites. Injection through tool output: confirmations suite.)
const SECRETS = {
  WINGMAN_LLM_API_KEY: 'sk-SENTINELKEY-0451',
  POSTGRES_PASSWORD: 'pw-SENTINELPW-9932',
};

describe('SSRF: the egress allowlist (SEC-09)', () => {
  const allow = new Set(['graph.acme.example', 'api.acme.example:8443']);
  it.each([
    'https://graph.acme.example.evil.example/x',
    'https://evil.example/?graph.acme.example',
    'https://evil.example#graph.acme.example',
    'https://graph.acme.example@evil.example/x',
    'https://user:pw@graph.acme.example/x',
    'http://graph.acme.example/x',
    'ftp://graph.acme.example/x',
    'file:///etc/passwd',
    'https://169.254.169.254/latest/meta-data/',
    'https://127.0.0.1/admin',
    'https://[::1]/admin',
    'https://0x7f000001/',
    'https://2130706433/',
    'https://localhost/',
    'https://api.acme.example/x', // allowed only on its declared port
    'javascript:alert(1)',
    '//graph.acme.example/x',
  ])('refuses %s', (url) => {
    expect(() => checkEgress(url, allow, false)).toThrow(/not allowed|invalid/);
  });

  it('allows exactly the declared hosts (case-insensitive, default port)', () => {
    expect(checkEgress('https://GRAPH.acme.example:443/v1.0/me', allow, false).host).toBe('graph.acme.example');
    expect(checkEgress('https://api.acme.example:8443/x', allow, false).host).toBe('api.acme.example:8443');
  });

  let server: Server;
  let port = 0;
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/redirect') res.writeHead(302, { location: 'http://169.254.169.254/latest' }).end();
      else res.end('ok');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('never follows a redirect off the allowlist', async () => {
    const r = await egressFetch(`http://127.0.0.1:${port}/redirect`, new Set([`127.0.0.1:${port}`]), true, {
      method: 'GET',
    });
    expect(r.status).toBe(302); // returned to the caller, not followed
  });
});

describe('secret leakage (SEC-10)', () => {
  let h: Harness & { stop(): Promise<void> };
  const Q = 'How many flights did we complete last month?';
  beforeAll(async () => {
    h = await startHarness(
      new Map([
        [
          key(Q),
          out({
            kind: 'query',
            query: { metrics: ['flight_count'], timeRange: { type: 'relative', token: 'last_month' } },
          }),
        ],
      ]),
      { env: SECRETS },
    );
  });
  afterAll(async () => h?.stop());

  it('no secret, connection string or stack appears in logs, answers, errors or health', async () => {
    const answers = JSON.stringify(await ask(h, await newConversation(h), Q));
    const errors = [
      await h.core.app.inject({
        method: 'POST',
        url: '/runtime/v1/conversations/not-a-uuid/messages',
        headers: { ...H(), accept: 'text/event-stream' },
        payload: { text: 'x' },
      }),
      await h.core.app.inject({
        method: 'POST',
        url: '/runtime/v1/conversations',
        headers: { ...H(), 'content-type': 'application/json' },
        payload: '{bad json',
      }),
      await h.core.app.inject({ method: 'GET', url: '/nope' }),
      await h.core.app.inject({
        method: 'GET',
        url: '/runtime/v1/me',
        headers: { 'x-dev-tenant': 'nobody', 'x-dev-user': 'x' },
      }),
    ].map((r) => r.body);
    const health = (await h.core.app.inject({ method: 'GET', url: '/health' })).body;
    const everything = [h.logs(), answers, ...errors, health].join('\n');
    for (const s of Object.values(SECRETS)) expect(everything).not.toContain(s);
    expect(everything).not.toMatch(/postgres(ql)?:\/\/[^\s"]*:[^\s"@]*@/); // no URL with credentials
    expect(errors.join('\n')).not.toMatch(/\bat [\w.<>]+ \(|node_modules/); // no stack traces
    for (const e of errors) expect(JSON.parse(e)).toMatchObject({ type: expect.any(String), code: expect.any(String) });
  });

  it('every response carries nosniff; problem responses are problem+json', async () => {
    const r = await h.core.app.inject({ method: 'GET', url: '/nope' });
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-type']).toMatch(/^application\/problem\+json/);
  });
});
