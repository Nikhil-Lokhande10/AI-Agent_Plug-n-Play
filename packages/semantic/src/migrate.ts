import { sha256 } from '@wingman/shared';
import canonicalize from 'canonicalize';
import { parse, stringify } from 'yaml';
import { SemanticLoadError } from './load.js';
import type { SemanticLayer } from './types.js';

type V1 = Record<string, any>;
const title = (s: string) => s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** 11 §2.6: a deterministic v1 → v2 conversion. Every item comes out approved; the layer itself is a draft. */
export function migrateV1(text: string, opts: { fiscalStart?: number; id?: string } = {}): string {
  const v1 = parse(text) as V1;
  if (v1?.schemaVersion === 2)
    throw new SemanticLoadError([
      {
        code: 'SCHEMA_VERSION',
        path: '/schemaVersion',
        message: 'this layer is already schema v2; nothing to migrate',
      },
    ]);
  const tenant = v1.tenant as { setting: string; type: string } | undefined;
  const entities = Object.fromEntries(
    Object.entries(v1.entities as Record<string, V1>).map(([name, e]) => [
      name,
      {
        table: { schema: e.schema, name: e.table },
        alias: e.alias,
        label: title(name),
        description: '',
        primaryKey: [e.primaryKey],
        tenantScope: tenant ? (e.tenantColumn ? 'tenant' : 'global') : null,
        tenantColumn: e.tenantColumn ?? null,
        baseFilters: [],
        time: e.time ?? null,
        status: 'approved',
      },
    ]),
  );
  const joins = (v1.joins as V1[]).map((j) => ({
    name: `${j.from}_${j.to}`,
    from: j.from,
    to: j.to,
    on: [{ fromColumn: j.fromColumn, toColumn: j.toColumn }],
    kind: j.kind,
    nullable: j.nullable,
    verifyUnique: false,
    status: 'approved',
  }));
  const approved = (r: Record<string, V1>) =>
    Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { ...v, status: 'approved' }]));
  const v2 = {
    schemaVersion: 2,
    id: opts.id ?? 'migrated',
    version: v1.version,
    label: opts.id ?? 'Migrated layer',
    description: '',
    dialect: v1.dialect,
    status: 'draft',
    approvedBy: null,
    approvedAt: null,
    contentHash: null,
    calendar: {
      timezone: v1.timezone,
      weekStart: v1.weekStart,
      fiscalYearStartMonth: opts.fiscalStart ?? 1,
      fiscalYearLabel: 'start_end',
    },
    tenancy: tenant ? { mode: 'shared_rls', setting: tenant.setting, keyType: tenant.type } : { mode: 'single' },
    entities,
    joins,
    metrics: approved(v1.metrics),
    dimensions: approved(v1.dimensions),
    examples: [],
  };
  return stringify(v2, { lineWidth: 0 });
}

const STAMPS = ['status', 'approvedBy', 'approvedAt', 'contentHash'] as const;

/** sha256 of the canonical layer without the four whole-layer stamp fields (11 §2.1). */
export function layerContentHash(layer: SemanticLayer): string {
  const copy: Record<string, unknown> = { ...layer };
  for (const k of STAMPS) delete copy[k];
  return sha256(canonicalize(copy) as string);
}

/**
 * 12 §2.7 `layer approve`: stamp the layer approved. `all` approves every item (the human's explicit choice);
 * otherwise every item must already be approved. The version is bumped when the content changed since the last approval.
 */
export function approveLayer(
  layer: SemanticLayer,
  opts: { by: string; at: string; all?: boolean; today: string },
): SemanticLayer {
  const out = structuredClone(layer);
  if (opts.all) {
    for (const kind of ['entities', 'metrics', 'dimensions'] as const)
      for (const item of Object.values(out[kind] as Record<string, { status: string }>)) item.status = 'approved';
    for (const j of out.joins) j.status = 'approved';
  }
  const before = layer.contentHash;
  if (before !== null && before !== layerContentHash(out)) out.version = bumpVersion(layer.version, opts.today);
  out.status = 'approved';
  out.approvedBy = opts.by;
  out.approvedAt = opts.at;
  out.contentHash = layerContentHash(out);
  return out;
}

/** YYYY-MM-DD.n: same day → n + 1, new day → .1. */
export function bumpVersion(version: string, today: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})\.(\d+)$/.exec(version);
  return m && m[1] === today ? `${today}.${Number(m[2]) + 1}` : `${today}.1`;
}
