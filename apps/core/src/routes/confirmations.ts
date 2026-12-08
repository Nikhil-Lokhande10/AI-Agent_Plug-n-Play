import { appendAudit } from '@wingman/audit';
import { invokeTool } from '@wingman/pack-kit';
import { decideTool } from '@wingman/policy';
import { newId, WingmanError } from '@wingman/shared';
import type { FastifyInstance } from 'fastify';
import { connectorHandle } from '../connections/handle.js';
import type { IdentityResolver } from '../identity/index.js';
import { decideConfirmation } from '../loop/confirmations.js';
import type { LoopDeps } from '../loop/loop.js';

// T4.02: the user's decision on a confirmation card. Approve runs the tool once with exactly the arguments
// that were shown; the policy is checked again at that moment.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function confirmationRoutes(app: FastifyInstance, deps: LoopDeps & { identity: IdentityResolver }) {
  for (const decision of ['approve', 'deny'] as const)
    app.post<{ Params: { id: string } }>(`/runtime/v1/confirmations/:id/${decision}`, async (req) => {
      const identity = await deps.identity.resolve(req.headers);
      if (!UUID.test(req.params.id)) throw new WingmanError('NOT_FOUND', 'unknown confirmation');
      const owner = { tenantId: identity.tenant.id, userRef: identity.user.ref };
      const row = await decideConfirmation(deps.db, deps.clock, req.params.id, owner, decision);
      const record = (action: string, payload: Record<string, unknown>) =>
        appendAudit(
          deps.corePool,
          { tenantId: owner.tenantId, actor: `user:${owner.userRef}`, action, runId: row.runId, payload },
          deps.clock,
        );
      const base = { confirmationId: row.id, pack: row.pack, tool: row.tool, argsDigest: row.argsDigest };
      if (decision === 'deny') {
        await record('confirmation.denied', base);
        return { status: 'denied', blocks: [] };
      }
      const pack = deps.registry.packs.find((p) => p.manifest.id === row.pack);
      if (!pack || !decideTool(deps.policy, identity.roles, row.pack, row.tool).allow)
        throw new WingmanError('FORBIDDEN', 'this tool is no longer allowed');
      const result = await invokeTool(pack, row.tool, row.args, {
        runId: newId(),
        tenant: { id: identity.tenant.id, dataKey: identity.tenant.dataKey },
        user: identity.user,
        locale: identity.tenant.locale,
        clock: deps.clock,
        logger: deps.logger,
        config: pack.config,
        ...(deps.oauth ? { connector: connectorHandle(deps.oauth, pack.manifest, owner) } : {}),
        signal: AbortSignal.timeout(30_000),
      });
      await record('confirmation.approved', { ...base, status: result.status, tainted: row.tainted });
      return { status: result.status, blocks: result.blocks };
    });
}
