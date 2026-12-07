import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { Broker } from '@wingman/broker';
import {
  compileVerifyUnique,
  type LoadedLayer,
  layerSchemas,
  layerTables,
  loadSemanticLayer,
  parseLayerShape,
  type SemanticLayer,
  type Tenancy,
} from '@wingman/semantic';
import { type Catalog, type Clock, CORE_VERSION, systemClock, WingmanError } from '@wingman/shared';
import pg from 'pg';
import { stringify } from 'yaml';
import { lintLayer } from './lint.js';
import { isTextType, VALUE_PATTERNS } from './patterns.js';
import type {
  ColumnProfile,
  DatabaseProfile,
  ExcludedRelation,
  IntrospectedCatalog,
  IntrospectedColumn,
  IntrospectedFk,
  IntrospectedIndex,
  IntrospectedPolicy,
  IntrospectedTable,
  LintResult,
  SourceAddOptions,
  SourceCheckResult,
  TableProfile,
} from './types.js';

const IDENT = /^[A-Za-z_][A-Za-z0-9_$]*$/;
const FRAMEWORK_EXCLUDES = [
  '*migration*',
  'schema_version*',
  'flyway_*',
  'liquibase*',
  'knex_*',
  '__drizzle*',
  'django_*',
  'auth_*',
  '*_session*',
];
const AUDIT_EXCLUDES = ['*_audit', '*_log', '*_logs', '*_history'];

const quoteIdent = (name: string): string => {
  if (!IDENT.test(name)) throw new WingmanError('INPUT_INVALID', `invalid SQL identifier: ${name}`);
  return `"${name.replace(/"/g, '""')}"`;
};
/** Safe double-quoting for introspection/profiling of legacy views (e.g. "zip code"). */
const quoteRawIdent = (name: string): string => {
  if (!name || name.includes('\0')) throw new WingmanError('INPUT_INVALID', 'invalid column identifier');
  return `"${name.replace(/"/g, '""')}"`;
};
const quoteTable = (schema: string, table: string): string => `${quoteIdent(schema)}.${quoteIdent(table)}`;

