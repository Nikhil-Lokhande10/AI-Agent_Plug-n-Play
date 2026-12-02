import { WingmanError } from '@wingman/shared';
import { eq } from 'drizzle-orm';
import type { CoreDb } from '../db/index.js';
import { schema } from '../db/index.js';

export interface Identity {
  /** dataKey is null on a single-tenant source; every tenant reaches exactly one source (11 §4.3). */
  tenant: { id: string; slug: string; dataKey: string | null; sourceId: string; locale: string };
  user: { ref: string };
}

/** Anything that can turn request headers into an identity (the JWT resolver arrives in Milestone 2). */
export interface IdentityResolver {
  resolve(headers: Record<string, string | string[] | undefined>): Promise<Identity>;
}

const SLUG = /^[a-z][a-z0-9-]{0,62}$/;
const USER = /^[A-Za-z0-9._@-]{1,128}$/;
const header = (h: Record<string, string | string[] | undefined>, k: string) => {
  const v = h[k];
  return Array.isArray(v) ? v[0] : v;
};

/**
 * 01 §17: reads X-Dev-Tenant / X-Dev-User. loadConfig refuses to start unless dev mode is on,
 * NODE_ENV is not production and the server binds to loopback.
 */
export class DevIdentityResolver implements IdentityResolver {
  constructor(private readonly db: CoreDb) {}

  async resolve(headers: Record<string, string | string[] | undefined>): Promise<Identity> {
    const slug = header(headers, 'x-dev-tenant');
    const user = header(headers, 'x-dev-user');
    if (!slug || !user || !USER.test(user))
      throw new WingmanError('UNAUTHENTICATED', 'X-Dev-Tenant and X-Dev-User are required');
    if (!SLUG.test(slug)) throw new WingmanError('TENANT_UNKNOWN', 'unknown tenant');
    const [t] = await this.db.select().from(schema.tenants).where(eq(schema.tenants.slug, slug)).limit(1);
    if (!t) throw new WingmanError('TENANT_UNKNOWN', 'unknown tenant');
    return {
      tenant: { id: t.id, slug: t.slug, dataKey: t.dataTenantKey, sourceId: t.sourceId, locale: t.locale },
      user: { ref: user },
    };
  }
}
