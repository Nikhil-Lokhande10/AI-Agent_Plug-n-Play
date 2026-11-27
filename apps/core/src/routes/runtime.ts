import { newId, WingmanError } from '@wingman/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { schema } from '../db/index.js';
import type { IdentityResolver } from '../identity/index.js';
import { handleMessage, type LoopDeps } from '../loop/loop.js';

const KEEP_ALIVE_MS = 15_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 01 §16.1–16.2: conversations and the SSE message stream. */
export function runtimeRoutes(app: FastifyInstance, deps: LoopDeps & { identity: IdentityResolver }) {
  const active = new Set<string>();

  app.post('/runtime/v1/conversations', async (req, reply) => {
    const id = await deps.identity.resolve(req.headers);
    const conversationId = newId();
    const now = deps.clock.now().toString();
    await deps.db
      .insert(schema.conversations)
      .values({ id: conversationId, tenantId: id.tenant.id, userRef: id.user.ref, createdAt: now, updatedAt: now });
    return reply.code(201).send({ conversationId });
  });

  app.post<{ Params: { id: string }; Body: { text?: unknown } }>(
    '/runtime/v1/conversations/:id/messages',
    async (req, reply) => {
      if (!String(req.headers.accept ?? '').includes('text/event-stream'))
        throw new WingmanError('INPUT_INVALID', 'Accept must include text/event-stream', { status: 406 });
      const identity = await deps.identity.resolve(req.headers);
      const text = req.body?.text;
      if (typeof text !== 'string' || text.trim().length < 1 || text.trim().length > 500)
        throw new WingmanError('INPUT_INVALID', 'text must be 1–500 characters');
      const cid = req.params.id;
      if (!UUID.test(cid)) throw new WingmanError('INPUT_INVALID', 'unknown conversation', { status: 404 });
      const [conv] = await deps.db
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(
          and(
            eq(schema.conversations.id, cid),
            eq(schema.conversations.tenantId, identity.tenant.id),
            eq(schema.conversations.userRef, identity.user.ref),
          ),
        )
        .limit(1);
      if (!conv) throw new WingmanError('INPUT_INVALID', 'unknown conversation', { status: 404 });
      if (active.has(cid)) throw new WingmanError('LIMIT_EXCEEDED', 'a run is already active for this conversation');
      active.add(cid);

      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
        'x-content-type-options': 'nosniff',
      });
      const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), KEEP_ALIVE_MS);
      let n = 0;
      try {
        await deps.db
          .update(schema.conversations)
          .set({ updatedAt: deps.clock.now().toString() })
          .where(eq(schema.conversations.id, cid));
        for await (const ev of handleMessage({ conversationId: cid, text }, identity, deps))
          res.write(`id: ${++n}\nevent: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`);
      } finally {
        clearInterval(keepAlive);
        active.delete(cid);
        res.end();
      }
    },
  );
}
