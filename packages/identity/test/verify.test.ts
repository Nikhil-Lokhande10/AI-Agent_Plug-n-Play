import { fixedClock } from '@wingman/shared';
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  ASSERTION_TYPE,
  AssertionRejected,
  assertionVerifier,
  newSessionToken,
  sessionTokenHash,
  verifierConfig,
} from '../src/index.js';

const NOW = 1_795_000_000; // epoch seconds
const clock = fixedClock(new Date(NOW * 1000).toISOString());
const ISS = 'https://host.example';
const AUD = 'agent:proj-1:prod';
type Key = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let ed: Key;
let ec: Key;
let other: Key;
let verify: (t: string) => Promise<unknown>;

beforeAll(async () => {
  const edPair = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
  const ecPair = await generateKeyPair('ES256');
  ed = edPair.privateKey;
  ec = ecPair.privateKey;
  other = (await generateKeyPair('EdDSA', { crv: 'Ed25519' })).privateKey;
  const keys = [
    { ...(await exportJWK(edPair.publicKey)), kid: 'ed1', use: 'sig' },
    { ...(await exportJWK(ecPair.publicKey)), kid: 'ec1' },
  ];
  verify = assertionVerifier(verifierConfig(ISS, AUD, { keys }), clock);
});

const claims = (over: JWTPayload = {}): JWTPayload => ({
  iss: ISS,
  aud: AUD,
  sub: 'user-42',
  tenant: 'krishi',
  roles: ['analyst'],
  jti: 'a1b2c3d4e5f6a7b8c9d0',
  iat: NOW - 10,
  exp: NOW + 290,
  ...over,
});
const sign = (c: JWTPayload, opts: { key?: Key; alg?: string; kid?: string; typ?: string | null } = {}) => {
  const header: Record<string, string> = { alg: opts.alg ?? 'EdDSA', kid: opts.kid ?? 'ed1' };
  if (opts.typ !== null) header.typ = opts.typ ?? ASSERTION_TYPE;
  return new SignJWT(c).setProtectedHeader(header as never).sign(opts.key ?? ed);
};
const rejected = async (token: string | Promise<string>) => {
  const e = (await verify(await token).catch((x: unknown) => x)) as AssertionRejected;
  expect(e).toBeInstanceOf(AssertionRejected);
  expect(e.problem).toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
  return e.reason;
};

describe('assertion verification (T3.04)', () => {
  it('accepts a valid Ed25519 or ES256 assertion', async () => {
    expect(await verify(await sign(claims()))).toEqual({
      assertionId: 'a1b2c3d4e5f6a7b8c9d0',
      issuer: ISS,
      user: 'user-42',
      tenant: 'krishi',
      roles: ['analyst'],
      expiresAt: NOW + 290,
    });
    expect(await verify(await sign(claims(), { key: ec, alg: 'ES256', kid: 'ec1' }))).toMatchObject({
      user: 'user-42',
    });
  });

  it('rejects bad signatures, keys, algorithms and token types', async () => {
    await rejected(sign(claims(), { key: other }));
    await rejected(sign(claims(), { kid: 'nope' }));
    await rejected(sign(claims(), { typ: 'JWT' }));
    await rejected(sign(claims(), { typ: null }));
    const [h, p] = (await sign(claims())).split('.');
    const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: ASSERTION_TYPE })).toString('base64url')}.${p}.`;
    await rejected(none);
    await rejected(`${h}.${p}.AAAA`);
    await rejected('not a jwt');
    await rejected('x'.repeat(4001));
  });

  it('enforces issuer, audience and the 300-second lifetime', async () => {
    await rejected(sign(claims({ iss: 'https://evil.example' })));
    await rejected(sign(claims({ aud: 'agent:proj-1:staging' })));
    await rejected(sign(claims({ aud: [AUD, 'agent:x:y'] })));
    expect(await rejected(sign(claims({ exp: NOW - 31 })))).toBe('ERR_JWT_EXPIRED');
    expect(await rejected(sign(claims({ iat: NOW - 400, exp: NOW + 10 })))).not.toBe('jti');
    expect(await rejected(sign(claims({ iat: NOW - 10, exp: NOW + 300 })))).toBe('lifetime');
    expect(await rejected(sign(claims({ iat: NOW + 10, exp: NOW + 5 })))).toBe('lifetime'); // negative duration
    await rejected(sign(claims({ iat: NOW + 120, exp: NOW + 200 })));
    await verify(await sign(claims({ iat: NOW - 100, exp: NOW - 20 }))); // inside the 30 s clock tolerance
  });

  it('requires well-formed identity claims', async () => {
    for (const [over, reason] of [
      [{ jti: 'short' }, 'jti'],
      [{ jti: undefined }, 'ERR_JWT_CLAIM_VALIDATION_FAILED'],
      [{ sub: 'bad user' }, 'sub'],
      [{ tenant: 'Krishi' }, 'tenant'],
      [{ tenant: undefined }, 'ERR_JWT_CLAIM_VALIDATION_FAILED'],
      [{ roles: 'admin' }, 'roles'],
      [{ roles: ['Admin'] }, 'roles'],
      [{ roles: ['a', 'a'] }, 'roles'],
      [{ roles: Array.from({ length: 33 }, (_, i) => `r${i}`) }, 'roles'],
    ] as const)
      expect(await rejected(sign(claims(over as JWTPayload)))).toBe(reason);
    expect(await verify(await sign(claims({ roles: [] })))).toMatchObject({ roles: [] });
  });

  it('refuses unsafe verifier settings', async () => {
    const pub = { kty: 'OKP', crv: 'Ed25519', x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo', kid: 'k' };
    const bad = (aud: string, keys: unknown) => () => verifierConfig(ISS, aud, keys);
    expect(bad('proj', { keys: [pub] })).toThrow(/audience/);
    expect(bad(AUD, { keys: [] })).toThrow(/1–20 keys/);
    expect(bad(AUD, { keys: [{ ...pub, d: 'secret' }] })).toThrow(/private/);
    expect(bad(AUD, { keys: [{ kty: 'oct', k: 'c2VjcmV0', kid: 'h' }] })).toThrow(/private or symmetric/);
    expect(bad(AUD, { keys: [{ kty: 'RSA', n: 'x', e: 'AQAB', kid: 'r' }] })).toThrow(/Ed25519/);
    expect(bad(AUD, { keys: [pub, pub] })).toThrow(/unique kid/);
    expect(bad(AUD, { keys: [{ ...pub, use: 'enc' }] })).toThrow(/signing/);
    expect(() => verifierConfig('', AUD, { keys: [pub] })).toThrow(/issuer/);
    expect(verifierConfig(ISS, AUD, { keys: [pub] }).keys.keys).toHaveLength(1);
  });

  it('session tokens are random and only their hash is kept', () => {
    const a = newSessionToken();
    const b = newSessionToken();
    expect(a.token).toMatch(/^wms_[A-Za-z0-9_-]{43}$/);
    expect(a.token).not.toBe(b.token);
    expect(sessionTokenHash(a.token)).toBe(a.hash);
    expect(a.hash).not.toContain(a.token.slice(4));
    expect(sessionTokenHash('wms_short')).toBeNull();
    expect(sessionTokenHash(`${a.token}x`)).toBeNull();
  });
});