function globToRegex(pattern: string): RegExp {
  const esc = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${esc}$`, 'i');
}

function matchesAny(globs: string[], schema: string, name: string): boolean {
  const full = `${schema}.${name}`;
  return globs.some((g) => {
    const re = globToRegex(g);
    return g.includes('.') ? re.test(full) : re.test(name);
  });
}

export function sourceConfigPath(deployDir: string, id: string, confidential: boolean): string {
  return confidential ? join(deployDir, 'local', 'sources', `${id}.yaml`) : join(deployDir, 'sources', `${id}.yaml`);
}

export function layerOutputPath(deployDir: string, id: string, confidential: boolean, draft: boolean): string {
  const file = draft ? `${id}.draft.yaml` : `${id}.yaml`;
  return confidential ? join(deployDir, 'local', 'semantic', file) : join(deployDir, 'semantic', file);
}

/** 12 §2.1: write a source config YAML without ever recording a connection URL. */
export function addSourceConfig(opts: SourceAddOptions): { path: string; yamlText: string } {
  if (!/^[a-z0-9-]{2,40}$/.test(opts.id))
    throw new WingmanError('CONFIG_INVALID', `source id "${opts.id}" must match ^[a-z0-9-]{2,40}$`);
  if (!/^[A-Z][A-Z0-9_]*$/.test(opts.urlEnv))
    throw new WingmanError('CONFIG_INVALID', `urlEnv "${opts.urlEnv}" must match ^[A-Z][A-Z0-9_]*$`);
  const confidential = Boolean(opts.confidential);
  const target = sourceConfigPath(opts.deployDir, opts.id, confidential);
  const layerRel = relative(opts.home, layerOutputPath(opts.deployDir, opts.id, confidential, false)).replace(
    /\\/g,
    '/',
  );
  const doc = {
    id: opts.id,
    name: opts.name ?? opts.id,
    dialect: opts.dialect,
    connection: { urlEnv: opts.urlEnv },
    semanticLayer: layerRel,
    fewshot: null,
    confidential,
    trial: Boolean(opts.trial),
    allowRemoteModels: false,
    limits: { statementTimeoutMs: 5000, rowCap: 1000, maxCost: null },
    retrieval: { maxMetrics: 15, maxDimensions: 15, fullCatalogBelow: 40 },
  };
  const header =
    '# Data source (docs/build/11 §4.2). Connection URL is read from connection.urlEnv, never stored here.\n';
  const yamlText = header + stringify(doc, { lineWidth: 0 });
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, yamlText, 'utf8');
  return { path: target, yamlText };
}

/** Connection-only check used by `wingman source add` before a layer exists. */
export async function checkConnection(url: string): Promise<{ ok: boolean; error?: string }> {
  const client = new pg.Client({ connectionString: url, application_name: 'wingman-source-check' });
  try {
    await client.connect();
    await client.query('SELECT 1');
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  } finally {
    await client.end().catch(() => undefined);
  }
}

export interface IntrospectOptions {
  include?: string[];
  exclude?: string[];
}

/**
 * 12 §2.2: metadata-only introspection of PostgreSQL catalogs.
 * Never reads table rows and never reads RLS policy expressions.
 */
export async function introspectDatabase(pool: pg.Pool, opts: IntrospectOptions = {}): Promise<IntrospectedCatalog> {
  const c = await pool.connect();
  try {
    const serverVersion = String(
      (await c.query<{ v: string }>("SELECT current_setting('server_version') AS v")).rows[0]?.v ?? '',
    );
    const timezone = String(
      (await c.query<{ tz: string }>("SELECT current_setting('TimeZone') AS tz")).rows[0]?.tz ?? 'UTC',
    );
    const exts = (await c.query<{ extname: string }>('SELECT extname FROM pg_extension ORDER BY 1')).rows.map(
      (r) => r.extname,
    );

    const schemasRes = await c.query<{ nspname: string }>(`
      SELECT n.nspname
      FROM pg_namespace n
      WHERE n.nspname <> 'information_schema'
        AND n.nspname NOT LIKE 'pg_%'
        AND n.nspname NOT IN ('topology', 'tiger', 'tiger_data')
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d
          WHERE d.classid = 'pg_namespace'::regclass
            AND d.objid = n.oid
            AND d.deptype = 'e'
        )
      ORDER BY 1
    `);
    const schemas = schemasRes.rows.map((r) => r.nspname);

    const relRes = await c.query<{
      oid: number;
      schema: string;
      name: string;
      kind: 'r' | 'p' | 'v' | 'm' | 'f';
      owner: string;
      rls_enabled: boolean;
      rls_forced: boolean;
      reloptions: string[];
      relispartition: boolean;
      tuples_estimate: number;
      comment: string | null;
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
    }>(
      `
      SELECT c.oid::int AS oid,
             n.nspname AS schema,
             c.relname AS name,
             c.relkind::text AS kind,
             pg_get_userbyid(c.relowner) AS owner,
             c.relrowsecurity AS rls_enabled,
             c.relforcerowsecurity AS rls_forced,
             COALESCE(c.reloptions, '{}') AS reloptions,
             c.relispartition AS relispartition,
             GREATEST(c.reltuples, 0)::float8 AS tuples_estimate,
             obj_description(c.oid, 'pg_class') AS comment,
             has_table_privilege(current_user, c.oid, 'SELECT') AS can_select,
             has_table_privilege(current_user, c.oid, 'INSERT') AS can_insert,
             has_table_privilege(current_user, c.oid, 'UPDATE') AS can_update,
             has_table_privilege(current_user, c.oid, 'DELETE') AS can_delete
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ANY($1)
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      ORDER BY 2, 3
    `,
      [schemas],
    );

    const inheritRes = await c.query<{
      child_schema: string;
      child_name: string;
      parent_schema: string;
      parent_name: string;
    }>(
      `
      SELECT cn.nspname AS child_schema, cc.relname AS child_name,
             pn.nspname AS parent_schema, pc.relname AS parent_name
      FROM pg_inherits i
      JOIN pg_class cc ON cc.oid = i.inhrelid
      JOIN pg_namespace cn ON cn.oid = cc.relnamespace
      JOIN pg_class pc ON pc.oid = i.inhparent
      JOIN pg_namespace pn ON pn.oid = pc.relnamespace
      WHERE cn.nspname = ANY($1) OR pn.nspname = ANY($1)
      ORDER BY 1, 2
    `,
      [schemas],
    );
    const parentByChild = new Map<string, { schema: string; name: string }>();
    const childrenByParent = new Map<string, { schema: string; name: string }[]>();
    for (const row of inheritRes.rows) {
      const ck = `${row.child_schema}.${row.child_name}`;
      const pk = `${row.parent_schema}.${row.parent_name}`;
      parentByChild.set(ck, { schema: row.parent_schema, name: row.parent_name });
      childrenByParent.set(pk, [
        ...(childrenByParent.get(pk) ?? []),
        { schema: row.child_schema, name: row.child_name },
      ]);
    }

    const colRes = await c.query<{
      schema: string;
      table_name: string;
      name: string;
      sql_type: string;
      data_type: string;
      typmod: number;
      nullable: boolean;
      default_expr: string | null;
      comment: string | null;
      enum_labels: string[] | null;
    }>(
      `
      SELECT n.nspname AS schema,
             c.relname AS table_name,
             a.attname AS name,
             format_type(a.atttypid, a.atttypmod) AS sql_type,
             COALESCE(
               CASE
                 WHEN ic.data_type = 'USER-DEFINED' AND t.typtype = 'e' THEN 'enum'
                 WHEN ic.data_type IS NOT NULL THEN ic.data_type
                 WHEN t.typtype = 'e' THEN 'enum'
                 WHEN t.typcategory = 'A' THEN 'ARRAY'
                 ELSE format_type(a.atttypid, -1)
               END,
               'USER-DEFINED'
             ) AS data_type,
             a.atttypmod::int AS typmod,
             NOT a.attnotnull AS nullable,
             pg_get_expr(ad.adbin, ad.adrelid) AS default_expr,
             col_description(c.oid, a.attnum) AS comment,
             CASE
               WHEN t.typtype = 'e' THEN (
                 SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder)
                 FROM pg_enum e WHERE e.enumtypid = t.oid
               )
               ELSE NULL
             END AS enum_labels
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_type t ON t.oid = a.atttypid
      LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
      LEFT JOIN information_schema.columns ic
        ON ic.table_schema = n.nspname AND ic.table_name = c.relname AND ic.column_name = a.attname
      WHERE n.nspname = ANY($1)
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY 1, 2, a.attnum
    `,
      [schemas],
    );

    const conRes = await c.query<{
      schema: string;
      table_name: string;
      conname: string;
      contype: 'p' | 'u' | 'f';
      cols: string[];
      to_schema: string | null;
      to_table: string | null;
      to_cols: string[] | null;
    }>(
      `
      SELECT n.nspname AS schema,
             c.relname AS table_name,
             con.conname,
             con.contype::text AS contype,
             (
               SELECT array_agg(a.attname::text ORDER BY k.ord)
               FROM unnest(con.conkey) WITH ORDINALITY k(attnum, ord)
               JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
             ) AS cols,
             rn.nspname AS to_schema,
             rc.relname AS to_table,
             CASE
               WHEN con.contype = 'f' THEN (
                 SELECT array_agg(fa.attname::text ORDER BY fk.ord)
                 FROM unnest(con.confkey) WITH ORDINALITY fk(attnum, ord)
                 JOIN pg_attribute fa ON fa.attrelid = con.confrelid AND fa.attnum = fk.attnum
               )
               ELSE NULL
             END AS to_cols
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_class rc ON rc.oid = con.confrelid
      LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace
      WHERE n.nspname = ANY($1)
        AND con.contype IN ('p', 'u', 'f')
      ORDER BY 1, 2, 4, 3
    `,
      [schemas],
    );

    const idxRes = await c.query<{
      schema: string;
      table_name: string;
      index_name: string;
      unique: boolean;
      primary: boolean;
      cols: string[];
    }>(
      `
      SELECT n.nspname AS schema,
             c.relname AS table_name,
             ic.relname AS index_name,
             i.indisunique AS unique,
             i.indisprimary AS primary,
             COALESCE((
               SELECT array_agg(a.attname::text ORDER BY k.ord)
               FROM unnest(i.indkey) WITH ORDINALITY k(attnum, ord)
               JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
             ), '{}') AS cols
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indrelid
      JOIN pg_class ic ON ic.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ANY($1)
      ORDER BY 1, 2, 3
    `,
      [schemas],
    );

    // 12 §2.2: policy name and command ONLY — never policy expressions (polqual/polwithcheck).
    const polRes = await c.query<{
      schema: string;
      table_name: string;
      polname: string;
      command: 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE' | 'ALL';
    }>(
      `
      SELECT n.nspname AS schema,
             c.relname AS table_name,
             p.polname,
             CASE p.polcmd
               WHEN 'r' THEN 'SELECT'
               WHEN 'a' THEN 'INSERT'
               WHEN 'w' THEN 'UPDATE'
               WHEN 'd' THEN 'DELETE'
               ELSE 'ALL'
             END AS command
      FROM pg_policy p
      JOIN pg_class c ON c.oid = p.polrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ANY($1)
      ORDER BY 1, 2, 3
    `,
      [schemas],
    );

    const includeGlobs = opts.include ?? [];
    const excludeGlobs = opts.exclude ?? [];
    const colsByRel = new Map<string, IntrospectedColumn[]>();
    for (const r of colRes.rows) {
      const k = `${r.schema}.${r.table_name}`;
      colsByRel.set(k, [
        ...(colsByRel.get(k) ?? []),
        {
          name: r.name,
          sqlType: r.sql_type,
          dataType: r.data_type,
          typmod: r.typmod,
          nullable: r.nullable,
          defaultExpr: r.default_expr,
          comment: r.comment,
          enumLabels: r.enum_labels,
        },
      ]);
    }

    const pks = new Map<string, string[]>();
    const uniques = new Map<string, string[][]>();
    const fks = new Map<string, IntrospectedFk[]>();
    for (const r of conRes.rows) {
      const k = `${r.schema}.${r.table_name}`;
      if (r.contype === 'p') pks.set(k, r.cols ?? []);
      if (r.contype === 'u' || r.contype === 'p') uniques.set(k, [...(uniques.get(k) ?? []), r.cols ?? []]);
      if (r.contype === 'f' && r.to_schema && r.to_table && r.to_cols) {
        const colMap = colsByRel.get(k) ?? [];
        const pairs = (r.cols ?? []).map((fc, i) => ({
          fromColumn: fc,
          toSchema: r.to_schema!,
          toTable: r.to_table!,
          toColumn: r.to_cols![i]!,
        }));
        const nullable = pairs.some((p) => colMap.find((col) => col.name === p.fromColumn)?.nullable ?? false);
        fks.set(k, [...(fks.get(k) ?? []), { name: r.conname, columns: pairs, nullable }]);
      }
    }

    const idxByRel = new Map<string, IntrospectedIndex[]>();
    for (const r of idxRes.rows) {
      const k = `${r.schema}.${r.table_name}`;
      idxByRel.set(k, [
        ...(idxByRel.get(k) ?? []),
        { name: r.index_name, columns: r.cols, unique: r.unique, primary: r.primary },
      ]);
    }

    const polByRel = new Map<string, IntrospectedPolicy[]>();
    for (const r of polRes.rows) {
      const k = `${r.schema}.${r.table_name}`;
      polByRel.set(k, [...(polByRel.get(k) ?? []), { name: r.polname, command: r.command }]);
    }

    const tables: IntrospectedTable[] = [];
    const excluded: ExcludedRelation[] = [];

    for (const rel of relRes.rows) {
      const k = `${rel.schema}.${rel.name}`;
      if (!IDENT.test(rel.schema) || !IDENT.test(rel.name)) {
        excluded.push({
          schema: rel.schema,
          name: rel.name,
          kind: rel.kind,
          reason: 'non-standard SQL identifier (wrap in a view)',
        });
        continue;
      }
      const forcedInclude = includeGlobs.length > 0 && matchesAny(includeGlobs, rel.schema, rel.name);
      if (excludeGlobs.length > 0 && matchesAny(excludeGlobs, rel.schema, rel.name) && !forcedInclude) {
        excluded.push({ schema: rel.schema, name: rel.name, kind: rel.kind, reason: 'excluded by --exclude' });
        continue;
      }
      if (!forcedInclude) {
        if (rel.relispartition) {
          excluded.push({
            schema: rel.schema,
            name: rel.name,
            kind: rel.kind,
            reason: 'partition (parent stands in)',
          });
          continue;
        }
        if (matchesAny(FRAMEWORK_EXCLUDES, rel.schema, rel.name)) {
          excluded.push({ schema: rel.schema, name: rel.name, kind: rel.kind, reason: 'framework table' });
          continue;
        }
        if (matchesAny(AUDIT_EXCLUDES, rel.schema, rel.name)) {
          excluded.push({
            schema: rel.schema,
            name: rel.name,
            kind: rel.kind,
            reason: 'excluded, may include (--include)',
          });
          continue;
        }
      }

      tables.push({
        schema: rel.schema,
        name: rel.name,
        kind: rel.kind,
        owner: rel.owner,
        rlsEnabled: rel.rls_enabled,
        rlsForced: rel.rls_forced,
        reloptions: rel.reloptions,
        partitionParent: parentByChild.get(k) ?? null,
        partitionChildren: childrenByParent.get(k) ?? [],
        comment: rel.comment,
        tuplesEstimate: rel.tuples_estimate,
        columns: colsByRel.get(k) ?? [],
        primaryKey: pks.get(k) ?? [],
        uniqueKeys: uniques.get(k) ?? [],
        foreignKeys: fks.get(k) ?? [],
        indexes: idxByRel.get(k) ?? [],
        policies: polByRel.get(k) ?? [],
        privileges: {
          select: rel.can_select,
          insert: rel.can_insert,
          update: rel.can_update,
          delete: rel.can_delete,
        },
      });
    }

    return {
      version: 1,
      server: { version: serverVersion },
      database: { timezone, extensions: exts },
      schemas,
      tables,
      excluded,
    };
  } finally {
    c.release();
  }
}

export interface ProfileOptions {
  tenancy?: Tenancy;
  tenantKey?: string | null;
  sampleLimit?: number;
}

const MIN_MAX_TYPES = new Set([
  'smallint',
  'integer',
  'bigint',
  'numeric',
  'real',
  'double precision',
  'date',
  'timestamp with time zone',
  'timestamp without time zone',
]);

/**
 * 12 §2.3: profile column statistics inside READ ONLY (with tenant setting for shared_rls).
 * Never queries `pg_stats` and never stores raw column values.
 */
export async function profileDatabase(
  pool: pg.Pool,
  catalog: IntrospectedCatalog,
  opts: ProfileOptions = {},
): Promise<DatabaseProfile> {
  const mode = opts.tenancy?.mode ?? 'single';
  if (mode === 'shared_rls' && (!opts.tenantKey || opts.tenantKey === '')) {
    throw new WingmanError('INPUT_INVALID', 'profile in shared_rls mode requires --tenant');
  }
  const sampleLimit = opts.sampleLimit ?? 10_000;
  const c = await pool.connect();
  const tables: Record<string, TableProfile> = {};

  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    if (opts.tenancy?.mode === 'shared_rls') {
      await c.query('SELECT set_config($1, $2, true)', [opts.tenancy.setting, opts.tenantKey]);
    }

    for (const table of catalog.tables) {
      if (!table.privileges.select || table.kind === 'm') continue;
      const tblSql = quoteTable(table.schema, table.name);
      const key = `${table.schema}.${table.name}`;
      await c.query('SAVEPOINT profile_table');
      try {
        let rowCount: number;
        let estimated = false;
        if (table.tuplesEstimate >= 5_000_000) {
          rowCount = Math.round(table.tuplesEstimate);
          estimated = true;
        } else {
          const res = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${tblSql}`);
          rowCount = res.rows[0]?.n ?? 0;
        }

        const useSampleForDistinct = rowCount > 1_000_000;
        const useSampleForNulls = rowCount >= 5_000_000;
        const colProfiles: Record<string, ColumnProfile> = {};
        let sampleRowCount = Math.min(rowCount, sampleLimit);

        if (table.columns.length > 0 && rowCount > 0) {
          const sampleCountRes = await c.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM (SELECT 1 FROM ${tblSql} LIMIT $1) s`,
            [sampleLimit],
          );
          sampleRowCount = sampleCountRes.rows[0]?.n ?? 0;
        }

        for (const col of table.columns) {
          const colSql = quoteRawIdent(col.name);
          let nullCount = 0;
          let nonNullCount = 0;
          let distinctCount: number | null = 0;

          if (rowCount > 0) {
            if (useSampleForNulls) {
              const nr = await c.query<{ nulls: number; nn: number }>(
                `SELECT count(*) FILTER (WHERE ${colSql} IS NULL)::int AS nulls,
                        count(*) FILTER (WHERE ${colSql} IS NOT NULL)::int AS nn
                 FROM (SELECT ${colSql} FROM ${tblSql} LIMIT $1) s`,
                [sampleLimit],
              );
              nullCount = nr.rows[0]?.nulls ?? 0;
              nonNullCount = nr.rows[0]?.nn ?? 0;
            } else {
              const nr = await c.query<{ nulls: number; nn: number }>(
                `SELECT count(*) FILTER (WHERE ${colSql} IS NULL)::int AS nulls,
                        count(*) FILTER (WHERE ${colSql} IS NOT NULL)::int AS nn
                 FROM ${tblSql}`,
              );
              nullCount = nr.rows[0]?.nulls ?? 0;
              nonNullCount = nr.rows[0]?.nn ?? 0;
            }

            if (useSampleForDistinct) {
              const dr = await c.query<{ d: number }>(
                `SELECT count(DISTINCT ${colSql})::int AS d FROM (SELECT ${colSql} FROM ${tblSql} LIMIT $1) s`,
                [sampleLimit],
              );
              distinctCount = dr.rows[0]?.d ?? 0;
            } else {
              const dr = await c.query<{ d: number }>(`SELECT count(DISTINCT ${colSql})::int AS d FROM ${tblSql}`);
              distinctCount = dr.rows[0]?.d ?? 0;
            }
          }

          const totalChecked = useSampleForNulls ? sampleRowCount : rowCount;
          const nullFraction = totalChecked === 0 ? 0 : nullCount / totalChecked;

          let min: string | null = null;
          let max: string | null = null;
          if (rowCount > 0 && MIN_MAX_TYPES.has(col.dataType)) {
            const mm = await c.query<{ min: string | null; max: string | null }>(
              `SELECT min(${colSql})::text AS min, max(${colSql})::text AS max FROM ${tblSql}`,
            );
            min = mm.rows[0]?.min ?? null;
            max = mm.rows[0]?.max ?? null;
          }

          let avgLength: number | null = null;
          const patternHits: Record<string, number> = {};
          let sampledNonNull = 0;

          if (rowCount > 0 && isTextType(col.dataType)) {
            const selects = VALUE_PATTERNS.map(
              (p, idx) => `count(*) FILTER (WHERE v ~ $${idx + 2})::int AS ${quoteIdent(`p_${p.name}`)}`,
            ).join(', ');
            const textSql = `
              SELECT count(*) FILTER (WHERE v IS NOT NULL)::int AS nn,
                     avg(char_length(v))::float8 AS avg_len,
                     ${selects}
              FROM (SELECT ${colSql}::text AS v FROM ${tblSql} LIMIT $1) s
            `;
            const tr = await c.query<Record<string, number | null>>(textSql, [
              sampleLimit,
              ...VALUE_PATTERNS.map((p) => p.source),
            ]);
            const row = tr.rows[0] ?? {};
            sampledNonNull = Number(row.nn ?? 0);
            avgLength = row.avg_len === null || row.avg_len === undefined ? null : Number(row.avg_len);
            for (const p of VALUE_PATTERNS) {
              patternHits[p.name] = Number(row[`p_${p.name}`] ?? 0);
            }
          }

          let epochKind: 'epoch_s' | 'epoch_ms' | null = null;
          if (col.dataType === 'bigint' && /(_at|_time|_ts|^ts)$/i.test(col.name) && min !== null && max !== null) {
            const lo = Number(min);
            const hi = Number(max);
            if (Number.isFinite(lo) && Number.isFinite(hi)) {
              if (lo >= 1e12 && hi <= 2e12) epochKind = 'epoch_ms';
              else if (lo >= 1e9 && hi <= 2e9) epochKind = 'epoch_s';
            }
          }

          colProfiles[col.name] = {
            nullFraction,
            nonNullCount,
            distinctCount,
            distinctSampled: useSampleForDistinct,
            min,
            max,
            avgLength,
            patternHits,
            sampleRowCount: isTextType(col.dataType) ? sampledNonNull : sampleRowCount,
            epochKind,
          };
        }

        tables[key] = {
          rowCount,
          estimated,
          sampleRows: sampleRowCount,
          columns: colProfiles,
        };
        await c.query('RELEASE SAVEPOINT profile_table');
      } catch {
        await c.query('ROLLBACK TO SAVEPOINT profile_table');
      }
    }

    await c.query('COMMIT');
    return {
      version: 1,
      tenancy: mode,
      tenant: opts.tenantKey ?? null,
      sampleLimit,
      sampleMethod: 'first_n_deterministic',
      tables,
    };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

export interface RlsScriptOptions {
  readerRole: string;
  clock?: Clock;
  databaseName?: string;
}

/** 12 §2.8: generate least-privilege DBA SQL script with PERMISSIVE + RESTRICTIVE guard policies. */
export function generateRlsScript(layer: SemanticLayer, catalog: IntrospectedCatalog, opts: RlsScriptOptions): string {
  if (!IDENT.test(opts.readerRole)) throw new WingmanError('INPUT_INVALID', `invalid role name: ${opts.readerRole}`);
  const roleSql = quoteIdent(opts.readerRole);
  const nowDate = (opts.clock ?? systemClock).now().toZonedDateTimeISO('UTC').toPlainDate().toString();
  const seenSchemas = new Set<string>();
  const seenRelations = new Set<string>();
  const schemas: string[] = [];
  const relations: {
    schema: string;
    name: string;
    entityNames: string[];
    tenantScope: 'tenant' | 'global' | null;
    tenantColumn: string | null;
  }[] = [];

  for (const [eName, entity] of Object.entries(layer.entities)) {
    if (!seenSchemas.has(entity.table.schema)) {
      seenSchemas.add(entity.table.schema);
      schemas.push(entity.table.schema);
    }
    const rk = `${entity.table.schema}.${entity.table.name}`;
    const existing = relations.find((r) => `${r.schema}.${r.name}` === rk);
    if (existing) {
      existing.entityNames.push(eName);
    } else if (!seenRelations.has(rk)) {
      seenRelations.add(rk);
      relations.push({
        schema: entity.table.schema,
        name: entity.table.name,
        entityNames: [eName],
        tenantScope: entity.tenantScope,
        tenantColumn: entity.tenantColumn,
      });
    }
  }

  const lines: string[] = [
    `-- Generated by Wingman ${CORE_VERSION} on ${nowDate}. Review before running. Wingman never runs this on your database.`,
    `-- Pass the reader password via psql: psql -v reader_password='...' -f rls-script.sql`,
    '',
    'DO $$',
    'BEGIN',
    `  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${opts.readerRole.replace(/'/g, "''")}') THEN`,
    `    RAISE NOTICE 'Create role ${opts.readerRole} below before continuing if needed';`,
    '  END IF;',
    'END $$;',
    '',
    `CREATE ROLE ${roleSql} LOGIN PASSWORD :'reader_password' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;`,
    opts.databaseName
      ? `GRANT CONNECT ON DATABASE ${quoteIdent(opts.databaseName)} TO ${roleSql};`
      : `-- Ensure the reader can connect: GRANT CONNECT ON DATABASE <database_name> TO ${roleSql};`,
    '',
  ];

  for (const s of schemas) {
    lines.push(`GRANT USAGE ON SCHEMA ${quoteIdent(s)} TO ${roleSql};`);
  }
  lines.push('');

  for (const rel of relations) {
    const tbl = quoteTable(rel.schema, rel.name);
    lines.push(`GRANT SELECT ON ${tbl} TO ${roleSql};`);
  }

  if (layer.tenancy.mode === 'shared_rls') {
    const setting = layer.tenancy.setting;
    const keyType = layer.tenancy.keyType;
    lines.push('');
    lines.push('-- Tenant isolation (shared_rls): PERMISSIVE read policy + RESTRICTIVE guard policy');

    for (const rel of relations) {
      const tbl = quoteTable(rel.schema, rel.name);
      const catRel = catalog.tables.find((t) => t.schema === rel.schema && t.name === rel.name);
      if (rel.tenantScope !== 'tenant' || !rel.tenantColumn) continue;

      if (catRel?.kind === 'v') {
        lines.push(`ALTER VIEW ${tbl} SET (security_invoker = true);`);
        continue;
      }

      const cond = `${quoteIdent(rel.tenantColumn)} = NULLIF(current_setting('${setting}', true), '')::${keyType}`;
      lines.push(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;`);
      lines.push(`ALTER TABLE ${tbl} FORCE ROW LEVEL SECURITY;`);
      lines.push(`DROP POLICY IF EXISTS wingman_tenant_read ON ${tbl};`);
      lines.push(`CREATE POLICY wingman_tenant_read ON ${tbl} AS PERMISSIVE FOR SELECT TO ${roleSql} USING (${cond});`);
      lines.push(`DROP POLICY IF EXISTS wingman_tenant_guard ON ${tbl};`);
      lines.push(
        `CREATE POLICY wingman_tenant_guard ON ${tbl} AS RESTRICTIVE FOR SELECT TO ${roleSql} USING (${cond});`,
      );

      if (catRel && catRel.partitionChildren.length > 0) {
        for (const child of catRel.partitionChildren) {
          lines.push(`REVOKE SELECT ON ${quoteTable(child.schema, child.name)} FROM ${roleSql};`);
        }
      }
      lines.push('');
    }
  }

  lines.push('-- Verification queries (run as DBA to confirm):');
  lines.push(
    `-- SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = '${opts.readerRole.replace(/'/g, "''")}';`,
  );
  if (layer.tenancy.mode === 'shared_rls') {
    lines.push(
      `-- SELECT tablename, policyname, permissive, cmd FROM pg_policies WHERE schemaname IN (${schemas.map((s) => `'${s.replace(/'/g, "''")}'`).join(', ')});`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

