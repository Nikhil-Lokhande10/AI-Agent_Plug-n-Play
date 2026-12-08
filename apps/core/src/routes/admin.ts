import { appendAudit } from '@wingman/audit';
import { WingmanError } from '@wingman/shared';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { schema } from '../db/index.js';
import type { Identity, IdentityResolver } from '../identity/index.js';
import type { LoopDeps } from '../loop/loop.js';

// T3.11 review queue for the admin console (T3.13): pending plans to approve or reject, and user feedback.
// Only role `admin`, and only within the admin's own tenant.
export const ADMIN_ROLE = 'admin';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const P = schema.planCache;

export function adminRoutes(app: FastifyInstance, deps: LoopDeps & { identity: IdentityResolver }) {
  const admin = async (headers: Record<string, string | string[] | undefined>): Promise<Identity> => {
    const id = await deps.identity.resolve(headers);
    if (!id.roles.includes(ADMIN_ROLE)) throw new WingmanError('FORBIDDEN', 'this needs the admin role');
    return id;
  };

  app.get<{ Querystring: { status?: string } }>('/admin/v1/plans', async (req) => {
    const id = await admin(req.headers);
    const status = req.query.status ?? 'pending';
    if (!['pending', 'approved', 'rejected'].includes(status))
      throw new WingmanError('INPUT_INVALID', 'unknown status');
    const rows = await deps.db
      .select()
      .from(P)
      .where(and(eq(P.tenantId, id.tenant.id), eq(P.status, status)))
      .orderBy(desc(P.createdAt))
      .limit(200);
    return {
      plans: rows.map((r) => ({
        id: r.id,
        question: r.question,
        status: r.status,
        sourceId: r.sourceId,
        layerVersion: r.layerVersion,
        policyVersion: r.policyVersion,
        plannerOutput: r.plannerOutput,
        hits: r.hits,
        fromRun: r.fromRun,
      })),
    };
  });

  for (const decision of ['approve', 'reject'] as const)
    app.post<{ Params: { id: string } }>(`/admin/v1/plans/:id/${decision}`, async (req, reply) => {
      const id = await admin(req.headers);
      if (!UUID.test(req.params.id)) throw new WingmanError('NOT_FOUND', 'unknown plan');
      const [row] = await deps.db
        .update(P)
        .set({
          status: decision === 'approve' ? 'approved' : 'rejected',
          decidedAt: deps.clock.now().toString(),
          decidedBy: id.user.ref,
        })
        .where(and(eq(P.id, req.params.id), eq(P.tenantId, id.tenant.id)))
        .returning({ id: P.id, cacheKey: P.cacheKey });
      if (!row) throw new WingmanError('NOT_FOUND', 'unknown plan');
      await appendAudit(
        deps.corePool,
        {
          tenantId: id.tenant.id,
          actor: `user:${id.user.ref}`,
          action: decision === 'approve' ? 'plan.approved' : 'plan.rejected',
          runId: null,
          payload: { planId: row.id, cacheKey: row.cacheKey },
        },
        deps.clock,
      );
      return reply.code(204).send();
    });

  app.get('/admin/v1/feedback', async (req) => {
    const id = await admin(req.headers);
    const F = schema.runFeedback;
    const R = schema.runs;
    const rows = await deps.db
      .select({
        runId: R.id,
        question: R.questionText,
        outcome: R.outcome,
        rating: F.rating,
        comment: F.comment,
        at: F.updatedAt,
      })
      .from(F)
      .innerJoin(R, eq(R.id, F.runId))
      .where(and(eq(F.tenantId, id.tenant.id), isNotNull(F.rating)))
      .orderBy(desc(F.updatedAt))
      .limit(200);
    return { feedback: rows };
  });
}
