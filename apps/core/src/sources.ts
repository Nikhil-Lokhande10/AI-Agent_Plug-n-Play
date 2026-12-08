import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { type Policy, parsePolicy } from '@wingman/policy';
import { parseLayerShape, type SemanticLayer } from '@wingman/semantic';
import { ajvMessages, createAjv, WingmanError } from '@wingman/shared';
import Type, { type Static } from 'typebox';
import { parse } from 'yaml';

const S = Type.String({ minLength: 1 });
const SourceSchema = Type.Object(
  {
    id: Type.String({ pattern: '^[a-z0-9-]{2,40}$' }),
    name: S,
    dialect: Type.Literal('postgresql'),
    connection: Type.Object({ urlEnv: Type.String({ pattern: '^[A-Z][A-Z0-9_]*$' }) }, { additionalProperties: false }),
    semanticLayer: S,
    fewshot: Type.Union([S, Type.Null()]),
    confidential: Type.Boolean(),
    trial: Type.Boolean(),
    allowRemoteModels: Type.Boolean(),
    limits: Type.Object(
      {
        statementTimeoutMs: Type.Integer({ minimum: 100, maximum: 60_000 }),
        rowCap: Type.Integer({ minimum: 1, maximum: 100_000 }),
        maxCost: Type.Union([Type.Number({ exclusiveMinimum: 0 }), Type.Null()]),
      },
      { additionalProperties: false },
    ),
    retrieval: Type.Object(
      {
        maxMetrics: Type.Integer({ minimum: 1 }),
        maxDimensions: Type.Integer({ minimum: 1 }),
        fullCatalogBelow: Type.Integer({ minimum: 0 }),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
const TenantsSchema = Type.Object(
  {
    tenants: Type.Array(
      Type.Object(
        {
          slug: Type.String({ pattern: '^[a-z][a-z0-9-]{0,62}$' }),
          id: Type.String({ format: 'uuid' }),
          name: S,
          source: S,
          dataTenantKey: Type.Union([S, Type.Null()]),
          locale: S,
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type SourceConfig = Static<typeof SourceSchema> & {
  layer: SemanticLayer;
  layerPath: string;
  fewshotPath: string | null;
};
const Url = Type.String({ pattern: '^https?://' });
const ConnectorFileSchema = Type.Object(
  {
    connectors: Type.Array(
      Type.Object(
        {
          id: Type.String({ pattern: '^[a-z][a-z0-9-]{1,31}$' }),
          name: S,
          authorizeUrl: Url,
          tokenUrl: Url,
          revokeUrl: Type.Union([Url, Type.Null()]),
          clientIdEnv: Type.String({ pattern: '^[A-Z][A-Z0-9_]*$' }),
          clientSecretEnv: Type.Union([Type.String({ pattern: '^[A-Z][A-Z0-9_]*$' }), Type.Null()]),
          scopes: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { minItems: 1, maxItems: 30 }),
          /** Extra sign-in parameters a provider needs (e.g. Google: access_type=offline, prompt=consent). */
          authorizeParams: Type.Optional(
            Type.Object(
              {
                access_type: Type.Optional(Type.Union([Type.Literal('offline'), Type.Literal('online')])),
                prompt: Type.Optional(
                  Type.Union([Type.Literal('consent'), Type.Literal('select_account'), Type.Literal('login')]),
                ),
                include_granted_scopes: Type.Optional(Type.Union([Type.Literal('true'), Type.Literal('false')])),
              },
              { additionalProperties: false },
            ),
          ),
        },
        { additionalProperties: false },
      ),
      { maxItems: 20 },
    ),
  },
  { additionalProperties: false },
);
export type ConnectorFile = Static<typeof ConnectorFileSchema>;
const checkConnectors = createAjv().compile(ConnectorFileSchema);

export type TenantBinding = Static<typeof TenantsSchema>['tenants'][number];

const ajv = createAjv();
const checkSource = ajv.compile(SourceSchema);
const checkTenants = ajv.compile(TenantsSchema);
const KEY = {
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  text: /^.+$/,
  bigint: /^-?\d+$/,
};
const bad = (detail: string): never => {
  throw new WingmanError('CONFIG_INVALID', `TENANCY_BINDING_INVALID: ${detail}`);
};

const yamlFiles = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => /\.ya?ml$/.test(f))
        .map((f) => join(dir, f))
    : [];

/**
 * 11 §4.2–4.3: sources from `<deploy>/sources` and `<deploy>/local/sources`, tenant bindings from
 * `<deploy>/tenants.yaml` merged with `<deploy>/local/tenants.yaml`. Every binding rule is checked here.
 */
export function loadDeployment(
  deployDir: string,
  home: string,
): {
  sources: Map<string, SourceConfig>;
  tenants: TenantBinding[];
  policy: Policy;
  connectors: ConnectorFile['connectors'];
} {
  const path = (p: string) => (isAbsolute(p) ? p : join(home, p));
  const sources = new Map<string, SourceConfig>();
  for (const file of [...yamlFiles(join(deployDir, 'sources')), ...yamlFiles(join(deployDir, 'local', 'sources'))]) {
    const raw: unknown = parse(readFileSync(file, 'utf8'));
    if (!checkSource(raw))
      throw new WingmanError('CONFIG_INVALID', `${file}: ${ajvMessages(checkSource.errors).join('; ')}`);
    const s = raw as Static<typeof SourceSchema>;
    if (sources.has(s.id)) bad(`source "${s.id}" is defined twice`);
    const layerPath = path(s.semanticLayer);
    sources.set(s.id, {
      ...s,
      layerPath,
      layer: parseLayerShape(readFileSync(layerPath, 'utf8')),
      fewshotPath: s.fewshot ? path(s.fewshot) : null,
    });
  }
  const tenants: TenantBinding[] = [];
  for (const file of [join(deployDir, 'tenants.yaml'), join(deployDir, 'local', 'tenants.yaml')]) {
    if (!existsSync(file)) continue;
    const raw: unknown = parse(readFileSync(file, 'utf8'));
    if (!checkTenants(raw))
      throw new WingmanError('CONFIG_INVALID', `${file}: ${ajvMessages(checkTenants.errors).join('; ')}`);
    tenants.push(...(raw as Static<typeof TenantsSchema>).tenants);
  }
  validateBindings(sources, tenants);
  // T3.05: `local/policy.yaml` (git-ignored, for confidential sources) replaces `policy.yaml`. No policy, no start.
  const policyFile = [join(deployDir, 'local', 'policy.yaml'), join(deployDir, 'policy.yaml')].find(existsSync);
  if (!policyFile) bad(`${join(deployDir, 'policy.yaml')} is missing: without a policy every request is denied`);
  const policy = parsePolicy(parse(readFileSync(policyFile as string, 'utf8')));
  // T4.04: `connections.yaml` (or `local/connections.yaml`) lists the OAuth connectors; none by default.
  const connFile = [join(deployDir, 'local', 'connections.yaml'), join(deployDir, 'connections.yaml')].find(existsSync);
  let connectors: ConnectorFile['connectors'] = [];
  if (connFile) {
    const raw: unknown = parse(readFileSync(connFile, 'utf8'));
    if (!checkConnectors(raw)) bad(`${connFile}: ${ajvMessages(checkConnectors.errors).join('; ')}`);
    connectors = (raw as ConnectorFile).connectors;
  }
  return { sources, tenants, policy, connectors };
}

export function validateBindings(sources: Map<string, { layer: SemanticLayer }>, tenants: TenantBinding[]): void {
  const slugs = new Set<string>();
  const ids = new Set<string>();
  const perSource = new Map<string, number>();
  for (const t of tenants) {
    if (slugs.has(t.slug)) bad(`tenant slug "${t.slug}" is used twice`);
    if (ids.has(t.id)) bad(`tenant id "${t.id}" is used twice`);
    slugs.add(t.slug);
    ids.add(t.id);
    const source = sources.get(t.source);
    if (!source) bad(`tenant "${t.slug}" is bound to unknown source "${t.source}"`);
    const tenancy = (source as { layer: SemanticLayer }).layer.tenancy;
    if (tenancy.mode === 'shared_rls') {
      if (t.dataTenantKey === null || !KEY[tenancy.keyType].test(t.dataTenantKey))
        bad(`tenant "${t.slug}" needs a dataTenantKey of type ${tenancy.keyType}`);
    } else if (t.dataTenantKey !== null)
      bad(`tenant "${t.slug}" is on a single-tenant source, so its dataTenantKey must be null`);
    perSource.set(t.source, (perSource.get(t.source) ?? 0) + 1);
    if (tenancy.mode === 'single' && (perSource.get(t.source) ?? 0) > 1)
      bad(`single-tenant source "${t.source}" is bound to more than one tenant`);
    try {
      new Intl.NumberFormat(t.locale);
      if (Intl.NumberFormat.supportedLocalesOf([t.locale]).length === 0) throw new Error('unsupported');
    } catch {
      bad(`tenant "${t.slug}" has an unsupported locale "${t.locale}"`);
    }
  }
}
