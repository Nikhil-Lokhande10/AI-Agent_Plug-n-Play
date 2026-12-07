import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fixedClock } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import { assertionVerifier, verifierConfig } from '../src/index.js';

// The identity-bridge reference code (bridge/) signs what the core accepts (docs/contracts/identity-v1.md).
interface NodeBridge {
  signAssertion(o: Record<string, unknown>): Promise<string>;
  publicKeySet(pem: string, kid: string): Promise<{ keys: Record<string, unknown>[] }>;
}
const NOW = 1_795_000_000;
const ISS = 'https://app.example.com';
const AUD = 'agent:my-project:prod';
const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const claims = { kid: 'host-1', issuer: ISS, audience: AUD, user: 'u.1@example', tenant: 'krishi', roles: ['viewer'] };
const nodeBridge = async () => (await import(new URL('../bridge/node/bridge.mjs', import.meta.url).href)) as NodeBridge;

const verifierFor = async () => {
  const keys = await (await nodeBridge()).publicKeySet(pem, 'host-1');
  expect(JSON.stringify(keys)).not.toContain('"d"');
  return assertionVerifier(verifierConfig(ISS, AUD, keys), fixedClock(new Date(NOW * 1000).toISOString()));
};

/** A Python with PyJWT: WINGMAN_TEST_PYTHON (CI sets it), else python3 or python on PATH. */
const python = [process.env.WINGMAN_TEST_PYTHON, 'python3', 'python']
  .filter((p): p is string => Boolean(p))
  .find((p) => spawnSync(p, ['-c', 'import jwt, cryptography'], { stdio: 'ignore' }).status === 0);

describe('identity bridge reference code', () => {
  it('Node: the assertion verifies, with a fresh jti each time', async () => {
    const verify = await verifierFor();
    const b = await nodeBridge();
    const a1 = await verify(await b.signAssertion({ privateKeyPem: pem, nowSeconds: NOW, ...claims }));
    const a2 = await verify(await b.signAssertion({ privateKeyPem: pem, nowSeconds: NOW, ...claims }));
    expect(a1).toMatchObject({ user: 'u.1@example', tenant: 'krishi', roles: ['viewer'], expiresAt: NOW + 300 });
    expect(a1.assertionId).not.toBe(a2.assertionId);
  });

  it.skipIf(!python)('Python: the assertion verifies', async () => {
    const verify = await verifierFor();
    const r = spawnSync(python as string, [fileURLToPath(new URL('../bridge/python/bridge.py', import.meta.url))], {
      input: JSON.stringify({ private_key_pem: pem, now_seconds: NOW, ...claims, kid: claims.kid }),
      encoding: 'utf8',
    });
    expect(r.status, r.stderr).toBe(0);
    expect(await verify(r.stdout.trim())).toMatchObject({ user: 'u.1@example', tenant: 'krishi', roles: ['viewer'] });
  });
});
