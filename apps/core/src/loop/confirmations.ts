import { type Clock, newId, type ResultBlock, sha256, WingmanError } from '@wingman/shared';
import canonicalize from 'canonicalize';
import { and, eq, gt } from 'drizzle-orm';
import { type CoreDb, schema } from '../db/index.js';

// T4.02: every write needs the user's approval, bound to the exact arguments: the digest is taken when the
// card is shown and checked again when it runs, so nothing can change in between. 10 minutes, single use.
const TTL_S = 600;
const C = schema.confirmations;
export const argsDigest = (args: unknown) => sha256(canonicalize(args) as string);

export async function requestConfirmation(
  db: CoreDb,
  clock: Clock,
  r: {
    tenantId: string;
    userRef: string;
    conversationId: string;
    runId: string;
    pack: string;
    tool: string;
    risk: 'write' | 'destructive';
    title: string;
    args: Record<string, unknown>;
    tainted: boolean;
  },
): Promise<ResultBlock> {
  const id = newId();
  const now = clock.now();
  const expiresAt = now.add({ seconds: TTL_S }).toString();
  await db.insert(C).values({
    id,
    tenantId: r.tenantId,
    userRef: r.userRef,
    conversationId: r.conversationId,
    runId: r.runId,
    pack: r.pack,
    tool: r.tool,
    args: r.args,
    argsDigest: argsDigest(r.args),
    status: 'pending',
    tainted: r.tainted,
    createdAt: now.toString(),
    expiresAt,
  });
  return {
    type: 'confirmation',
    confirmationId: id,
    pack: r.pack,
    tool: r.tool,
    risk: r.risk,
    title: r.title,
    args: r.args,
    expiresAt,
  };
}

/** Settle a pending confirmation of this user; on approve, the stored arguments, re-checked against the digest. */
export async function decideConfirmation(
  db: CoreDb,
  clock: Clock,
  id: string,
  owner: { tenantId: string; userRef: string },
  decision: 'approve' | 'deny',
): Promise<typeof C.$inferSelect> {
  const now = clock.now().toString();
  const [row] = await db
    .update(C)
    .set({ status: decision === 'approve' ? 'approved' : 'denied', decidedAt: now })
    .where(
      and(
        eq(C.id, id),
        eq(C.tenantId, owner.tenantId),
        eq(C.userRef, owner.userRef),
        eq(C.status, 'pending'),
        gt(C.expiresAt, now),
      ),
    )
    .returning();
  if (!row) throw new WingmanError('NOT_FOUND', 'no pending confirmation; it may have expired or been used');
  if (argsDigest(row.args) !== row.argsDigest)
    throw new WingmanError('FORBIDDEN', 'the arguments changed after they were shown; nothing was sent');
  return row;
}
