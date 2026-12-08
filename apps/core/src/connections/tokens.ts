import { decryptSecret, encryptSecret, type Keyring, rewrapSecret, secretKeyId } from '@wingman/secrets';
import type { Clock } from '@wingman/shared';
import { and, eq, ne } from 'drizzle-orm';
import { type CoreDb, schema } from '../db/index.js';

// T4.03 token store: one sealed blob per (tenant, user, connector). The owner is the encryption's AAD, so
// a row copied to another user or tenant cannot be decrypted. Tokens never go to logs, prompts or the browser.
export interface TokenOwner {
  tenantId: string;
  userRef: string;
  connector: string;
}
const T = schema.connectorTokens;
const aad = (o: TokenOwner) => JSON.stringify([o.tenantId, o.userRef, o.connector]);
const whose = (o: TokenOwner) =>
  and(eq(T.tenantId, o.tenantId), eq(T.userRef, o.userRef), eq(T.connector, o.connector));

export async function putToken(db: CoreDb, ring: Keyring, clock: Clock, o: TokenOwner, token: string) {
  const sealed = encryptSecret(ring, token, aad(o));
  const now = clock.now().toString();
  await db
    .insert(T)
    .values({ ...o, sealed, keyId: ring.current, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: [T.tenantId, T.userRef, T.connector],
      set: { sealed, keyId: ring.current, updatedAt: now },
    });
}

export async function getToken(db: CoreDb, ring: Keyring, o: TokenOwner): Promise<string | null> {
  const [row] = await db.select({ sealed: T.sealed }).from(T).where(whose(o)).limit(1);
  return row ? decryptSecret(ring, row.sealed, aad(o)) : null;
}

/** Disconnect: the token is deleted, not just marked. */
export async function deleteToken(db: CoreDb, o: TokenOwner) {
  await db.delete(T).where(whose(o));
}

/** Key rotation: rewrap every token not yet on the current key. Returns how many were rewrapped. */
export async function rewrapTokens(db: CoreDb, ring: Keyring): Promise<number> {
  const rows = await db.select().from(T).where(ne(T.keyId, ring.current));
  for (const r of rows) {
    const sealed = rewrapSecret(ring, r.sealed, aad(r));
    await db
      .update(T)
      .set({ sealed, keyId: secretKeyId(sealed) })
      .where(whose(r));
  }
  return rows.length;
}
