import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ASSERTION_TYPE } from '@wingman/identity';
import { createAjv, SessionResponseSchema, Temporal } from '@wingman/shared';
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/index.js';
import { type Harness, key, out, startHarness } from './harness.js';

// T3.04: host assertion → opaque session (15 min idle, 8 h absolute); browser identity fields ignored.
const ISS = 'https://host.example';
const AUD = 'agent:wingman-test:dev';
let now = Temporal.Instant.from('2026-11-15T04:30:00Z');
const clock = { now: () => now };
const advance = (minutes: number) => {
  now = now.add({ minutes });
};
let signer: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let keysPath: string;
let h: Harness & { stop(): Promise<void> };
let seq = 0;

const assertion = (over: JWTPayload = {}) => {
  const iat = Math.floor(now.epochMilliseconds / 1000);
  return new SignJWT({
    iss: ISS,
    aud: AUD,
    sub: 'alice',
    tenant: 'krishi',
    roles: ['analyst'],
    jti: `jti-${String(++seq).padStart(16, '0')}`,
    iat,
    exp: iat + 300,
    ...over,
  })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'k1', typ: ASSERTION_TYPE })
    .sign(signer);
};
const exchange = async (token: string | Promise<string>) =>
  h.core.app.inject({ method: 'POST', url: '/runtime/v1/sessions', payload: { assertion: await token } });
