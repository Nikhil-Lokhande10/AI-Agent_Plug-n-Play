import { type Assertion, AssertionRejected } from '@wingman/identity';
import { ajvMessages, CreateSessionBodySchema, createAjv, WingmanError } from '@wingman/shared';
import type { FastifyInstance } from 'fastify';
import type { CoreDb } from '../db/index.js';
import { createSession, revokeSession } from '../identity/index.js';
import type { LoopDeps } from '../loop/loop.js';

const checkBody = createAjv().compile(CreateSessionBodySchema);

/** T3.04: exchange a host assertion for a runtime session; revoke it (docs/contracts/identity-v1.md). */
export function sessionRoutes(
  app: FastifyInstance,
  deps: Pick<LoopDeps, 'corePool' | 'clock' | 'logger'> & {
    db: CoreDb;
    verify: (token: string) => Promise<Assertion>;
  },
) {
  app.post('/runtime/v1/sessions', async (req, reply) => {
    if (!checkBody(req.body))
      throw new WingmanError('INPUT_INVALID', ajvMessages(checkBody.errors).slice(0, 5).join('; '));
    let assertion: Assertion;
    try {
      assertion = await deps.verify((req.body as { assertion: string }).assertion);
    } catch (e) {
      // The reason is a short code (e.g. ERR_JWT_EXPIRED); never the token or its claims.
      if (e instanceof AssertionRejected) deps.logger.warn({ reason: e.reason }, 'assertion.rejected');
      throw e;
    }
    return reply.code(201).send(await createSession(deps, assertion));
  });

  app.delete('/runtime/v1/sessions/current', async (req, reply) => {
    await revokeSession(deps.db, deps.clock, req.headers);
    return reply.code(204).send();
  });
}
