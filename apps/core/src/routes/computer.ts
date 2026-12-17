import { appsOf } from '@wingman/policy';
import { WingmanError } from '@wingman/shared';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { CuConfirmations, type CuDeps, runComputerSession } from '../computer/session.js';
import { schema } from '../db/index.js';
import type { IdentityResolver } from '../identity/index.js';
import type { LoopDeps } from '../loop/loop.js';
import type { ModelCatalog } from '../models.js';

// T5.04: start a computer-use session on one of the caller's paired devices; progress streams as SSE
// (`cu.step`, `cu.rejected`, `cu.confirm`, `cu.done`). Closing the stream stops the session.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function computerRoutes(
  app: FastifyInstance,
  deps: LoopDeps & { identity: IdentityResolver; models: ModelCatalog },
  hub: CuDeps['hub'],
): CuConfirmations {
  const confirmations = new CuConfirmations();
  const busy = new Set<string>(); // one task per PC at a time
  /** What the PC-control screen offers: the apps this user's policy allows, with their tiers. */
  app.get('/runtime/v1/computer/apps', async (req) => {
    const id = await deps.identity.resolve(req.headers);
    return { apps: appsOf(deps.policy, id.roles) };
  });

  app.post<{
    Body: { deviceId?: unknown; goal?: unknown; apps?: unknown; model?: unknown };
  }>('/runtime/v1/computer/sessions', async (req, reply) => {
    if (!String(req.headers.accept ?? '').includes('text/event-stream'))
      throw new WingmanError('INPUT_INVALID', 'Accept must include text/event-stream', { status: 406 });
    const id = await deps.identity.resolve(req.headers);
    const { deviceId, goal, apps, model } = req.body ?? {};
    if (typeof deviceId !== 'string' || !UUID.test(deviceId)) throw new WingmanError('NOT_FOUND', 'unknown device');
    if (typeof goal !== 'string' || goal.trim().length < 1 || goal.length > 500)
      throw new WingmanError('INPUT_INVALID', 'goal must be 1–500 characters');
    if (apps !== undefined && !(Array.isArray(apps) && apps.length <= 50 && apps.every((a) => typeof a === 'string')))
      throw new WingmanError('INPUT_INVALID', 'apps must be a list of app names');
    if (model !== undefined && typeof model !== 'string') throw new WingmanError('INPUT_INVALID', 'model is invalid');
    const D = schema.devices;
    const [dev] = await deps.db
      .select({ id: D.id })
      .from(D)
      .where(and(eq(D.id, deviceId), eq(D.tenantId, id.tenant.id), eq(D.userRef, id.user.ref), isNull(D.revokedAt)))
      .limit(1);
    if (!dev) throw new WingmanError('NOT_FOUND', 'unknown device');
    const vision = {
      model: await deps.models.vision(model),
      baseUrl: deps.llmConfig?.baseUrl ?? '',
      localHosts: deps.llmConfig?.localHosts ?? [],
    };
    const stop = new AbortController();
    const session = runComputerSession(
      { hub, corePool: deps.corePool, clock: deps.clock, policy: deps.policy, vision, confirmations },
      {
        deviceId,
        goal: goal.trim(),
        tenantId: id.tenant.id,
        userRef: id.user.ref,
        roles: id.roles,
        signal: stop.signal,
        ...(apps ? { apps: apps as string[] } : {}),
      },
    );
    // Locality and connection are checked before the stream opens, so they come back as problem responses.
    if (busy.has(deviceId)) throw new WingmanError('LIMIT_EXCEEDED', 'a task is already running on this PC');
    busy.add(deviceId);
    const first = await session.next().catch((e) => {
      busy.delete(deviceId);
      throw e;
    });
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-content-type-options': 'nosniff',
    });
    res.on('close', () => stop.abort());
    let n = 0;
    const write = (ev: { type: string }) =>
      res.write(`id: ${++n}\nevent: cu.${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
    try {
      if (!first.done) write(first.value);
      for await (const ev of session) write(ev);
    } finally {
      busy.delete(deviceId);
      res.end();
    }
  });

  // T5.05: the user's answer to a `cu.confirm` card of their own running session.
  for (const decision of ['approve', 'deny'] as const)
    app.post<{ Params: { id: string } }>(`/runtime/v1/computer/confirmations/:id/${decision}`, async (req) => {
      const id = await deps.identity.resolve(req.headers);
      if (!confirmations.settle(req.params.id, `${id.tenant.id}|${id.user.ref}`, decision === 'approve'))
        throw new WingmanError('NOT_FOUND', 'no pending confirmation; it may have expired or been answered');
      return { status: decision === 'approve' ? 'approved' : 'denied' };
    });
  return confirmations;
}
