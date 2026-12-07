import { appendAudit } from '@wingman/audit';
import { type Assertion, newSessionToken, sessionTokenHash } from '@wingman/identity';
import { type Clock, newId, WingmanError } from '@wingman/shared';
import { and, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import type pg from 'pg';
import type { CoreDb } from '../db/index.js';
import { schema } from '../db/index.js';

export interface Identity {
  /** dataKey is null on a single-tenant source; every tenant reaches exactly one source (11 §4.3). */
  tenant: { id: string; slug: string; dataKey: string | null; sourceId: string; locale: string };
  user: { ref: string };
  /** From the host's assertion (T3.04); the policy engine (T3.05) decides what they allow. */
  roles: string[];
  /** The assertion the session came from, for the audit log; null for the dev resolver. */
  assertionId: string | null;
}

/** Anything that can turn request headers into an identity. */
export interface IdentityResolver {
  resolve(headers: Record<string, string | string[] | undefined>): Promise<Identity>;
}

const SLUG = /^[a-z][a-z0-9-]{0,62}$/;
const USER = /^[A-Za-z0-9._@-]{1,128}$/;
const ROLE = /^[a-z][a-z0-9_.:-]{0,63}$/;
/** The dev resolver's role when X-Dev-Roles is absent; deploy/dev/policy.yaml grants it everything. */
export const DEV_DEFAULT_ROLE = 'member';
const header = (h: Record<string, string | string[] | undefined>, k: string) => {
  const v = h[k];
  return Array.isArray(v) ? v[0] : v;
};

/**
 * 01 §17: reads X-Dev-Tenant / X-Dev-User, and X-Dev-Roles (comma-separated; default `member`). loadConfig refuses to start unless dev mode is on,
 * NODE_ENV is not production and the server binds to loopback.
 */
export class DevIdentityResolver implements IdentityResolver {
  constructor(private readonly db: CoreDb) {}

  async resolve(headers: Record<string, string | string[] | undefined>): Promise<Identity> {
    const slug = header(headers, 'x-dev-tenant');
    const user = header(headers, 'x-dev-user');
    const roles = (header(headers, 'x-dev-roles') ?? DEV_DEFAULT_ROLE).split(',').map((r) => r.trim());
    if (!roles.every((r) => ROLE.test(r))) throw new WingmanError('UNAUTHENTICATED', 'X-Dev-Roles is invalid');
    if (!slug || !user || !USER.test(user))
      throw new WingmanError('UNAUTHENTICATED', 'X-Dev-Tenant and X-Dev-User are required');
    if (!SLUG.test(slug)) throw new WingmanError('TENANT_UNKNOWN', 'unknown tenant');
    const [t] = await this.db.select().from(schema.tenants).where(eq(schema.tenants.slug, slug)).limit(1);
    if (!t) throw new WingmanError('TENANT_UNKNOWN', 'unknown tenant');
    return {
      tenant: { id: t.id, slug: t.slug, dataKey: t.dataTenantKey, sourceId: t.sourceId, locale: t.locale },
      user: { ref: user },
      roles,
      assertionId: null,
    };
  }
}

export const SESSION_IDLE_SECONDS = 15 * 60;
export const SESSION_ABSOLUTE_SECONDS = 8 * 60 * 60;
const BEARER = /^Bearer (\S+)$/;
const expired = () => new WingmanError('UNAUTHENTICATED', 'the session has ended; sign in again');

/** The bearer token of a request, or null. */
export function bearerHash(headers: Record<string, string | string[] | undefined>): string | null {
  const m = BEARER.exec(header(headers, 'authorization') ?? '');
  return m?.[1] ? sessionTokenHash(m[1]) : null;
}

/**
 * T3.04: the identity comes only from an opaque session (`Authorization: Bearer wms_…`). Every other
 * header, including X-Dev-Tenant and X-Dev-User, is ignored. Each request moves the idle deadline.
 */
export class SessionIdentityResolver implements IdentityResolver {
  constructor(
    private readonly db: CoreDb,
    private readonly clock: Clock,
  ) {}

  async resolve(headers: Record<string, string | string[] | undefined>): Promise<Identity> {
    const hash = bearerHash(headers);
    if (!hash) throw new WingmanError('UNAUTHENTICATED', 'a session token is required');
    const now = this.clock.now();
    const idleSince = now.subtract({ seconds: SESSION_IDLE_SECONDS }).toString();
    const S = schema.sessions;
    const [s] = await this.db
      .update(S)
      .set({ lastSeenAt: now.toString() })
      .where(
        and(eq(S.tokenHash, hash), isNull(S.revokedAt), gt(S.expiresAt, now.toString()), gt(S.lastSeenAt, idleSince)),
      )
      .returning();
    if (!s) throw expired();
    const [t] = await this.db.select().from(schema.tenants).where(eq(schema.tenants.id, s.tenantId)).limit(1);
    if (!t) throw expired();
    return {
      tenant: { id: t.id, slug: t.slug, dataKey: t.dataTenantKey, sourceId: t.sourceId, locale: t.locale },
      user: { ref: s.userRef },
      roles: s.roles as string[],
      assertionId: s.assertionId,
    };
  }
}

/** Exchange a verified assertion for a session: single use per (issuer, jti), tenant must be bound. */
export async function createSession(
  deps: { db: CoreDb; corePool: pg.Pool; clock: Clock },
  a: Assertion,
): Promise<{ token: string; expiresAt: string; idleTimeoutSeconds: number }> {
  const { db, clock } = deps;
  const now = clock.now();
  const [t] = await db.select().from(schema.tenants).where(eq(schema.tenants.slug, a.tenant)).limit(1);
  if (!t) throw new WingmanError('TENANT_UNKNOWN', 'unknown tenant');
  const A = schema.assertionIds;
  await db.delete(A).where(lt(A.expiresAt, now.toString()));
  const used = await db
    .insert(A)
    .values({
      issuer: a.issuer,
      jti: a.assertionId,
      // Kept past the assertion's own expiry plus the verifier's clock tolerance.
      expiresAt: sql`to_timestamp(${a.expiresAt + 60})`,
    })
    .onConflictDoNothing()
    .returning({ jti: A.jti });
  if (used.length === 0) throw new WingmanError('UNAUTHENTICATED', 'the identity assertion was already used');
  const { token, hash } = newSessionToken();
  const id = newId();
  const expiresAt = now.add({ seconds: SESSION_ABSOLUTE_SECONDS }).toString();
  await db.insert(schema.sessions).values({
    id,
    tokenHash: hash,
    tenantId: t.id,
    userRef: a.user,
    roles: a.roles,
    assertionId: a.assertionId,
    createdAt: now.toString(),
    lastSeenAt: now.toString(),
    expiresAt,
  });
  await appendAudit(
    deps.corePool,
    {
      tenantId: t.id,
      actor: `user:${a.user}`,
      action: 'session.created',
      runId: null,
      payload: { sessionId: id, assertionId: a.assertionId, roles: a.roles },
    },
    clock,
  );
  return { token, expiresAt, idleTimeoutSeconds: SESSION_IDLE_SECONDS };
}

/** Logout: revoke the caller's own session. */
export async function revokeSession(db: CoreDb, clock: Clock, headers: Record<string, string | string[] | undefined>) {
  const hash = bearerHash(headers);
  if (!hash) throw new WingmanError('UNAUTHENTICATED', 'a session token is required');
  await db
    .update(schema.sessions)
    .set({ revokedAt: clock.now().toString() })
    .where(and(eq(schema.sessions.tokenHash, hash), isNull(schema.sessions.revokedAt)));
}