/** 12 §2.8: --apply runs ONLY when trial: true AND WINGMAN_TRIAL_APPLY_APPROVED=1. */
export async function applyRlsScript(
  adminUrl: string,
  sqlTemplate: string,
  opts: {
    trial: boolean;
    readerRole: string;
    readerPassword: string;
    databaseName?: string;
    env: Record<string, string | undefined>;
  },
): Promise<void> {
  if (!opts.trial) {
    throw new WingmanError('ROLE_UNSAFE', 'Refusing to apply RLS script: source does not have trial: true');
  }
  if (opts.env.WINGMAN_TRIAL_APPLY_APPROVED !== '1') {
    throw new WingmanError(
      'ROLE_UNSAFE',
      'Refusing to apply RLS script: set WINGMAN_TRIAL_APPLY_APPROVED=1 after explicit STOP approval',
    );
  }
  const client = new pg.Client({ connectionString: adminUrl, application_name: 'wingman-trial-rls-apply' });
  await client.connect();
  try {
    // Strip the DO notice block if role exists, replace psql :'reader_password' safely as SQL string literal, and allow idempotent role creation.
    const dbName =
      opts.databaseName ?? (await client.query<{ d: string }>('SELECT current_database() AS d')).rows[0]?.d;
    const escapedPw = `'${opts.readerPassword.replace(/'/g, "''")}'`;
    const sqlWithPw = sqlTemplate
      .replace(/:'reader_password'/g, () => escapedPw)
      .replace(
        /^CREATE ROLE ([^\n]+);$/m,
        (_m, roleSpec: string) =>
          `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${opts.readerRole.replace(/'/g, "''")}') THEN EXECUTE $cmd$CREATE ROLE ${roleSpec}$cmd$; END IF; END $$;`,
      );
    const grantConnect = dbName
      ? `\nGRANT CONNECT ON DATABASE ${quoteIdent(dbName)} TO ${quoteIdent(opts.readerRole)};\n`
      : '';
    await client.query('BEGIN');
    await client.query(`${sqlWithPw}${grantConnect}`);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

export interface CheckSourceOptions {
  sourceId: string;
  url: string;
  layerPath: string;
  tenants: { slug: string; dataTenantKey: string | null }[];
  statementTimeoutMs?: number;
  connectionOnly?: boolean;
  clock?: Clock;
}

/** 12 §2.8: connection + reader-role v2 + live layer lint + verifyUnique + ANALYZE stats check. */
export async function checkSource(opts: CheckSourceOptions): Promise<SourceCheckResult> {
  const conn = await checkConnection(opts.url);
  if (!conn.ok) {
    return {
      sourceId: opts.sourceId,
      connectionOk: false,
      ok: false,
      roleCheck: null,
      lint: null,
      verifyUnique: [],
      missingAnalyze: [],
      warnings: [],
      errors: [`Connection failed: ${conn.error}`],
    };
  }
  if (opts.connectionOnly || !existsSync(opts.layerPath)) {
    return {
      sourceId: opts.sourceId,
      connectionOk: true,
      ok: true,
      roleCheck: null,
      lint: null,
      verifyUnique: [],
      missingAnalyze: [],
      warnings: opts.connectionOnly ? [] : [`Layer file not yet drafted at ${opts.layerPath}`],
      errors: [],
    };
  }

  const yamlText = readFileSync(opts.layerPath, 'utf8');
  const rawLayer = parseLayerShape(yamlText);
  const broker = new Broker({
    url: opts.url,
    sourceName: opts.sourceId,
    tenancy: rawLayer.tenancy,
    timeoutMs: opts.statementTimeoutMs ?? 5000,
    clock: opts.clock ?? systemClock,
  });

  const errors: string[] = [];
  const warnings: string[] = [];
  let roleCheck: SourceCheckResult['roleCheck'] = null;
  let lint: LintResult | null = null;
  const verifyUnique: SourceCheckResult['verifyUnique'] = [];
  const missingAnalyze: string[] = [];

  try {
    const catalog: Catalog = await broker.catalog(layerSchemas(opts.layerPath));
    roleCheck = await broker.checkRole(layerTables(rawLayer));
    if (!roleCheck.ok) {
      for (const f of roleCheck.failures) errors.push(`[${f.code}] ${f.detail}`);
    }
    warnings.push(...roleCheck.warnings);

    lint = lintLayer(yamlText, { catalog });
    if (!lint.ok) {
      for (const e of lint.errors) errors.push(`[${e.code}] ${e.path}: ${e.message}`);
    }

    let loaded: LoadedLayer | null = null;
    try {
      loaded = loadSemanticLayer(opts.layerPath, catalog, { devMode: true });
    } catch {
      loaded = null;
    }

    if (loaded) {
      const verifyJoins = loaded.layer.joins.filter((j) => j.verifyUnique);
      const targets =
        loaded.layer.tenancy.mode === 'single' ? [{ slug: 'default', dataTenantKey: null }] : opts.tenants;
      for (const t of targets) {
        for (const j of verifyJoins) {
          const check = compileVerifyUnique(loaded, j.name);
          const r = await broker.run(t.dataTenantKey, { ...check, rowCap: 1 });
          const dups = Number(r.rows[0]?.[0] ?? 0);
          verifyUnique.push({ join: j.name, tenant: t.slug, ok: dups === 0, duplicates: dups });
          if (dups > 0)
            errors.push(`JOIN_UNIQUENESS_VIOLATED: ${j.name} for tenant ${t.slug} has ${dups} duplicate keys`);
        }
      }
    }

    // 12 §2.8: warn if ANALYZE statistics are missing for any layer table (needed by cost guard).
    const tablePairs = [...new Set(Object.values(rawLayer.entities).map((e) => `${e.table.schema}.${e.table.name}`))];
    if (tablePairs.length > 0) {
      const statRes = await broker.pool.query<{
        schema: string;
        table: string;
        has_stats: boolean;
      }>(
        `SELECT schemaname AS schema, relname AS "table",
                (last_analyze IS NOT NULL OR last_autoanalyze IS NOT NULL) AS has_stats
         FROM pg_stat_user_tables
         WHERE schemaname || '.' || relname = ANY($1)`,
        [tablePairs],
      );
      const seen = new Set<string>();
      for (const row of statRes.rows) {
        const k = `${row.schema}.${row.table}`;
        seen.add(k);
        if (!row.has_stats) {
          missingAnalyze.push(k);
          warnings.push(`MISSING_ANALYZE: ${k} has no ANALYZE statistics (cost guard needs current statistics)`);
        }
      }
      for (const k of tablePairs) {
        if (!seen.has(k)) {
          // Could be a view, or partition parent with relkind 'p' (pg_stat_user_tables includes 'p' in PG18? Wait: PG13-17 pg_stat_user_tables excludes relkind='p' or views)
          const catT = catalog.tables.find((t) => `${t.schema}.${t.table}` === k);
          if (catT && catT.kind === 'r') {
            missingAnalyze.push(k);
            warnings.push(`MISSING_ANALYZE: ${k} has no ANALYZE statistics`);
          }
        }
      }
    }

    return {
      sourceId: opts.sourceId,
      connectionOk: true,
      ok: errors.length === 0,
      roleCheck,
      lint,
      verifyUnique,
      missingAnalyze,
      warnings,
      errors,
    };
  } finally {
    await broker.close();
  }
}

export function resolveArtifactPath(
  home: string,
  sourceId: string,
  name: 'catalog.json' | 'profile.json' | 'rls-script.sql',
): string {
  return resolve(home, '.wingman', sourceId, name);
}
