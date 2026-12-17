import { ajvMessages, createAjv, WingmanError } from '@wingman/shared';
import Type, { type Static } from 'typebox';

// Who may use which pack, tool and metric (T3.05, docs/contracts/policy-v1.md). Default deny:
// only what some role of the user grants is allowed, and every decision says why.

const TOOL_REF = '^[a-z][a-z0-9-]*(\\.[a-z][a-z0-9-]*)*/([a-z][a-z0-9_]*|\\*)$';
const ROLE = '^[a-z][a-z0-9_.:-]{0,63}$';
const NAME = '^[a-z][a-z0-9_]{0,63}$';

export const PolicySchema = Type.Object(
  {
    policyVersion: Type.String({ pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}\\.[0-9]+$' }),
    roles: Type.Record(
      Type.String({ pattern: ROLE }),
      Type.Object(
        {
          /** `pack/tool`, or `pack/*` for every tool of the pack. */
          tools: Type.Array(Type.String({ pattern: TOOL_REF }), { uniqueItems: true }),
          /** T4.02: write tools this role may run without a confirmation, unless the turn read untrusted content. */
          preapproved: Type.Optional(Type.Array(Type.String({ pattern: TOOL_REF }), { uniqueItems: true })),
          /** T5.04/T5.05: computer-use tier per application name; unlisted apps are `none`. */
          apps: Type.Optional(
            Type.Record(
              Type.String({ pattern: '^[A-Za-z0-9._ -]{1,128}$' }),
              Type.Union([Type.Literal('none'), Type.Literal('view'), Type.Literal('click'), Type.Literal('full')]),
              { additionalProperties: false },
            ),
          ),
          /** Per source id: `"*"` for every metric of its layer, or a list of metric names. */
          metrics: Type.Record(
            Type.String({ pattern: '^[a-z0-9-]{2,40}$' }),
            Type.Union([Type.Literal('*'), Type.Array(Type.String({ pattern: NAME }), { uniqueItems: true })]),
            { additionalProperties: false },
          ),
        },
        { additionalProperties: false },
      ),
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
export type Policy = Static<typeof PolicySchema>;

const check = createAjv().compile(PolicySchema);

/** Parse a policy document (already read from YAML); any problem is CONFIG_INVALID. */
export function parsePolicy(raw: unknown): Policy {
  if (!check(raw))
    throw new WingmanError('CONFIG_INVALID', `policy is invalid: ${ajvMessages(check.errors).join('; ')}`);
  return raw as Policy;
}

/**
 * Every tool and metric the policy names must exist, so a typo is a startup error rather than a
 * silent deny. `metrics` lists each loaded source's metric names; sources not listed are not checked.
 */
export function policyProblems(
  policy: Policy,
  known: { tools: Set<string>; packs: Set<string>; sources: Set<string>; metrics: Map<string, Set<string>> },
): string[] {
  const out: string[] = [];
  for (const [role, r] of Object.entries(policy.roles)) {
    for (const t of [...r.tools, ...(r.preapproved ?? [])]) {
      const [pack, tool] = t.split('/') as [string, string];
      if (tool === '*' ? !known.packs.has(pack) : !known.tools.has(t)) out.push(`role "${role}": unknown tool ${t}`);
    }
    for (const [source, list] of Object.entries(r.metrics)) {
      if (!known.sources.has(source)) out.push(`role "${role}": unknown source ${source}`);
      const names = known.metrics.get(source);
      if (names && list !== '*')
        for (const m of list) if (!names.has(m)) out.push(`role "${role}": unknown metric ${m} on ${source}`);
    }
  }
  return out;
}

export interface Decision {
  allow: boolean;
  /** What was asked: `tool pack/name` or `metrics on <source>`. */
  subject: string;
  /** The role that granted it; null on deny. */
  role: string | null;
  /** One sentence, no values: why it was allowed or denied. */
  reason: string;
  /** On a metric deny, the metrics no role grants. */
  denied?: string[];
}

// Own properties only: a role or source called "constructor" must not reach Object.prototype.
const grantOf = (policy: Policy, role: string) => (Object.hasOwn(policy.roles, role) ? policy.roles[role] : undefined);
const metricsOf = (policy: Policy, role: string, source: string) => {
  const m = grantOf(policy, role)?.metrics;
  return m && Object.hasOwn(m, source) ? m[source] : undefined;
};

const roleList = (roles: string[]) => (roles.length ? roles.map((r) => `"${r}"`).join(', ') : 'none');

/** May any of these roles use this tool of this pack? */
export function decideTool(policy: Policy, roles: string[], pack: string, tool: string): Decision {
  const subject = `tool ${pack}/${tool}`;
  for (const role of roles) {
    const grant = grantOf(policy, role)?.tools.find((t) => t === `${pack}/${tool}` || t === `${pack}/*`);
    if (grant) return { allow: true, subject, role, reason: `role "${role}" grants ${grant}` };
  }
  return {
    allow: false,
    subject,
    role: null,
    reason: `no role of the user (${roleList(roles)}) grants ${pack}/${tool}`,
  };
}

/** Is every metric granted on this source by at least one of these roles? */
export function decideMetrics(policy: Policy, roles: string[], source: string, metrics: string[]): Decision {
  const subject = `metrics on ${source}`;
  if (metrics.length === 0) return { allow: true, subject, role: null, reason: 'no metrics requested' };
  const grantedBy = (m: string) =>
    roles.find((role) => {
      const list = metricsOf(policy, role, source);
      return list === '*' || (list?.includes(m) ?? false);
    });
  const denied = metrics.filter((m) => !grantedBy(m));
  if (denied.length > 0)
    return {
      allow: false,
      subject,
      role: null,
      reason: `no role of the user (${roleList(roles)}) grants ${denied.join(', ')} on ${source}`,
      denied,
    };
  const used = [...new Set(metrics.map((m) => grantedBy(m) as string))];
  return { allow: true, subject, role: used[0] ?? null, reason: `granted by ${roleList(used)} on ${source}` };
}

/** T4.02: is this write tool pre-approved for any of these roles? (The taint rule is applied by the caller.) */
export function isPreapproved(policy: Policy, roles: string[], pack: string, tool: string): boolean {
  return roles.some(
    (r) => grantOf(policy, r)?.preapproved?.some((t) => t === `${pack}/${tool}` || t === `${pack}/*`) ?? false,
  );
}

/** The metric names these roles may use on a source, or '*' for all (for scoping the planner's catalog). */
export function allowedMetricNames(policy: Policy, roles: string[], source: string): '*' | string[] {
  const names = new Set<string>();
  for (const r of roles) {
    const list = metricsOf(policy, r, source);
    if (list === '*') return '*';
    for (const m of list ?? []) names.add(m);
  }
  return [...names].sort();
}

const TIER_ORDER = ['none', 'view', 'click', 'full'] as const;
/** Every app some role may use, with its highest tier (the choices the PC-control screen offers). */
export function appsOf(policy: Policy, roles: string[]): { name: string; tier: (typeof TIER_ORDER)[number] }[] {
  const names = new Set(roles.flatMap((r) => Object.keys(grantOf(policy, r)?.apps ?? {})));
  return [...names]
    .sort()
    .map((name) => ({ name, tier: appTier(policy, roles, name) }))
    .filter((a) => a.tier !== 'none');
}

/** T5.04: the highest computer-use tier any of these roles grants for an application (default `none`). */
export function appTier(policy: Policy, roles: string[], app: string | null): (typeof TIER_ORDER)[number] {
  if (!app) return 'none';
  let best = 0;
  for (const r of roles) {
    const apps = grantOf(policy, r)?.apps;
    const t = apps && Object.hasOwn(apps, app) ? apps[app] : undefined;
    if (t) best = Math.max(best, TIER_ORDER.indexOf(t));
  }
  return TIER_ORDER[best] ?? 'none';
}
