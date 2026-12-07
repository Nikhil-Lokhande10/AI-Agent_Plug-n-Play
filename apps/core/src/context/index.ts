import { timestamptzToIso } from '@wingman/broker';
import { type Clock, Temporal } from '@wingman/shared';
import { and, eq } from 'drizzle-orm';
import { type CoreDb, schema } from '../db/index.js';

const FOLLOW_UP_WINDOW_MS = 30 * 60 * 1000;

export interface PendingClarification {
  question: string;
  options: string[];
  previous: unknown | null;
  /** Option → planner output, for value clarifications answered without the model. */
  answers?: Record<string, unknown>;
}
export interface ContextRecord {
  lastRequest: unknown | null;
  lastDatasetId: string | null;
  pending: PendingClarification | null;
  updatedAt: string;
}

export async function loadContext(db: CoreDb, conversationId: string, tenantId: string): Promise<ContextRecord | null> {
  const [r] = await db
    .select()
    .from(schema.contextRecords)
    .where(and(eq(schema.contextRecords.conversationId, conversationId), eq(schema.contextRecords.tenantId, tenantId)))
    .limit(1);
  if (!r) return null;
  return {
    lastRequest: r.lastRequest ?? null,
    lastDatasetId: r.lastDatasetId,
    pending: (r.pendingClarification as PendingClarification | null) ?? null,
    updatedAt: r.updatedAt,
  };
}

export async function saveContext(
  db: CoreDb,
  conversationId: string,
  tenantId: string,
  rec: Omit<ContextRecord, 'updatedAt'>,
  clock: Clock,
) {
  const values = {
    conversationId,
    tenantId,
    lastRequest: rec.lastRequest,
    lastDatasetId: rec.lastDatasetId,
    pendingClarification: rec.pending,
    updatedAt: clock.now().toString(),
  };
  await db
    .insert(schema.contextRecords)
    .values(values)
    .onConflictDoUpdate({ target: schema.contextRecords.conversationId, set: values });
}

/** Put back a context snapshot taken before a run (regenerate / edit); null means there was none. */
export async function restoreContext(db: CoreDb, conversationId: string, tenantId: string, snapshot: unknown) {
  const where = and(
    eq(schema.contextRecords.conversationId, conversationId),
    eq(schema.contextRecords.tenantId, tenantId),
  );
  if (snapshot === null || snapshot === undefined) {
    await db.delete(schema.contextRecords).where(where);
    return;
  }
  const s = snapshot as ContextRecord;
  const values = {
    conversationId,
    tenantId,
    lastRequest: s.lastRequest,
    lastDatasetId: s.lastDatasetId,
    pendingClarification: s.pending,
    updatedAt: s.updatedAt,
  };
  await db
    .insert(schema.contextRecords)
    .values(values)
    .onConflictDoUpdate({ target: schema.contextRecords.conversationId, set: values });
}

/** 01 §14: what the planner should see for this message. */
export function interpret(
  text: string,
  ctx: ContextRecord | null,
  clock: Clock,
): { question: string; previous: unknown | null; answeredClarification: boolean; answer?: unknown } {
  const fresh =
    ctx !== null &&
    clock.now().epochMilliseconds - Temporal.Instant.from(timestamptzToIso(ctx.updatedAt)).epochMilliseconds <=
      FOLLOW_UP_WINDOW_MS;
  const previous = fresh && ctx?.lastRequest ? ctx.lastRequest : null;
  const p = fresh ? ctx?.pending : null;
  if (p) {
    const t = text.trim().toLowerCase();
    const byIndex = /^(\d+)\b/.exec(t);
    const chosen =
      p.options.find((o) => o.toLowerCase() === t) ?? (byIndex ? p.options[Number(byIndex[1]) - 1] : undefined);
    if (chosen !== undefined && p.answers && Object.hasOwn(p.answers, chosen))
      return { question: p.question, previous: p.previous, answeredClarification: true, answer: p.answers[chosen] };
    if (chosen !== undefined)
      return {
        question: `${p.question}\nThe user chose: ${chosen}`,
        previous: p.previous,
        answeredClarification: true,
      };
  }
  return { question: text, previous, answeredClarification: false };
}

/** Datasets kept in memory for Milestone 1: an LRU of 200 keyed by (tenant, conversation, datasetId). */
export class DatasetCache<T> {
  readonly #map = new Map<string, T>();
  constructor(private readonly max = 200) {}
  set(tenant: string, conversation: string, id: string, value: T) {
    const k = JSON.stringify([tenant, conversation, id]);
    this.#map.delete(k);
    this.#map.set(k, value);
    if (this.#map.size > this.max) this.#map.delete(this.#map.keys().next().value as string);
  }
  get(tenant: string, conversation: string, id: string): T | undefined {
    return this.#map.get(JSON.stringify([tenant, conversation, id]));
  }
  get size() {
    return this.#map.size;
  }
}
