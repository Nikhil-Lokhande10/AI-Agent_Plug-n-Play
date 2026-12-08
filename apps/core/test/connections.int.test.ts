import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Temporal } from '@wingman/shared';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { checkEgress } from '../src/connections/egress.js';
import { connectorHandle } from '../src/connections/handle.js';
import { accessToken } from '../src/connections/oauth.js';
import { findHome } from '../src/index.js';
import { type Harness, startHarness, writeOpenPolicy } from './harness.js';

// T4.04: OAuth 2.0 + PKCE against a local fake identity provider.
const SECRET_ACCESS = 'access-SENTINEL-1';
const SECRET_REFRESH = 'refresh-SENTINEL-2';
const idp = { challenges: new Map<string, string>(), tokens: 0, revoked: [] as string[], refreshes: 0 };
let server: Server;
let base: string;
let dir: string;
let now = Temporal.Instant.from('2026-11-15T04:30:00Z');
const clock = { now: () => now };
let h: Harness & { stop(): Promise<void> };

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      const p = new URLSearchParams(body);
      res.setHeader('content-type', 'application/json');
      if (req.url === '/token' && p.get('grant_type') === 'authorization_code') {
        const challenge = idp.challenges.get(p.get('code') ?? '');
        const s256 = createHash('sha256')
          .update(p.get('code_verifier') ?? '')
          .digest('base64url');
        if (
          !challenge ||
          challenge !== s256 ||
          !p.get('redirect_uri')?.endsWith('/runtime/v1/connections/acme/callback')
        )
          return res.writeHead(400).end('{"error":"invalid_grant"}');
        idp.tokens++;
        return res.end(
          JSON.stringify({ access_token: SECRET_ACCESS, refresh_token: SECRET_REFRESH, expires_in: 3600 }),
        );
      }
      if (req.url === '/token' && p.get('grant_type') === 'refresh_token') {
        idp.refreshes++;
        return res.end(JSON.stringify({ access_token: `access-refreshed-${idp.refreshes}`, expires_in: 3600 }));
      }
      if (req.url === '/api/me')
        return res.end(JSON.stringify({ sawToken: req.headers.authorization === `Bearer ${SECRET_ACCESS}` }));
      if (req.url === '/revoke') {
        idp.revoked.push(p.get('token') ?? '');
        return res.end('{}');
      }
      res.writeHead(404).end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const root = findHome();
  dir = mkdtempSync(join(tmpdir(), 'wingman-conn-'));
  mkdirSync(join(dir, 'sources'));
  copyFileSync(join(root, 'deploy/dev/sources/demo-ops.yaml'), join(dir, 'sources/demo-ops.yaml'));
  writeOpenPolicy(dir, ['demo-ops']);
  const t = parse(readFileSync(join(root, 'deploy/dev/tenants.yaml'), 'utf8')) as { tenants: { source: string }[] };
  writeFileSync(join(dir, 'tenants.yaml'), stringify({ tenants: t.tenants.filter((x) => x.source === 'demo-ops') }));
  writeFileSync(
    join(dir, 'connections.yaml'),
    stringify({
      connectors: [
        {
          id: 'acme',
          name: 'Acme Mail',
          authorizeUrl: 'https://login.acme.example/authorize',
          tokenUrl: `${base}/token`,
          revokeUrl: `${base}/revoke`,
          clientIdEnv: 'ACME_CLIENT_ID',
          clientSecretEnv: null,
          scopes: ['mail.read', 'offline_access'],
          authorizeParams: { access_type: 'offline', prompt: 'consent' },
        },
      ],
    }),
  );
  writeFileSync(
    join(dir, 'keyring.json'),
    JSON.stringify({ current: 'k1', keys: { k1: randomBytes(32).toString('base64') } }),
  );
  h = await startHarness(new Map(), {
    env: {
      WINGMAN_DEPLOY_DIR: dir,
      WINGMAN_KEYRING_FILE: join(dir, 'keyring.json'),
      WINGMAN_PUBLIC_URL: 'https://wingman.example',
      ACME_CLIENT_ID: 'client-1',
    },
    clock,
  });
});
afterAll(async () => {
  await h?.stop();
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

const call = (method: 'GET' | 'POST' | 'DELETE', url: string, user = 'dev1') =>
  h.core.app.inject({ method, url, headers: { 'x-dev-tenant': 'krishi', 'x-dev-user': user } });
const start = async (user = 'dev1') => {
  const u = new URL((await call('POST', '/runtime/v1/connections/acme/start', user)).json().authorizeUrl);
  return { state: u.searchParams.get('state') as string, challenge: u.searchParams.get('code_challenge') as string, u };
};
const callback = (code: string, state: string) =>
  h.core.app.inject({ method: 'GET', url: `/runtime/v1/connections/acme/callback?code=${code}&state=${state}` });

describe('OAuth connection service (T4.04)', () => {
  it('builds the authorisation URL with PKCE S256, state, exact redirect URI and the scopes', async () => {
    const { u } = await start();
    expect(u.origin + u.pathname).toBe('https://login.acme.example/authorize');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: 'client-1',
      redirect_uri: 'https://wingman.example/runtime/v1/connections/acme/callback',
      scope: 'mail.read offline_access',
      code_challenge_method: 'S256',
      access_type: 'offline',
      prompt: 'consent',
    });
  });

  it('the callback exchanges the code once; tokens are vaulted, never shown or logged', async () => {
    const { state, challenge } = await start();
    idp.challenges.set('code-1', challenge);
    const ok = await callback('code-1', state);
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-security-policy']).toBe("default-src 'none'");
    expect(ok.body).not.toMatch(/SENTINEL/);
    expect((await callback('code-1', state)).statusCode).toBe(400); // state is single use
    expect((await call('GET', '/runtime/v1/connections')).json().connections).toEqual([
      { id: 'acme', name: 'Acme Mail', scopes: ['mail.read', 'offline_access'], connected: true },
    ]);
    expect((await call('GET', '/runtime/v1/connections', 'other')).json().connections[0].connected).toBe(false);
    const c = new pg.Client(h.db.url('wingman_core_owner', 'wingman_core'));
    await c.connect();
    const dump = JSON.stringify((await c.query('SELECT * FROM wingman.connector_tokens')).rows);
    const auditDump = JSON.stringify(
      (await c.query("SELECT payload FROM wingman.audit_log WHERE action LIKE 'connection.%'")).rows,
    );
    await c.end();
    expect(dump + auditDump + h.logs()).not.toMatch(/SENTINEL/);
    expect(auditDump).toContain('mail.read');
  });

  it('refuses a wrong verifier, an expired state, and an unknown connector', async () => {
    const a = await start();
    idp.challenges.set('code-2', 'not-the-challenge');
    expect((await callback('code-2', a.state)).statusCode).toBe(400);
    const b = await start();
    idp.challenges.set('code-3', b.challenge);
    now = now.add({ minutes: 11 });
    expect((await callback('code-3', b.state)).statusCode).toBe(400);
    expect((await call('POST', '/runtime/v1/connections/nope/start')).statusCode).toBe(404);
  });

  it('a pack calls its own connector through the handle; other connectors and hosts are refused', async () => {
    const tenant = await h.core.deps.db.query.tenants.findFirst({ where: (t, { eq }) => eq(t.slug, 'krishi') });
    const oauth = (h.core.deps as unknown as { oauth: Parameters<typeof accessToken>[0] }).oauth;
    const host = new URL(base).host;
    const manifest = { permissions: { connections: [], egress: [host], oauth: ['acme'] } } as never;
    const handle = connectorHandle(oauth, manifest, { tenantId: tenant!.id, userRef: 'dev1' });
    const r = await handle.request('acme', `${base}/api/me`, { method: 'GET' });
    expect(r).toEqual({ status: 200, json: { sawToken: true } });
    expect(JSON.stringify(r)).not.toContain('SENTINEL');
    await expect(handle.request('other', `${base}/api/me`, { method: 'GET' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(handle.request('acme', 'https://elsewhere.example/x', { method: 'GET' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('refreshes an expiring access token, and disconnect revokes and deletes', async () => {
    const owner = {
      tenantId: (await call('GET', '/runtime/v1/me')).json().tenant && '',
      userRef: 'dev1',
      connector: 'acme',
    };
    const tenant = await h.core.deps.db.query.tenants.findFirst({ where: (t, { eq }) => eq(t.slug, 'krishi') });
    owner.tenantId = tenant!.id;
    const oauth = (h.core.deps as unknown as { oauth: Parameters<typeof accessToken>[0] }).oauth;
    now = now.add({ hours: 2 });
    expect(await accessToken(oauth, owner)).toBe('access-refreshed-1');
    expect(await accessToken(oauth, owner)).toBe('access-refreshed-1'); // fresh: no second refresh
    expect((await call('DELETE', '/runtime/v1/connections/acme')).statusCode).toBe(204);
    expect(idp.revoked).toEqual([SECRET_REFRESH]);
    await expect(accessToken(oauth, owner)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('egress: HTTPS to allowlisted hosts only (HTTP only to loopback in dev)', () => {
    const allow = new Set(['graph.acme.example', '127.0.0.1:8080']);
    expect(checkEgress('https://graph.acme.example/v1/me', allow, false).host).toBe('graph.acme.example');
    for (const [url, dev] of [
      ['http://graph.acme.example/x', true],
      ['https://evil.example/x', true],
      ['https://user:pw@graph.acme.example/x', true],
      ['http://127.0.0.1:8080/x', false],
      ['not a url', true],
    ] as const)
      expect(() => checkEgress(url, allow, dev)).toThrow(/not allowed|invalid/);
    expect(checkEgress('http://127.0.0.1:8080/x', allow, true).port).toBe('8080');
  });
});
