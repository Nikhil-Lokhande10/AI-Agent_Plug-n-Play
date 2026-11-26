import type { ChatModel } from '@wingman/llm';
import { problem, toProblem, WingmanError } from '@wingman/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import type { IdentityResolver } from './identity/index.js';
import type { LoopDeps } from './loop/loop.js';
import { devRoutes } from './routes/dev.js';
import { runtimeRoutes } from './routes/runtime.js';

export interface AppDeps extends LoopDeps {
  identity: IdentityResolver;
  devMode: boolean;
  readerRoleOk: boolean;
  llmProbe: () => Promise<'reachable' | 'unreachable' | 'not_checked'>;
}

/** Build the Fastify app without listening, so tests can use inject(). */
export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ bodyLimit: 4096, logger: false, disableRequestLogging: true });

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
    reply
      .code(404)
      .type('application/problem+json')
      .send(problem('INPUT_INVALID', 'not found', 404)),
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
    const dataDb = await ok(() => deps.broker.pool.query('SELECT 1'));
    const llm = await deps.llmProbe();
    const status = !coreDb || !dataDb || !deps.readerRoleOk ? 'down' : llm === 'unreachable' ? 'degraded' : 'ok';
    return {
      status,
      checks: {
        coreDb: coreDb ? 'ok' : 'down',
        dataDb: dataDb ? 'ok' : 'down',
        readerRole: deps.readerRoleOk ? 'ok' : 'unsafe',
        llm,
      },
    };
  });

  runtimeRoutes(app, deps);
  if (deps.devMode) devRoutes(app);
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
