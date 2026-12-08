import { randomBytes } from 'node:crypto';
import { parseKeyring } from '@wingman/secrets';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteToken, getToken, putToken, rewrapTokens } from '../src/index.js';
import { type Harness, startHarness } from './harness.js';

// T4.03: tokens are envelope-encrypted per owner; never readable from the database or by another owner.
const SENTINEL = 'refresh-SENTINEL-7f3a9c';
let h: Harness & { stop(): Promise<void> };
let tenantId: string;
const k1 = randomBytes(32).toString('base64');
const ring = parseKeyring({ current: 'k1', keys: { k1 } });
beforeAll(async () => {
  h = await startHarness();
  tenantId = (await h.core.deps.db.query.tenants.findFirst({ where: (t, { eq }) => eq(t.slug, 'krishi') }))!.id;
});
afterAll(async () => h?.stop());

describe('token vault (T4.03)', () => {
  it('stores only ciphertext; each owner reads only their own token; disconnect deletes it', async () => {
    const { db, clock } = h.core.deps;
    const alice = { tenantId, userRef: 'alice', connector: 'm365' };
    await putToken(db, ring, clock, alice, JSON.stringify({ refresh: SENTINEL }));
    expect(JSON.parse((await getToken(db, ring, alice)) ?? '{}').refresh).toBe(SENTINEL);
    expect(await getToken(db, ring, { ...alice, userRef: 'bob' })).toBeNull();

    const c = new pg.Client(h.db.url('wingman_core_owner', 'wingman_core'));
    await c.connect();
    const dump = JSON.stringify((await c.query('SELECT * FROM wingman.connector_tokens')).rows);
    expect(dump).not.toContain(SENTINEL);
    // A row copied to another owner cannot be decrypted (the owner is the AAD).
    await c.query(
      `INSERT INTO wingman.connector_tokens SELECT tenant_id, 'bob', connector, sealed, key_id, created_at, updated_at FROM wingman.connector_tokens WHERE user_ref = 'alice'`,
    );
    await c.end();
    await expect(getToken(db, ring, { ...alice, userRef: 'bob' })).rejects.toMatchObject({ code: 'INTERNAL' });

    await deleteToken(db, alice);
    await deleteToken(db, { ...alice, userRef: 'bob' });
    expect(await getToken(db, ring, alice)).toBeNull();
    expect(h.logs()).not.toContain(SENTINEL);
  });

  it('key rotation rewraps every token to the current key', async () => {
    const { db, clock } = h.core.deps;
    const o = { tenantId, userRef: 'carol', connector: 'google' };
    await putToken(db, ring, clock, o, 'tok-1');
    const ring2 = parseKeyring({ current: 'k2', keys: { k1, k2: randomBytes(32).toString('base64') } });
    expect(await rewrapTokens(db, ring2)).toBeGreaterThanOrEqual(1);
    expect(await rewrapTokens(db, ring2)).toBe(0);
    const only2 = parseKeyring({ current: 'k2', keys: { k2: ring2.keys.get('k2')!.toString('base64') } });
    expect(await getToken(db, only2, o)).toBe('tok-1');
  });
});
