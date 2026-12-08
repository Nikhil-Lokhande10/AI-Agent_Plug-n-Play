import { WingmanError } from '@wingman/shared';
import type { FastifyInstance } from 'fastify';
import { connectedTo, disconnect, finishConnection, type OAuthDeps, startConnection } from '../connections/oauth.js';
import type { IdentityResolver } from '../identity/index.js';

// T4.04 connection routes (docs/contracts/connections-v1.md). The callback is a top-level browser redirect
// from the identity provider: it carries no session, so the single-use state is what binds it to the user.
const PAGE = (msg: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>Wingman</title></head><body><p>${msg}</p></body></html>`;
const ID = /^[a-z][a-z0-9-]{1,31}$/;

export function connectionRoutes(app: FastifyInstance, deps: OAuthDeps & { identity: IdentityResolver }) {
  app.get('/runtime/v1/connections', async (req) => {
    const id = await deps.identity.resolve(req.headers);
    const mine = await connectedTo(deps, { tenantId: id.tenant.id, userRef: id.user.ref });
    return {
      connections: [...deps.connectors.values()].map((c) => ({
        id: c.id,
        name: c.name,
        scopes: c.scopes,
        connected: mine.has(c.id),
      })),
    };
  });

  app.post<{ Params: { id: string } }>('/runtime/v1/connections/:id/start', async (req) => {
    const id = await deps.identity.resolve(req.headers);
    if (!ID.test(req.params.id)) throw new WingmanError('NOT_FOUND', 'unknown connector');
    return startConnection(deps, { tenantId: id.tenant.id, userRef: id.user.ref, connector: req.params.id });
  });

  app.get<{ Params: { id: string }; Querystring: { code?: string; state?: string; error?: string } }>(
    '/runtime/v1/connections/:id/callback',
    async (req, reply) => {
      const send = (status: number, msg: string) =>
        reply
          .code(status)
          .header('content-type', 'text/html; charset=utf-8')
          .header('content-security-policy', "default-src 'none'")
          .header('referrer-policy', 'no-referrer')
          .header('cache-control', 'no-store')
          .send(PAGE(msg));
      const { code, state } = req.query;
      if (!ID.test(req.params.id) || typeof code !== 'string' || typeof state !== 'string' || code.length > 2048)
        return send(400, 'The sign-in did not complete. Close this window and try again.');
      try {
        await finishConnection(deps, req.params.id, code, state);
        return send(200, 'Connected. You can close this window.');
      } catch {
        return send(400, 'The sign-in did not complete. Close this window and try again.');
      }
    },
  );

  app.delete<{ Params: { id: string } }>('/runtime/v1/connections/:id', async (req, reply) => {
    const id = await deps.identity.resolve(req.headers);
    if (!ID.test(req.params.id)) throw new WingmanError('NOT_FOUND', 'unknown connector');
    await disconnect(deps, { tenantId: id.tenant.id, userRef: id.user.ref, connector: req.params.id });
    return reply.code(204).send();
  });
}
