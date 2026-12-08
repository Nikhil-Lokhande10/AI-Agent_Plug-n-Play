import { type Clock, newId, sha256 } from '@wingman/shared';
import canonicalize from 'canonicalize';
import { and, eq, sql } from 'drizzle-orm';
import { type CoreDb, schema } from '../db/index.js';

// T3.11 L2 plan cache: exact canonical intent only, per tenant, invalidated by any layer or policy change
// (both versions are in the key), and only admin-approved plans are ever reused. Results are never cached.

/** Case, spacing and trailing punctuation do not change the intent; anything else does. */
export const normaliseQuestion = (q: string) =>
  q
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s?.!]+$/, '');

export interface CacheScope {
  tenantId: string;
  sourceId: string;
  layerVersion: string;
  policyVersion: string;
}

/** One canonical JSON array, so no two different intents can share a key by concatenation. */
export const cacheKey = (s: CacheScope, question: string, previous: unknown | null) =>
  sha256(
    canonicalize([
      s.tenantId,
      s.sourceId,
      s.layerVersion,
      s.policyVersion,
      normaliseQuestion(question),
      previous,
    ]) as string,
  );

const P = schema.planCache;

/** The approved plan for this exact intent, counting the hit; null otherwise. */
export async function approvedPlan(db: CoreDb, tenantId: string, key: string): Promise<unknown | null> {
  const [row] = await db
    .update(P)
    .set({ hits: sql`${P.hits} + 1` })
    .where(and(eq(P.tenantId, tenantId), eq(P.cacheKey, key), eq(P.status, 'approved')))
    .returning({ plannerOutput: P.plannerOutput });
  return row?.plannerOutput ?? null;
}

/** A model-made plan that answered becomes a pending candidate for review (first one per key wins). */
export async function proposePlan(
  db: CoreDb,
  clock: Clock,
  s: CacheScope,
  c: { key: string; question: string | null; plannerOutput: unknown; runId: string },
) {
  await db
    .insert(P)
    .values({
      id: newId(),
      tenantId: s.tenantId,
      cacheKey: c.key,
      sourceId: s.sourceId,
      layerVersion: s.layerVersion,
      policyVersion: s.policyVersion,
      question: c.question === null ? null : normaliseQuestion(c.question),
      plannerOutput: c.plannerOutput as object,
      status: 'pending',
      fromRun: c.runId,
      createdAt: clock.now().toString(),
    })
    .onConflictDoNothing();
}