const signIn = async (over: JWTPayload = {}) => (await exchange(assertion(over))).json().token as string;
const me = (headers: Record<string, string>) => h.core.app.inject({ method: 'GET', url: '/runtime/v1/me', headers });
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  const pair = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
  signer = pair.privateKey;
  const dir = mkdtempSync(join(tmpdir(), 'wingman-id-'));
  keysPath = join(dir, 'keys.json');
  writeFileSync(keysPath, JSON.stringify({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1' }] }));
  const script = new Map([
    [
      key('How many flights did we complete last month?'),
      out({
        kind: 'query',
        query: { metrics: ['flight_count'], timeRange: { type: 'relative', token: 'last_month' } },
      }),
    ],
  ]);
  h = await startHarness(script, {
    env: { WINGMAN_ID_ISSUER: ISS, WINGMAN_ID_AUDIENCE: AUD, WINGMAN_ID_KEYS: keysPath },
    clock,
  });
});
afterAll(async () => h?.stop());

describe('sessions (T3.04)', () => {
  it('exchanges an assertion for a session whose identity comes only from the assertion', async () => {
    const r = await exchange(assertion());
    expect(r.statusCode).toBe(201);
    const body = r.json();
    expect(createAjv().compile(SessionResponseSchema)(body)).toBe(true);
    expect(body.idleTimeoutSeconds).toBe(900);
    expect(body.expiresAt).toBe(now.add({ hours: 8 }).toString());
    const m = await me({ ...bearer(body.token), 'x-dev-tenant': 'sahyadri', 'x-dev-user': 'mallory' });
    expect(m.statusCode).toBe(200);
    expect(m.json()).toMatchObject({ tenant: { slug: 'krishi' }, user: { ref: 'alice' } });
  });

  it('ignores dev headers and refuses missing or malformed tokens', async () => {
    for (const headers of [
      { 'x-dev-tenant': 'krishi', 'x-dev-user': 'alice' },
      bearer('wms_not-a-real-token'),
      { authorization: 'Basic abc' },
      bearer(`wms_${'A'.repeat(43)}`),
    ]) {
      const r = await me(headers);
      expect(r.statusCode).toBe(401);
      expect(r.json().code).toBe('UNAUTHENTICATED');
    }
  });

  it('an assertion is single use; bad assertions are refused without echoing them', async () => {
    const a = await assertion();
    expect((await exchange(a)).statusCode).toBe(201);
    const replay = await exchange(a);
    expect(replay.statusCode).toBe(401);
    expect(replay.json().code).toBe('UNAUTHENTICATED');
    const unknownTenant = await exchange(assertion({ tenant: 'nobody' }));
    expect(unknownTenant.statusCode).toBe(401);
    expect(unknownTenant.json().code).toBe('TENANT_UNKNOWN');
    const wrongAud = await assertion({ aud: 'agent:other:dev' });
    const r = await exchange(wrongAud);
    expect(r.statusCode).toBe(401);
    expect(r.body).not.toContain(wrongAud.slice(0, 30));
    expect(h.logs()).toContain('assertion.rejected');
    expect(h.logs()).not.toContain(wrongAud);
    expect((await h.core.app.inject({ method: 'POST', url: '/runtime/v1/sessions', payload: {} })).statusCode).toBe(
      400,
    );
  });

  it('ends after 15 minutes idle, and after 8 hours however active', async () => {
    const idle = await signIn();
    advance(14);
    expect((await me(bearer(idle))).statusCode).toBe(200);
    advance(14);
    expect((await me(bearer(idle))).statusCode).toBe(200); // each request moves the idle deadline
    advance(16);
    expect((await me(bearer(idle))).statusCode).toBe(401);

    const busy = await signIn();
    for (let i = 0; i < 47; i++) {
      advance(10);
      expect((await me(bearer(busy))).statusCode).toBe(200);
    }
    advance(10); // 8 h after sign-in
    expect((await me(bearer(busy))).statusCode).toBe(401);
  });

  it('logout revokes the session', async () => {
    const t = await signIn();
    const out = await h.core.app.inject({ method: 'DELETE', url: '/runtime/v1/sessions/current', headers: bearer(t) });
    expect(out.statusCode).toBe(204);
    expect((await me(bearer(t))).statusCode).toBe(401);
  });

  it('conversations belong to the session user, and the audit log records the assertion', async () => {
    const t = await signIn({ sub: 'bob', roles: ['viewer'] });
    const cid = (
      await h.core.app.inject({ method: 'POST', url: '/runtime/v1/conversations', headers: bearer(t), payload: {} })
    ).json().conversationId;
    const asked = await h.core.app.inject({
      method: 'POST',
      url: `/runtime/v1/conversations/${cid}/messages`,
      headers: { ...bearer(t), accept: 'text/event-stream', 'content-type': 'application/json' },
      payload: { text: 'How many flights did we complete last month?' },
    });
    expect(asked.body).toContain('event: run.completed');
    const alice = await signIn();
    const other = await h.core.app.inject({
      method: 'GET',
      url: `/runtime/v1/conversations/${cid}`,
      headers: bearer(alice),
    });
    expect(other.statusCode).toBe(404);

    const c = new pg.Client(h.db.url('wingman_core_owner', 'wingman_core'));
    await c.connect();
    const runs = await c.query(
      `SELECT payload FROM wingman.audit_log WHERE action = 'run.finished' AND actor = 'user:bob'`,
    );
    expect(runs.rows[0]?.payload.assertionId).toMatch(/^jti-/);
    const created = await c.query(`SELECT payload FROM wingman.audit_log WHERE action = 'session.created'`);
    expect(created.rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(created.rows)).not.toContain('wms_');
    const stored = await c.query('SELECT token_hash FROM wingman.sessions');
    expect(stored.rows.every((r) => /^[0-9a-f]{64}$/.test(r.token_hash))).toBe(true);
    await c.end();
  });

  it('dev headers cannot create a conversation in session mode', async () => {
    const r = await h.core.app.inject({
      method: 'POST',
      url: '/runtime/v1/conversations',
      headers: { 'x-dev-tenant': 'krishi', 'x-dev-user': 'dev1', 'content-type': 'application/json' },
      payload: {},
    });
    expect(r.statusCode).toBe(401);
  });
});

describe('identity configuration (T3.04)', () => {
  const base = {
    WINGMAN_CORE_DB_URL: 'postgres://x@127.0.0.1/x',
    WINGMAN_LLM_PROVIDER: 'scripted',
    WINGMAN_HTTP_HOST: '0.0.0.0',
    WINGMAN_LICENCE_FILE: 'licence.json', // T6.05: required outside dev mode (only presence is checked here)
    WINGMAN_LICENCE_PUBLIC_KEY_FILE: 'licence.pub',
    WINGMAN_INSTALL_ID: 'install-0001',
  };
  it('production identity lifts the loopback-only rule; partial or unsafe settings refuse to start', () => {
    const id = { WINGMAN_ID_ISSUER: ISS, WINGMAN_ID_AUDIENCE: AUD, WINGMAN_ID_KEYS: keysPath };
    expect(loadConfig({ ...base, ...id }).identity?.audience).toBe(AUD);
    expect(() => loadConfig(base)).toThrow(/Dev identity requires/);
    expect(() => loadConfig({ ...base, WINGMAN_ID_ISSUER: ISS })).toThrow(/set together/);
    expect(() => loadConfig({ ...base, ...id, WINGMAN_ID_KEYS: join(tmpdir(), 'missing-keys.json') })).toThrow(
      /readable JSON Web Key Set/,
    );
    const priv = join(mkdtempSync(join(tmpdir(), 'wingman-id-')), 'keys.json');
    writeFileSync(priv, JSON.stringify({ keys: [{ kty: 'OKP', crv: 'Ed25519', x: 'a', d: 'b', kid: 'p' }] }));
    expect(() => loadConfig({ ...base, ...id, WINGMAN_ID_KEYS: priv })).toThrow(/private/);
    expect(() => loadConfig({ ...base, ...id, WINGMAN_ID_AUDIENCE: 'project' })).toThrow(/audience/);
  });
});
