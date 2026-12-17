import { timestamptzToIso } from '@wingman/broker';
import {
  ajvMessages,
  createAjv,
  type Feedback,
  FeedbackSchema,
  ListConversationsQuerySchema,
  newId,
  RenameConversationBodySchema,
  type ResultBlock,
  type SendMessageBody,
  SendMessageBodySchema,
  type Turn,
  WingmanError,
} from '@wingman/shared';
import { and, asc, desc, eq, isNull, type SQL, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { restoreContext } from '../context/index.js';
import { schema } from '../db/index.js';
import type { Identity, IdentityResolver } from '../identity/index.js';
import { handleMessage, type LoopDeps } from '../loop/loop.js';
import type { ModelCatalog } from '../models.js';

const KEEP_ALIVE_MS = 15_000;
const PAGE = 30;
const TITLE_CHARS = 80;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const { conversations: C, runs: R, runFeedback: F } = schema;

const ajv = createAjv();
const check = <T>(schemaObj: object, value: unknown): T => {
  const v = ajv.compile(schemaObj);
  if (!v(value)) throw new WingmanError('INPUT_INVALID', ajvMessages(v.errors).slice(0, 5).join('; '));
  return value as T;
};
const notFound = (what: string) => new WingmanError('NOT_FOUND', `unknown ${what}`);
const iso = (v: string) => timestamptzToIso(v);
const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

/** Runs in progress in this process: cancel looks them up here (one run per conversation, 01 §16.1). */
interface ActiveRun {
  runId: string | null;
  abort: AbortController;
}

/** Chat runtime API v1 (docs/contracts/runtime-api-v1.md). */
export function runtimeRoutes(
  app: FastifyInstance,
  deps: LoopDeps & { identity: IdentityResolver; models: ModelCatalog },
) {
  const byConversation = new Map<string, ActiveRun>();
  const byRun = new Map<string, ActiveRun>();
  const who = (headers: Record<string, string | string[] | undefined>) => deps.identity.resolve(headers);

  /** The caller's own, not deleted conversation, or 404. */
  async function ownConversation(id: string, identity: Identity) {
    if (!UUID.test(id)) throw notFound('conversation');
    const [c] = await deps.db
      .select()
      .from(C)
      .where(
        and(eq(C.id, id), eq(C.tenantId, identity.tenant.id), eq(C.userRef, identity.user.ref), isNull(C.deletedAt)),
      )
      .limit(1);
    if (!c) throw notFound('conversation');
    return c;
  }

  /** The caller's own run in a conversation that still exists, or 404. */
  async function ownRun(id: string, identity: Identity) {
    if (!UUID.test(id)) throw notFound('run');
    const [r] = await deps.db
      .select({ run: R })
      .from(R)
      .innerJoin(C, eq(C.id, R.conversationId))
      .where(
        and(eq(R.id, id), eq(R.tenantId, identity.tenant.id), eq(R.userRef, identity.user.ref), isNull(C.deletedAt)),
      )
      .limit(1);
    if (!r) throw notFound('run');
    return r.run;
  }

  const summary = (c: typeof C.$inferSelect) => ({
    id: c.id,
    title: c.title,
    createdAt: iso(c.createdAt),
    updatedAt: iso(c.updatedAt),
  });

  const turn = (r: typeof R.$inferSelect, f: typeof F.$inferSelect | null): Turn => ({
    runId: r.id,
    question: r.questionText,
    createdAt: iso(r.createdAt),
    finishedAt: r.finishedAt ? iso(r.finishedAt) : null,
    status: r.status as Turn['status'],
    outcome: (r.outcome as Turn['outcome']) ?? null,
    blocks: r.blocks as ResultBlock[],
    feedback: f ? { rating: f.rating as Feedback['rating'], comment: f.comment } : null,
  });

  app.get('/runtime/v1/me', async (req) => {
    const id = await who(req.headers);
    const [t] = await deps.db.select().from(schema.tenants).where(eq(schema.tenants.id, id.tenant.id)).limit(1);
    return {
      tenant: { slug: id.tenant.slug, name: t?.displayName ?? id.tenant.slug, locale: id.tenant.locale },
      user: id.user,
    };
  });

  app.get('/runtime/v1/models', async (req) => {
    await who(req.headers);
    return { models: await deps.models.list() };
  });

  app.get('/runtime/v1/starters', async (req) => {
    const id = await who(req.headers);
    const examples = deps.sources.get(id.tenant.sourceId)?.loaded?.layer.examples ?? [];
    return { starters: examples.slice(0, 6).map((text) => ({ text })) };
  });

  app.get<{ Querystring: Record<string, string> }>('/runtime/v1/conversations', async (req) => {
    const id = await who(req.headers);
    const raw = { ...req.query } as Record<string, unknown>;
    if (raw.limit !== undefined) raw.limit = /^\d{1,3}$/.test(String(raw.limit)) ? Number(raw.limit) : -1;
    const q = check<{ query?: string; cursor?: string; limit?: number }>(ListConversationsQuerySchema, raw);
    const limit = q.limit ?? PAGE;
    const where: SQL[] = [eq(C.tenantId, id.tenant.id), eq(C.userRef, id.user.ref), isNull(C.deletedAt)];
    if (q.cursor) {
      let cur: { u?: unknown; i?: unknown };
      try {
        cur = JSON.parse(Buffer.from(q.cursor, 'base64url').toString('utf8'));
      } catch {
        throw new WingmanError('INPUT_INVALID', 'cursor is invalid');
      }
      if (typeof cur.u !== 'string' || typeof cur.i !== 'string' || !UUID.test(cur.i))
        throw new WingmanError('INPUT_INVALID', 'cursor is invalid');
      where.push(sql`(${C.updatedAt}, ${C.id}) < (${cur.u}::timestamptz, ${cur.i}::uuid)`);
    }
    if (q.query) {
      const p = likePattern(q.query);
      where.push(
        sql`(${C.title} ILIKE ${p} OR EXISTS (SELECT 1 FROM ${R} WHERE ${R.conversationId} = ${C.id} AND ${R.replacedBy} IS NULL AND ${R.questionText} ILIKE ${p}))`,
      );
    }
    const rows = await deps.db
      .select()
      .from(C)
      .where(and(...where))
      .orderBy(desc(C.updatedAt), desc(C.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor =
      rows.length > limit && last
        ? Buffer.from(JSON.stringify({ u: iso(last.updatedAt), i: last.id })).toString('base64url')
        : null;
    return { conversations: page.map(summary), nextCursor };
  });

  app.post('/runtime/v1/conversations', async (req, reply) => {
    const id = await who(req.headers);
    const conversationId = newId();
    const now = deps.clock.now().toString();
    await deps.db
      .insert(C)
      .values({ id: conversationId, tenantId: id.tenant.id, userRef: id.user.ref, createdAt: now, updatedAt: now });
    return reply.code(201).send({ conversationId });
  });

  app.get<{ Params: { id: string } }>('/runtime/v1/conversations/:id', async (req) => {
    const id = await who(req.headers);
    const c = await ownConversation(req.params.id, id);
    const rows = await deps.db
      .select({ run: R, feedback: F })
      .from(R)
      .leftJoin(F, eq(F.runId, R.id))
      .where(and(eq(R.conversationId, c.id), isNull(R.replacedBy)))
      .orderBy(asc(R.createdAt), asc(R.id));
    return { conversation: summary(c), turns: rows.map((r) => turn(r.run, r.feedback)) };
  });

  app.patch<{ Params: { id: string } }>('/runtime/v1/conversations/:id', async (req) => {
    const id = await who(req.headers);
    const c = await ownConversation(req.params.id, id);
    const body = check<{ title: string }>(RenameConversationBodySchema, req.body);
    const title = body.title.trim();
    if (title.length < 1) throw new WingmanError('INPUT_INVALID', 'title must not be blank');
    const [u] = await deps.db.update(C).set({ title }).where(eq(C.id, c.id)).returning();
    return summary(u ?? c);
  });

  app.delete<{ Params: { id: string } }>('/runtime/v1/conversations/:id', async (req, reply) => {
    const id = await who(req.headers);
    const c = await ownConversation(req.params.id, id);
    byConversation.get(c.id)?.abort.abort('cancel');
    await deps.db.update(C).set({ deletedAt: deps.clock.now().toString() }).where(eq(C.id, c.id));
    return reply.code(204).send();
  });

  app.get<{ Params: { runId: string } }>('/runtime/v1/runs/:runId', async (req) => {
    const id = await who(req.headers);
    const r = await ownRun(req.params.runId, id);
    const [f] = await deps.db.select().from(F).where(eq(F.runId, r.id)).limit(1);
    return turn(r, f ?? null);
  });

  app.post<{ Params: { runId: string } }>('/runtime/v1/runs/:runId/cancel', async (req, reply) => {
    const id = await who(req.headers);
    const r = await ownRun(req.params.runId, id);
    byRun.get(r.id)?.abort.abort('cancel');
    return reply.code(202).send();
  });

  app.put<{ Params: { runId: string } }>('/runtime/v1/runs/:runId/feedback', async (req, reply) => {
    const id = await who(req.headers);
    const r = await ownRun(req.params.runId, id);
    const body = check<Feedback>(FeedbackSchema, req.body);
    if (r.status !== 'done' && r.status !== 'failed')
      throw new WingmanError('INPUT_INVALID', 'only a finished run takes feedback');
    const now = deps.clock.now().toString();
    const values = { rating: body.rating, comment: body.comment, updatedAt: now };
    await deps.db
      .insert(F)
      .values({ runId: r.id, tenantId: id.tenant.id, userRef: id.user.ref, createdAt: now, ...values })
      .onConflictDoUpdate({ target: F.runId, set: values });
    return reply.code(204).send();
  });

  app.delete<{ Params: { runId: string } }>('/runtime/v1/runs/:runId/feedback', async (req, reply) => {
    const id = await who(req.headers);
    const r = await ownRun(req.params.runId, id);
    await deps.db.delete(F).where(eq(F.runId, r.id));
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/runtime/v1/conversations/:id/messages', async (req, reply) => {
    if (!String(req.headers.accept ?? '').includes('text/event-stream'))
      throw new WingmanError('INPUT_INVALID', 'Accept must include text/event-stream', { status: 406 });
    const identity = await who(req.headers);
    const body = check<SendMessageBody>(SendMessageBodySchema, req.body);
    const text = body.text.trim();
    if (text.length < 1) throw new WingmanError('INPUT_INVALID', 'text must be 1–500 characters');
    const conv = await ownConversation(req.params.id, identity);
    const model = body.model ? await deps.models.get(body.model) : undefined;
    if (byConversation.has(conv.id))
      throw new WingmanError('LIMIT_EXCEEDED', 'a run is already active for this conversation');
    const active: ActiveRun = { runId: null, abort: new AbortController() };
    byConversation.set(conv.id, active);
    let replaces: string | null = null;
    try {
      if (body.replacesRunId) {
        const [latest] = await deps.db
          .select()
          .from(R)
          .where(and(eq(R.conversationId, conv.id), isNull(R.replacedBy)))
          .orderBy(desc(R.createdAt), desc(R.id))
          .limit(1);
        if (!latest || latest.id !== body.replacesRunId || latest.status === 'running')
          throw new WingmanError('INPUT_INVALID', 'only the latest finished answer can be replaced');
        await restoreContext(deps.db, conv.id, identity.tenant.id, latest.contextBefore);
        replaces = latest.id;
      }
      await deps.db
        .update(C)
        .set({
          updatedAt: deps.clock.now().toString(),
          ...(deps.storeQuestionText && conv.title === null ? { title: text.slice(0, TITLE_CHARS) } : {}),
        })
        .where(eq(C.id, conv.id));
    } catch (e) {
      byConversation.delete(conv.id);
      throw e;
    }

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'x-content-type-options': 'nosniff',
    });
    let finished = false;
    // Closing the stream cancels the run (contract §2.10).
    res.on('close', () => {
      if (!finished) active.abort.abort('cancel');
    });
    const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), KEEP_ALIVE_MS);
    let n = 0;
    try {
      for await (const ev of handleMessage(
        { conversationId: conv.id, text, cancel: active.abort.signal, ...(model ? { model } : {}) },
        identity,
        deps,
      )) {
        if (ev.event === 'run.started') {
          active.runId = ev.data.runId;
          byRun.set(ev.data.runId, active);
          if (replaces) await deps.db.update(R).set({ replacedBy: ev.data.runId }).where(eq(R.id, replaces));
        }
        res.write(`id: ${++n}\nevent: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`);
      }
    } finally {
      finished = true;
      clearInterval(keepAlive);
      byConversation.delete(conv.id);
      if (active.runId) byRun.delete(active.runId);
      res.end();
    }
  });
}
