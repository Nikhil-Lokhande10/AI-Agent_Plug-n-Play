import websocket from '@fastify/websocket';
import type { Assertion } from '@wingman/identity';
import type { ChatModel } from '@wingman/llm';
import { MAX_FRAME_BYTES, problem, toProblem, WingmanError } from '@wingman/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import type { IdentityResolver } from './identity/index.js';
import type { LoopDeps } from './loop/loop.js';
import type { ModelCatalog } from './models.js';
import { adminRoutes } from './routes/admin.js';
import { computerRoutes } from './routes/computer.js';
import { confirmationRoutes } from './routes/confirmations.js';
import { connectionRoutes } from './routes/connections.js';
import { devRoutes } from './routes/dev.js';
import { DeviceHub, deviceRoutes } from './routes/devices.js';
import { runtimeRoutes } from './routes/runtime.js';
import { sessionRoutes } from './routes/sessions.js';
import { type UiOptions, uiRoutes } from './routes/ui.js';
import type { TenantBinding } from './sources.js';

export interface AppDeps extends LoopDeps {
  identity: IdentityResolver;
  /** T5.02: live device channels, set by buildApp. */
  devices?: DeviceHub;
  /** The models users may pick (chat and computer use). */
  models: ModelCatalog;
  cuConfirmations?: import('./computer/session.js').CuConfirmations;
  /** Set when production identity is configured (T3.04): enables the session routes. */
  verifyAssertion?: (token: string) => Promise<Assertion>;
  devMode: boolean;
  /** Built chat app and console (served when their dist folders exist). */
  ui?: UiOptions;
  tenants?: TenantBinding[];
  llmProbe: () => Promise<'reachable' | 'unreachable' | 'not_checked'>;
}

/** Build the Fastify app without listening, so tests can use inject(). */
export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ bodyLimit: 4096, logger: false });

  app.setErrorHandler((err, _req, reply) => {
    const e = err as { code?: string; statusCode?: number; validation?: unknown };
    let p = toProblem(err);
    if (e.code === 'FST_ERR_CTP_BODY_TOO_LARGE')
      p = problem('INPUT_INVALID', 'the request body is larger than 4 KB', 413);
    else if (
      e.code?.startsWith('FST_ERR_CTP') ||
      e.validation ||
      (e.statusCode === 400 && !(err instanceof WingmanError))
    )
      p = problem('INPUT_INVALID', 'the request body is not valid JSON', 400);
    if (p.status >= 500) deps.logger.error({ code: p.code }, 'error');
    return reply.code(p.status).type('application/problem+json').send(p);
  });
  app.setNotFoundHandler((_req, reply) =>
    reply.code(404).type('application/problem+json').send(problem('NOT_FOUND', 'not found')),
  );
  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
  });

  app.get('/health', async () => {
    const ok = async (fn: () => Promise<unknown>) =>
      fn().then(
        () => true,
        () => false,
      );
    const coreDb = await ok(() => deps.corePool.query('SELECT 1'));
    const sources: Record<string, { status: string; layerVersion: string | null }> = {};
    for (const [id, s] of deps.sources) {
      const up = s.status !== 'down' && (await ok(() => s.broker.pool.query('SELECT 1')));
      sources[id] = { status: up ? s.status : 'down', layerVersion: s.loaded?.layer.version ?? null };
    }
    const llm = await deps.llmProbe();
    const anySourceDown = Object.values(sources).some((x) => x.status !== 'ok');
    const status = !coreDb ? 'down' : anySourceDown || llm === 'unreachable' ? 'degraded' : 'ok';
    return { status, checks: { coreDb: coreDb ? 'ok' : 'down', sources, llm } };
  });

  runtimeRoutes(app, deps);
  adminRoutes(app, deps);
  const hub = new DeviceHub();
  deps.devices = hub;
  app.register(websocket, { options: { maxPayload: MAX_FRAME_BYTES } });
  app.register(async (scoped) => deviceRoutes(scoped, deps, hub));
  deps.cuConfirmations = computerRoutes(app, deps, hub); // reads deps at request time (policy, vision)
  confirmationRoutes(app, deps);
  if (deps.oauth) connectionRoutes(app, { ...deps.oauth, identity: deps.identity });
  if (deps.verifyAssertion) sessionRoutes(app, { ...deps, verify: deps.verifyAssertion });
  if (deps.devMode) devRoutes(app, deps);
  uiRoutes(app, deps.ui ?? { embedOrigins: [], mapOrigin: null });
  return app;
}

/** Ollama answers GET /api/tags; other providers are not probed in Milestone 1. */
export function llmProbe(model: ChatModel, baseUrl: string) {
  return async () => {
    if (model.provider !== 'ollama') return 'not_checked' as const;
    try {
      const r = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/tags`, { signal: AbortSignal.timeout(2000) });
      return r.ok ? ('reachable' as const) : ('unreachable' as const);
    } catch {
      return 'unreachable' as const;
    }
  };
}
