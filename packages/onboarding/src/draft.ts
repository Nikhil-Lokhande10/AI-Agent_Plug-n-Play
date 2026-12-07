import type { ChatModel } from '@wingman/llm';
import {
  type CalendarSpec,
  type Dimension,
  type Entity,
  type Join,
  joinPaths,
  type KeyType,
  type Metric,
  type SemanticLayer,
  type Tenancy,
  type TimeColumnType,
} from '@wingman/semantic';
import { ajvMessages, type Clock, createAjv, systemClock } from '@wingman/shared';
import Type from 'typebox';
import { Document, isMap, isPair, isScalar, isSeq, parse, parseDocument, type YAMLMap } from 'yaml';
import { humanizeIdentifier, metricLabel, uniqueAlias } from './labels.js';
import { classifyColumn, isCodeLikeInteger, isPersonOrOrgName, isTextType } from './patterns.js';
import type {
  ClassifiedColumn,
  DatabaseProfile,
  DraftOptions,
  DraftResult,
  IntrospectedCatalog,
  IntrospectedColumn,
  IntrospectedTable,
  LabellingCallLog,
  LabellingStats,
} from './types.js';

const TIME_RAW_TYPES = new Set(['timestamp with time zone', 'timestamp without time zone', 'date']);
const NUMERIC_RAW_TYPES = new Set(['smallint', 'integer', 'bigint', 'numeric', 'real', 'double precision']);
const INT_RAW_TYPES = new Set(['smallint', 'integer', 'bigint']);
const AUDIT_TIME_NAMES = new Set(['updated_at', 'last_update', 'deleted_at']);
const HIGH_TIME_WORDS = [
  'occurred',
  'start',
  'started',
  'began',
  'performed',
  'transaction',
  'txn',
  'order',
  'ordered',
  'payment',
  'paid',
  'rental',
  'event',
  'logged',
  'recorded',
  'date',
];
const SUM_KEYWORDS = [
  'amount',
  'amt',
  'total',
  'price',
  'cost',
  'revenue',
  'fee',
  'charge',
  'paid',
  'qty',
  'quantity',
  'count',
  'duration',
  'distance',
  'area',
  'volume',
  'weight',
  'hours',
  'minutes',
  'seconds',
  'km',
  'litre',
  'liter',
  'litres',
  'liters',
  'ha',
  'units',
];
const AVG_KEYWORDS = [
  'rate',
  'ratio',
  'pct',
  'percent',
  'score',
  'rating',
  'temperature',
  'temp',
  'speed',
  'age',
  'avg',
  'mean',
  'level',
];
const CURRENCY_KEYWORDS = [
  'amount',
  'amt',
  'price',
  'cost',
  'revenue',
  'fee',
  'charge',
  'paid',
  'spend',
  'usd',
  'eur',
  'gbp',
  'currency',
];
const UNIT_SUFFIXES: [RegExp, string][] = [
  [/_km$/i, 'km'],
  [/_m$/i, 'm'],
  [/_(min|minutes)$/i, 'min'],
  [/_(hours|hrs)$/i, 'h'],
  [/_(sec|secs|seconds)$/i, 's'],
  [/_ha$/i, 'ha'],
  [/_kg$/i, 'kg'],
  [/_(l|litres|liters)$/i, 'L'],
  [/_(pct|percent)$/i, '%'],
];

const toValidName = (raw: string, fallback = 'item'): string => {
  let s = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(s)) s = `e_${s}`;
  if (s.length < 2) s = `${s}_1`;
  return s.slice(0, 48) || fallback;
};

const uniqueName = (desired: string, used: Set<string>): string => {
  const base = toValidName(desired);
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  for (let i = 2; ; i++) {
    const suffix = `_${i}`;
    const cand = `${base.slice(0, 48 - suffix.length)}${suffix}`;
    if (!used.has(cand)) {
      used.add(cand);
      return cand;
    }
  }
};

function keyTypeFromSql(dataType: string): KeyType {
  if (dataType === 'uuid') return 'uuid';
  if (INT_RAW_TYPES.has(dataType)) return 'bigint';
  return 'text';
}

function isNonAuditTimeCandidate(
  col: IntrospectedColumn,
  prof?: DatabaseProfile['tables'][string]['columns'][string],
): boolean {
  const low = col.name.toLowerCase();
  if (AUDIT_TIME_NAMES.has(low) || low.startsWith('modified')) return false;
  if (TIME_RAW_TYPES.has(col.dataType)) return true;
  return col.dataType === 'bigint' && (prof?.epochKind === 'epoch_s' || prof?.epochKind === 'epoch_ms');
}

function timeTier(colName: string): number {
  const low = colName.toLowerCase();
  const tokens = low.split(/[^a-z0-9]+/).filter(Boolean);
  if (HIGH_TIME_WORDS.some((w) => tokens.includes(w) || low.includes(w))) return 0;
  if (low === 'created_at' || low === 'created') return 1;
  return 2;
}

function resolveTimeType(
  col: IntrospectedColumn,
  prof?: DatabaseProfile['tables'][string]['columns'][string],
): TimeColumnType {
  if (col.dataType === 'timestamp with time zone') return 'timestamptz';
  if (col.dataType === 'timestamp without time zone') return 'timestamp_local';
  if (col.dataType === 'date') return 'date';
  return prof?.epochKind ?? 'epoch_s';
}

function isIgnoredNumeric(colName: string): boolean {
  const low = colName.toLowerCase();
  if (low === 'id' || low.endsWith('_id')) return true;
  if (/^(lat|lon|lng)/.test(low) || /_(lat|lon|lng|latitude|longitude)$/.test(low)) return true;
  if (['year', 'month', 'day', 'release_year', 'version'].includes(low)) return true;
  if (/^(sort|order|position|rank|seq)/.test(low) || /_(sort|order|position|rank|seq)$/.test(low)) return true;
  return false;
}

function decimalsForColumn(col: IntrospectedColumn): number {
  if (INT_RAW_TYPES.has(col.dataType)) return 0;
  const m = /numeric\(\d+,\s*(\d+)\)/i.exec(col.sqlType);
  if (m) return Math.min(6, Number(m[1]));
  return 2;
}

interface CommentBank {
  entityEvidence: Record<string, string[]>;
  entityDecision: Record<string, string[]>;
  joinDecision: Record<string, string[]>;
  joinEvidence: Record<string, string[]>;
  metricEvidence: Record<string, string[]>;
  metricDecision: Record<string, string[]>;
  dimEvidence: Record<string, string[]>;
  dimDecision: Record<string, string[]>;
  calendarDecisions: Record<string, string>;
  tenancyDecision?: string;
  examplesDecision?: string;
  headerNotes: string[];
}

/** 12 §2.4: deterministically draft a v2 semantic layer from introspected metadata + numeric profile. */
export function draftLayer(
  catalog: IntrospectedCatalog,
  profile: DatabaseProfile,
  opts: DraftOptions,
  clock: Clock = systemClock,
): DraftResult {
  const today = clock.now().toZonedDateTimeISO('UTC').toPlainDate().toString();
  const comments: CommentBank = {
    entityEvidence: {},
    entityDecision: {},
    joinDecision: {},
    joinEvidence: {},
    metricEvidence: {},
    metricDecision: {},
    dimEvidence: {},
    dimDecision: {},
    calendarDecisions: {
      timezone: `NEEDS DECISION: which zone do your users think in? (database TimeZone: ${catalog.database.timezone})`,
      weekStart: 'NEEDS DECISION: confirm weekStart (monday..sunday)',
      fiscalYearStartMonth: 'NEEDS DECISION: confirm fiscal year start month (1..12)',
    },
    headerNotes: [],
  };

  // 1. Calendar
  const calendar: CalendarSpec = {
    timezone: catalog.database.timezone || 'UTC',
    weekStart: 'monday',
    fiscalYearStartMonth: 1,
    fiscalYearLabel: 'start_end',
  };

  // 2. Tenancy inference
  const eligibleTables = catalog.tables.filter(
    (t) =>
      t.privileges.select &&
      t.kind !== 'm' &&
      /^[A-Za-z_][A-Za-z0-9_$]*$/.test(t.schema) &&
      /^[A-Za-z_][A-Za-z0-9_$]*$/.test(t.name),
  );
  let detectedTenantCols: string[] = opts.tenantColumn
    ? opts.tenantColumn
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  let tenancy: Tenancy = { mode: 'single' };

  if (detectedTenantCols.length > 0) {
    const sampleCol = eligibleTables.flatMap((t) => t.columns).find((c) => detectedTenantCols.includes(c.name));
    tenancy = {
      mode: 'shared_rls',
      setting: 'app.tenant',
      keyType: sampleCol ? keyTypeFromSql(sampleCol.dataType) : 'uuid',
    };
    comments.tenancyDecision = `NEEDS DECISION: confirm shared_rls tenancy on column "${detectedTenantCols.join(', ')}" (setting: app.tenant)`;
  } else {
    // Guess shared_rls only if one column name appears in >= 60% of tables AND is an FK to the same table in >= 60% of those.
    const counts = new Map<string, { tables: IntrospectedTable[]; targets: Map<string, number> }>();
    for (const t of eligibleTables) {
      for (const col of t.columns) {
        if (col.name === 'id' || col.name === 'created_at' || col.name === 'updated_at') continue;
        const entry = counts.get(col.name) ?? { tables: [] as IntrospectedTable[], targets: new Map<string, number>() };
        entry.tables.push(t);
        for (const fk of t.foreignKeys) {
          if (fk.columns.length === 1 && fk.columns[0]?.fromColumn === col.name) {
            const targetKey = `${fk.columns[0].toSchema}.${fk.columns[0].toTable}`;
            entry.targets.set(targetKey, (entry.targets.get(targetKey) ?? 0) + 1);
          }
        }
        counts.set(col.name, entry);
      }
    }
    let guessed: { col: string; dataType: string } | null = null;
    for (const [colName, info] of counts) {
      if (eligibleTables.length === 0 || info.tables.length / eligibleTables.length < 0.6) continue;
      const topTarget = Math.max(0, ...info.targets.values());
      if (topTarget / info.tables.length >= 0.6) {
        const dt = info.tables[0]?.columns.find((c) => c.name === colName)?.dataType ?? 'uuid';
        guessed = { col: colName, dataType: dt };
        break;
      }
    }
    if (guessed) {
      detectedTenantCols = [guessed.col];
      tenancy = { mode: 'shared_rls', setting: 'app.tenant', keyType: keyTypeFromSql(guessed.dataType) };
      comments.tenancyDecision = `NEEDS DECISION: guessed shared_rls on column "${guessed.col}"; confirm tenancy`;
    } else {
      tenancy = { mode: 'single' };
      comments.tenancyDecision = 'NEEDS DECISION: confirm single-tenant mode vs shared_rls';
    }
  }

  // Detect the tenant lookup table (if shared_rls and tables FK-reference a single table via detectedTenantCols).
  const tenantColSet = new Set(detectedTenantCols);
  let tenantTableKey: string | null = null;
  if (tenancy.mode === 'shared_rls' && tenantColSet.size > 0) {
    const targetVotes = new Map<string, number>();
    let totalTenantFks = 0;
    for (const t of eligibleTables) {
      for (const fk of t.foreignKeys) {
        if (fk.columns.length === 1 && tenantColSet.has(fk.columns[0]?.fromColumn ?? '')) {
          const tk = `${fk.columns[0]!.toSchema}.${fk.columns[0]!.toTable}`;
          targetVotes.set(tk, (targetVotes.get(tk) ?? 0) + 1);
          totalTenantFks++;
        }
      }
    }
    for (const [tk, votes] of targetVotes) {
      if (totalTenantFks > 0 && votes / totalTenantFks >= 0.5) {
        tenantTableKey = tk;
        comments.headerNotes.push(
          `Tenant table: ${tk} (referenced by ${detectedTenantCols.join('/')}; omitted as a join target)`,
        );
        break;
      }
    }
  }

  // 3. Entities
  const schemaSet = new Set(eligibleTables.map((t) => t.schema));
  const nameCollisions = new Map<string, number>();
  for (const t of eligibleTables) nameCollisions.set(t.name, (nameCollisions.get(t.name) ?? 0) + 1);

  const entities: Record<string, Entity> = {};
  const entityByTableKey = new Map<string, string>();
  const tableByEntity = new Map<string, IntrospectedTable>();
  const usedAliases = new Set<string>();
  const usedEntityNames = new Set<string>();
  const noPkEntities = new Set<string>();

  for (const t of eligibleTables) {
    const tk = `${t.schema}.${t.name}`;
    if (tk === tenantTableKey) continue;
    const rawName = (nameCollisions.get(t.name) ?? 0) > 1 && schemaSet.size > 1 ? `${t.schema}_${t.name}` : t.name;
    const entityName = uniqueName(rawName, usedEntityNames);
    entityByTableKey.set(tk, entityName);
    tableByEntity.set(entityName, t);

    const hasPk = t.primaryKey.length > 0;
    if (!hasPk) noPkEntities.add(entityName);
    const matchedTenantCol =
      tenancy.mode === 'shared_rls'
        ? (detectedTenantCols.find((tc) =>
            t.columns.some((c) => c.name === tc && keyTypeFromSql(c.dataType) === tenancy.keyType),
          ) ?? null)
        : null;
    const tenantScope: Entity['tenantScope'] =
      tenancy.mode === 'shared_rls' ? (matchedTenantCol ? 'tenant' : 'global') : null;
    const tenantColumn = tenantScope === 'tenant' ? matchedTenantCol : null;

    const tblProf = profile.tables[tk];
    const ev: string[] = [];
    const dec: string[] = [];
    if (tblProf) ev.push(`rows ${tblProf.rowCount}${tblProf.estimated ? ' (est)' : ''}`);
    if (hasPk) ev.push(`pk (${t.primaryKey.join(', ')})`);
    else dec.push('NEEDS DECISION: table has no primary key; pick primaryKey before adding numeric metrics');
    if (tenantScope === 'global') dec.push('NEEDS DECISION: no tenant column; confirm global table');

    // 4a. Own time column
    const candidates = t.columns.filter((c) => isNonAuditTimeCandidate(c, tblProf?.columns[c.name]));
    let time: Entity['time'] = null;
    if (candidates.length > 0) {
      const sorted = [...candidates].sort((a, b) => {
        const tierDiff = timeTier(a.name) - timeTier(b.name);
        if (tierDiff !== 0) return tierDiff;
        const na = tblProf?.columns[a.name]?.nullFraction ?? 1;
        const nb = tblProf?.columns[b.name]?.nullFraction ?? 1;
        return na - nb;
      });
      const picked = sorted[0]!;
      const colProf = tblProf?.columns[picked.name];
      const timeType = resolveTimeType(picked, colProf);
      time = { column: picked.name, type: timeType };
      ev.push(`time ${picked.name} (${picked.sqlType}, nulls ${((colProf?.nullFraction ?? 0) * 100).toFixed(0)}%)`);
      if (sorted.length > 1) {
        dec.push(
          `NEEDS DECISION: multiple time candidates (${sorted.map((c) => c.name).join(', ')}); confirm "${picked.name}"`,
        );
      }
      if (picked.dataType === 'timestamp without time zone') {
        dec.push(
          `NEEDS DECISION: timestamp without time zone on ${picked.name} — choose timestamp_local vs timestamp_utc (default: ${picked.defaultExpr ?? 'none'}; server TimeZone: ${catalog.database.timezone})`,
        );
      }
    }

    comments.entityEvidence[entityName] = ev;
    comments.entityDecision[entityName] = dec;

    entities[entityName] = {
      table: { schema: t.schema, name: t.name },
      alias: uniqueAlias(entityName, usedAliases),
      label: humanizeIdentifier(entityName),
      description: t.comment ?? '',
      primaryKey: hasPk ? [...t.primaryKey] : [t.columns[0]?.name ?? 'id'],
      tenantScope,
      tenantColumn,
      baseFilters: [],
      time,
      status: 'draft',
    };
  }

  // 5. Joins
  const joins: Join[] = [];
  const usedJoinNames = new Set<string>();
  const pairCounts = new Map<string, number>();

  for (const [fromEntity, t] of tableByEntity) {
    for (const fk of t.foreignKeys) {
      const targetTableKey = `${fk.columns[0]!.toSchema}.${fk.columns[0]!.toTable}`;
      if (targetTableKey === tenantTableKey) continue;
      if (fk.columns.some((p) => tenantColSet.has(p.fromColumn))) continue;
      const toEntity = entityByTableKey.get(targetTableKey);
      if (!toEntity || toEntity === fromEntity) continue;
      const pairKey = `${fromEntity}->${toEntity}`;
      pairCounts.set(pairKey, (pairCounts.get(pairKey) ?? 0) + 1);
    }
  }

  for (const [fromEntity, t] of tableByEntity) {
    for (const fk of t.foreignKeys) {
      const targetTableKey = `${fk.columns[0]!.toSchema}.${fk.columns[0]!.toTable}`;
      if (targetTableKey === tenantTableKey) continue;
      if (fk.columns.some((p) => tenantColSet.has(p.fromColumn))) continue;
      const toEntity = entityByTableKey.get(targetTableKey);
      if (!toEntity || toEntity === fromEntity) continue;

      const pairKey = `${fromEntity}->${toEntity}`;
      const multi = (pairCounts.get(pairKey) ?? 0) > 1;
      const baseJoinName = multi
        ? `${fromEntity}_${toEntity}_${fk.columns[0]!.fromColumn}`
        : `${fromEntity}_${toEntity}`;
      let joinName = toValidName(baseJoinName).slice(0, 41);
      if (usedJoinNames.has(joinName)) {
        for (let n = 2; ; n++) {
          const sfx = `_${n}`;
          const cand = `${joinName.slice(0, 41 - sfx.length)}${sfx}`;
          if (!usedJoinNames.has(cand)) {
            joinName = cand;
            break;
          }
        }
      }
      usedJoinNames.add(joinName);

      const tblProf = profile.tables[`${t.schema}.${t.name}`];
      const colProf = tblProf?.columns[fk.columns[0]!.fromColumn];
      const nullPct = ((colProf?.nullFraction ?? 0) * 100).toFixed(0);
      comments.joinEvidence[joinName] = [`fk ${fk.name}; nulls ${nullPct}%`];
      comments.joinDecision[joinName] = [];

      joins.push({
        name: joinName,
        from: fromEntity,
        to: toEntity,
        on: fk.columns.map((c) => ({ fromColumn: c.fromColumn, toColumn: c.toColumn })),
        kind: 'many_to_one',
        nullable: fk.nullable,
        verifyUnique: false,
        status: 'draft',
      });
    }
  }

  // Run path-ambiguity check on drafted joins.
  const { issues: pathIssues } = joinPaths(Object.keys(entities), joins);
  const ambiguousTargets = new Set<string>();
  for (const issue of pathIssues) {
    if (issue.code === 'AMBIGUOUS_JOIN_PATH') {
      const target = issue.path.split('->')[1];
      if (target) ambiguousTargets.add(target);
    }
  }
  for (const j of joins) {
    if (ambiguousTargets.has(j.to) || ambiguousTargets.has(j.from)) {
      comments.joinDecision[j.name]?.push(
        `NEEDS DECISION: ambiguous join path involving "${j.to}"; create role entities`,
      );
    }
  }

  // 4b. Inherited time via many_to_one join when entity has no own time column.
  for (const [entityName, entity] of Object.entries(entities)) {
    if (entity.time !== null) continue;
    const directJoin = joins.find(
      (j) => j.from === entityName && entities[j.to]?.time !== null && 'column' in (entities[j.to]!.time ?? {}),
    );
    if (directJoin) {
      entity.time = { via: directJoin.to };
      comments.entityDecision[entityName]?.push(
        `NEEDS DECISION: inherited time via "${directJoin.to}"; confirm or set time: null`,
      );
    }
  }

  // 6. Column classification across every included entity.
  const classifications: Record<string, Record<string, ClassifiedColumn>> = {};
  let excludedColumnsCount = 0;
  let sensitiveColumnsCount = 0;
  const excludedColsByEntity = new Map<string, Set<string>>();

  for (const [entityName, t] of tableByEntity) {
    const tk = `${t.schema}.${t.name}`;
    const tblProf = profile.tables[tk];
    const map: Record<string, ClassifiedColumn> = {};
    const exSet = new Set<string>();
    for (const col of t.columns) {
      if (!/^[A-Za-z_][A-Za-z0-9_$]*$/.test(col.name)) {
        map[col.name] = { classification: 'excluded', reasons: ['unsupported column identifier characters'] };
        excludedColumnsCount++;
        exSet.add(col.name);
        continue;
      }
      const cls = classifyColumn(col, tblProf?.columns[col.name]);
      map[col.name] = cls;
      if (cls.classification === 'excluded') {
        excludedColumnsCount++;
        exSet.add(col.name);
      } else if (cls.classification === 'sensitive') {
        sensitiveColumnsCount++;
      }
    }
    classifications[entityName] = map;
    excludedColsByEntity.set(entityName, exSet);
  }

  // Track which column names appear as dimensions in multiple entities to avoid awkward collisions.
  const dimColOccurrences = new Map<string, number>();
  for (const [entityName, t] of tableByEntity) {
    const tk = `${t.schema}.${t.name}`;
    const tblProf = profile.tables[tk];
    const keyCols = new Set([
      ...t.primaryKey,
      ...detectedTenantCols,
      ...t.foreignKeys.flatMap((fk) => fk.columns.map((c) => c.fromColumn)),
    ]);
    for (const col of t.columns) {
      if (keyCols.has(col.name)) continue;
      if (excludedColsByEntity.get(entityName)?.has(col.name)) continue;
      if (isNonAuditTimeCandidate(col, tblProf?.columns[col.name])) continue;
      dimColOccurrences.set(col.name, (dimColOccurrences.get(col.name) ?? 0) + 1);
    }
  }

  // 7. Dimensions
  const dimensions: Record<string, Dimension> = {};
  const usedDimNames = new Set<string>();

  for (const [entityName, t] of tableByEntity) {
    const tk = `${t.schema}.${t.name}`;
    const tblProf = profile.tables[tk];
    const entityLabel = entities[entityName]!.label;
    const keyCols = new Set([
      ...t.primaryKey,
      ...detectedTenantCols,
      ...t.foreignKeys.flatMap((fk) => fk.columns.map((c) => c.fromColumn)),
    ]);

    const firstCol = t.columns.find((c) => c.name.toLowerCase() === 'first_name');
    const lastCol = t.columns.find((c) => c.name.toLowerCase() === 'last_name');
    const pairedNameCols = new Set<string>();
    if (
      firstCol &&
      lastCol &&
      !excludedColsByEntity.get(entityName)?.has(firstCol.name) &&
      !excludedColsByEntity.get(entityName)?.has(lastCol.name)
    ) {
      pairedNameCols.add(firstCol.name);
      pairedNameCols.add(lastCol.name);
      const dimName = uniqueName(`${entityName}_name`, usedDimNames);
      dimensions[dimName] = {
        entity: entityName,
        columns: [firstCol.name, lastCol.name],
        separator: ' ',
        dataType: 'string',
        label: `${entityLabel} Name`,
        description: '',
        synonyms: [],
        sensitive: true,
        maxValuesInPrompt: 0,
        phrase: '{value}',
        status: 'draft',
      };
      comments.dimEvidence[dimName] = [`sensitive columns (${firstCol.name}, ${lastCol.name})`];
      comments.dimDecision[dimName] = [];
    }

    for (const col of t.columns) {
      if (pairedNameCols.has(col.name)) continue;
      if (keyCols.has(col.name)) continue;
      if (AUDIT_TIME_NAMES.has(col.name.toLowerCase()) || col.name.toLowerCase().startsWith('modified')) continue;
      if (TIME_RAW_TYPES.has(col.dataType)) continue;
      const cls = classifications[entityName]?.[col.name];
      if (!cls || cls.classification === 'excluded') continue;

      const colProf = tblProf?.columns[col.name];
      if (colProf?.epochKind) continue;

      const distinct = colProf?.distinctCount ?? null;
      const codeInt = isCodeLikeInteger(col);
      const isEnumOrBool = col.dataType === 'enum' || col.dataType === 'boolean';
      const isLowText = isTextType(col.dataType) && distinct !== null && distinct <= 200;
      const isPersonOrgHighCard =
        isTextType(col.dataType) && (distinct === null || distinct > 200) && isPersonOrOrgName(col.name);

      if (!(isEnumOrBool || isLowText || (codeInt && (distinct ?? 0) <= 50) || isPersonOrgHighCard)) {
        continue;
      }

      const preferPrefixed =
        (dimColOccurrences.get(col.name) ?? 0) > 1 ||
        ['name', 'status', 'category', 'kind', 'type', 'active', 'title'].includes(col.name.toLowerCase());
      const dimName = uniqueName(preferPrefixed ? `${entityName}_${col.name}` : col.name, usedDimNames);
      const dimType: Dimension['dataType'] = col.dataType === 'boolean' ? 'boolean' : codeInt ? 'integer' : 'string';

      let valueLabels: Record<string, string> | undefined;
      const ev = [
        `class ${cls.classification} (${cls.reasons[0] ?? 'classified'})`,
        `distinct ${distinct ?? 'unknown'}${colProf?.distinctSampled ? ' (sampled)' : ''}`,
        `nulls ${((colProf?.nullFraction ?? 0) * 100).toFixed(0)}%`,
      ];
      const dec: string[] = [];

      if (col.dataType === 'enum' && col.enumLabels && col.enumLabels.length > 0) {
        valueLabels = Object.fromEntries(col.enumLabels.map((lbl) => [lbl, humanizeIdentifier(lbl)]));
        ev.push(`enum (${col.enumLabels.join(', ')})`);
      } else if (codeInt) {
        valueLabels = { '0': 'Code 0' };
        dec.push('NEEDS DECISION: what does each integer code mean? Update valueLabels');
      }

      // 12 §2.5: sensitive-by-default — text columns stay `sensitive: true` until human sets `sensitive: false`.
      const sensitive = cls.classification === 'sensitive' || isTextType(col.dataType);
      if (cls.classification === 'open') {
        dec.push(
          sensitive
            ? 'NEEDS DECISION: open candidate — confirm values may appear in prompts by setting sensitive: false'
            : 'NEEDS DECISION: confirm sensitive: false for boolean/enum/code dimension',
        );
      }

      dimensions[dimName] = {
        entity: entityName,
        column: col.name,
        dataType: dimType,
        label: preferPrefixed ? `${entityLabel} ${humanizeIdentifier(col.name)}` : humanizeIdentifier(col.name),
        description: col.comment ?? '',
        synonyms: [],
        sensitive,
        maxValuesInPrompt: 50,
        phrase: '{value}',
        ...(valueLabels ? { valueLabels } : {}),
        status: 'draft',
      };
      comments.dimEvidence[dimName] = ev;
      comments.dimDecision[dimName] = dec;
    }
  }

  // 8. Metrics
  const metrics: Record<string, Metric> = {};
  const usedMetricNames = new Set<string>();

  for (const [entityName, t] of tableByEntity) {
    const entity = entities[entityName]!;
    const tk = `${t.schema}.${t.name}`;
    const tblProf = profile.tables[tk];
    const timeBased = entity.time !== null;
    const keyCols = new Set([
      ...t.primaryKey,
      ...detectedTenantCols,
      ...t.foreignKeys.flatMap((fk) => fk.columns.map((c) => c.fromColumn)),
    ]);

    const countName = uniqueName(`${entityName}_count`, usedMetricNames);
    metrics[countName] = {
      type: 'aggregate',
      entity: entityName,
      agg: 'count',
      expr: null,
      label: metricLabel('count', entity.label),
      description: '',
      synonyms: [],
      unit: null,
      decimals: 0,
      timeBased,
      status: 'draft',
    };
    comments.metricEvidence[countName] = [`entity ${entityName} count(*)`];
    comments.metricDecision[countName] = [];

    if (noPkEntities.has(entityName)) continue;

    for (const col of t.columns) {
      if (!NUMERIC_RAW_TYPES.has(col.dataType)) continue;
      if (keyCols.has(col.name)) continue;
      if (isIgnoredNumeric(col.name)) continue;
      if (excludedColsByEntity.get(entityName)?.has(col.name)) continue;
      if (col.dataType === 'bigint' && tblProf?.columns[col.name]?.epochKind) continue;
      if (isCodeLikeInteger(col) && (tblProf?.columns[col.name]?.distinctCount ?? 0) <= 50) continue;

      const low = col.name.toLowerCase();
      const tokens = low.split(/[^a-z0-9]+/).filter(Boolean);
      let agg: 'sum' | 'avg' = 'sum';
      let needsAggDecision = false;
      if (AVG_KEYWORDS.some((k) => tokens.includes(k) || low.includes(k))) {
        agg = 'avg';
      } else if (SUM_KEYWORDS.some((k) => tokens.includes(k) || low.includes(k))) {
        agg = 'sum';
      } else {
        agg = 'sum';
        needsAggDecision = true;
      }

      let unit: string | null = null;
      for (const [re, u] of UNIT_SUFFIXES) {
        if (re.test(col.name)) {
          unit = u;
          break;
        }
      }
      const needsCurrencyDecision =
        unit === null && CURRENCY_KEYWORDS.some((k) => tokens.includes(k) || low.endsWith(`_${k}`));

      const colProf = tblProf?.columns[col.name];
      const metricName = uniqueName(agg === 'avg' ? `avg_${col.name}` : col.name, usedMetricNames);
      metrics[metricName] = {
        type: 'aggregate',
        entity: entityName,
        agg,
        expr: { column: col.name },
        label: metricLabel(agg, entity.label, col.name),
        description: col.comment ?? '',
        synonyms: [],
        unit,
        decimals: decimalsForColumn(col),
        timeBased,
        status: 'draft',
      };

      const ev = [`${t.name}.${col.name} (${col.sqlType}, nulls ${((colProf?.nullFraction ?? 0) * 100).toFixed(0)}%)`];
      if (colProf?.min !== null && colProf?.max !== null) ev.push(`numeric range profiled`);
      const dec: string[] = [];
      if (needsAggDecision) dec.push(`NEEDS DECISION: confirm aggregation for "${col.name}" (sum vs avg)`);
      if (needsCurrencyDecision) dec.push(`NEEDS DECISION: which currency for "${col.name}"?`);

      comments.metricEvidence[metricName] = ev;
      comments.metricDecision[metricName] = dec;
    }
  }

  // 10. Examples (3 items using S1/S2/S4 patterns over first drafted metric).
  const firstMetric = Object.values(metrics)[0];
  const mLabel = firstMetric ? firstMetric.label.toLowerCase() : 'records';
  const firstDim = Object.values(dimensions).find((d) => !d.sensitive) ?? Object.values(dimensions)[0];
  const examples = [
    `Total ${mLabel}`,
    firstMetric?.timeBased ? `${mLabel} last month` : `How many ${mLabel}?`,
    firstDim ? `Top 5 ${mLabel} by ${firstDim.label.toLowerCase()}` : `${mLabel} summary`,
  ].map((s) => s.slice(0, 200));
  comments.examplesDecision = "NEEDS DECISION: replace with your users' real questions";

  const layer: SemanticLayer = {
    schemaVersion: 2,
    id: opts.sourceId,
    version: opts.version ?? `${today}.1`,
    label: humanizeIdentifier(opts.sourceId),
    description: '',
    dialect: 'postgresql',
    status: 'draft',
    approvedBy: null,
    approvedAt: null,
    contentHash: null,
    calendar,
    tenancy,
    entities,
    joins,
    metrics,
    dimensions,
    examples,
  };

  const yamlText = renderAnnotatedLayerYaml(layer, comments);
  const summary = {
    entities: Object.keys(entities).length,
    joins: joins.length,
    metrics: Object.keys(metrics).length,
    dimensions: Object.keys(dimensions).length,
    excludedColumns: excludedColumnsCount,
    sensitiveColumns: sensitiveColumnsCount,
    needsDecision: countNeedsDecision(yamlText),
  };

  return {
    yamlText,
    layer,
    summary,
    classifications,
    excludedColumnsUsed: new Set<string>(),
  };
}

export function countNeedsDecision(yamlText: string): number {
  return yamlText.split('\n').filter((l) => /#\s*NEEDS DECISION\b/.test(l)).length;
}

function attachMapKeyComment(
  map: YAMLMap.Parsed | YAMLMap | undefined,
  key: string,
  lines: string[],
  append = false,
): void {
  if (!map || lines.length === 0) return;
  const pair = map.items.find((p) => isPair(p) && isScalar(p.key) && p.key.value === key);
  if (pair && isScalar(pair.key)) {
    const joined = lines.join('\n ');
    pair.key.commentBefore = append && pair.key.commentBefore ? `${pair.key.commentBefore}\n ${joined}` : ` ${joined}`;
  }
}

function renderAnnotatedLayerYaml(layer: SemanticLayer, comments: CommentBank): string {
  const doc = new Document(layer);
  if (comments.headerNotes.length > 0) {
    doc.commentBefore = ` ${comments.headerNotes.join('\n ')}`;
  }
  const root = doc.contents;
  if (isMap(root)) {
    const calMap = root.get('calendar', true);
    if (isMap(calMap)) {
      for (const [k, msg] of Object.entries(comments.calendarDecisions)) {
        attachMapKeyComment(calMap, k, [msg]);
      }
    }
    if (comments.tenancyDecision) {
      attachMapKeyComment(root, 'tenancy', [comments.tenancyDecision]);
    }
    const entitiesMap = root.get('entities', true);
    if (isMap(entitiesMap)) {
      for (const name of Object.keys(layer.entities)) {
        const lines = [
          ...(comments.entityEvidence[name]?.length ? [`evidence: ${comments.entityEvidence[name]!.join('; ')}`] : []),
          ...(comments.entityDecision[name] ?? []),
        ];
        attachMapKeyComment(entitiesMap, name, lines);
      }
    }
    const joinsSeq = root.get('joins', true);
    if (isSeq(joinsSeq)) {
      for (const [idx, j] of layer.joins.entries()) {
        const node = joinsSeq.items[idx];
        if (isMap(node)) {
          const lines = [
            ...(comments.joinEvidence[j.name]?.length
              ? [`evidence: ${comments.joinEvidence[j.name]!.join('; ')}`]
              : []),
            ...(comments.joinDecision[j.name] ?? []),
          ];
          if (lines.length > 0) node.commentBefore = ` ${lines.join('\n ')}`;
        }
      }
    }
    const metricsMap = root.get('metrics', true);
    if (isMap(metricsMap)) {
      for (const name of Object.keys(layer.metrics)) {
        const lines = [
          ...(comments.metricEvidence[name]?.length ? [`evidence: ${comments.metricEvidence[name]!.join('; ')}`] : []),
          ...(comments.metricDecision[name] ?? []),
        ];
        attachMapKeyComment(metricsMap, name, lines);
      }
    }
    const dimsMap = root.get('dimensions', true);
    if (isMap(dimsMap)) {
      for (const name of Object.keys(layer.dimensions)) {
        const lines = [
          ...(comments.dimEvidence[name]?.length ? [`evidence: ${comments.dimEvidence[name]!.join('; ')}`] : []),
          ...(comments.dimDecision[name] ?? []),
        ];
        attachMapKeyComment(dimsMap, name, lines);
      }
    }
    if (comments.examplesDecision) {
      attachMapKeyComment(root, 'examples', [comments.examplesDecision]);
    }
  }
  return doc.toString({ lineWidth: 0 });
}

const LabelItemSchema = Type.Object(
  {
    label: Type.String({ minLength: 1, maxLength: 40 }),
    description: Type.String({ maxLength: 200 }),
    synonyms: Type.Array(Type.String({ minLength: 1, maxLength: 30 }), { maxItems: 6 }),
  },
  { additionalProperties: false },
);

const LabelResponseSchema = Type.Object(
  {
    entity: Type.Object(
      {
        label: Type.String({ minLength: 1, maxLength: 40 }),
        description: Type.String({ maxLength: 200 }),
      },
      { additionalProperties: false },
    ),
    metrics: Type.Record(Type.String(), LabelItemSchema),
    dimensions: Type.Record(Type.String(), LabelItemSchema),
  },
  { additionalProperties: false },
);

const ajv = createAjv();
const checkLabelResponse = ajv.compile(LabelResponseSchema);

interface LabelResponse {
  entity: { label: string; description: string };
  metrics: Record<string, { label: string; description: string; synonyms: string[] }>;
  dimensions: Record<string, { label: string; description: string; synonyms: string[] }>;
}

function validateLabelResponse(
  raw: unknown,
  expectedMetrics: string[],
  expectedDims: string[],
): { ok: true; data: LabelResponse } | { ok: false; error: string } {
  if (!checkLabelResponse(raw)) {
    return { ok: false, error: ajvMessages(checkLabelResponse.errors).join('; ') };
  }
  const data = raw as LabelResponse;
  const gotMetrics = Object.keys(data.metrics).sort();
  const wantMetrics = [...expectedMetrics].sort();
  if (JSON.stringify(gotMetrics) !== JSON.stringify(wantMetrics)) {
    return {
      ok: false,
      error: `metric keys mismatch: expected [${wantMetrics.join(', ')}], got [${gotMetrics.join(', ')}]`,
    };
  }
  const gotDims = Object.keys(data.dimensions).sort();
  const wantDims = [...expectedDims].sort();
  if (JSON.stringify(gotDims) !== JSON.stringify(wantDims)) {
    return {
      ok: false,
      error: `dimension keys mismatch: expected [${wantDims.join(', ')}], got [${gotDims.join(', ')}]`,
    };
  }

  const allLabels = new Set<string>([
    data.entity.label.trim().toLowerCase(),
    ...Object.values(data.metrics).map((m) => m.label.trim().toLowerCase()),
    ...Object.values(data.dimensions).map((d) => d.label.trim().toLowerCase()),
  ]);
  for (const [k, m] of Object.entries(data.metrics)) {
    const own = m.label.trim().toLowerCase();
    for (const syn of m.synonyms) {
      const s = syn.trim().toLowerCase();
      if (s !== own && allLabels.has(s)) {
        return { ok: false, error: `metric "${k}" synonym "${syn}" duplicates another item's label` };
      }
    }
  }
  for (const [k, d] of Object.entries(data.dimensions)) {
    const own = d.label.trim().toLowerCase();
    for (const syn of d.synonyms) {
      const s = syn.trim().toLowerCase();
      if (s !== own && allLabels.has(s)) {
        return { ok: false, error: `dimension "${k}" synonym "${syn}" duplicates another item's label` };
      }
    }
  }
  return { ok: true, data };
}

/**
 * 12 §2.6: optional per-entity LLM labelling (--label-with <provider>).
 * Sends ONLY schema metadata (never values, never profile numbers, never excluded column names).
 */
export async function labelDraftWithModel(
  draft: DraftResult,
  catalog: IntrospectedCatalog,
  model: ChatModel,
): Promise<{ draft: DraftResult; stats: LabellingStats }> {
  const layer = structuredClone(draft.layer);
  const failedEntities = new Set<string>();
  const calls: LabellingCallLog[] = [];
  let succeeded = 0;
  let failed = 0;

  for (const [entityName, entity] of Object.entries(layer.entities)) {
    const catTable = catalog.tables.find((t) => t.schema === entity.table.schema && t.name === entity.table.name);
    const clsMap = draft.classifications[entityName] ?? {};
    const fkCols = new Set(catTable?.foreignKeys.flatMap((fk) => fk.columns.map((c) => c.fromColumn)) ?? []);
    const entityMetrics = Object.entries(layer.metrics).filter(
      ([, m]) => m.type === 'aggregate' && m.entity === entityName,
    );
    const entityDims = Object.entries(layer.dimensions).filter(([, d]) => d.entity === entityName);

    const timeCol = entity.time && 'column' in entity.time ? entity.time.column : null;
    const metricCols = new Set<string>();
    for (const [, m] of entityMetrics) {
      if (m.type === 'aggregate' && m.expr && typeof m.expr === 'object' && 'column' in m.expr) {
        metricCols.add(String((m.expr as { column: unknown }).column));
      }
    }
    const dimCols = new Set<string>();
    for (const [, d] of entityDims) {
      if (d.column) dimCols.add(d.column);
      for (const c of d.columns ?? []) dimCols.add(c);
    }

    // Never include excluded column names, profile stats, or data values (12 §2.6).
    const includedColumns = (catTable?.columns ?? [])
      .filter((c) => clsMap[c.name]?.classification !== 'excluded')
      .map((c) => {
        const role = entity.primaryKey.includes(c.name)
          ? 'key'
          : fkCols.has(c.name) || c.name === entity.tenantColumn
            ? 'fk'
            : c.name === timeCol
              ? 'time'
              : metricCols.has(c.name)
                ? 'measure'
                : dimCols.has(c.name)
                  ? 'dimension'
                  : 'attribute';
        return { name: c.name, sqlType: c.sqlType, comment: c.comment, role };
      });

    const fks = layer.joins
      .filter((j) => j.from === entityName)
      .map((j) => ({ name: j.name, target: j.to, columns: j.on }));

    const expectedMetrics = entityMetrics.map(([n]) => n);
    const expectedDims = entityDims.map(([n]) => n);

    const metadataPayload = {
      entity: entityName,
      table: `${entity.table.schema}.${entity.table.name}`,
      tableComment: catTable?.comment ?? null,
      columns: includedColumns,
      foreignKeys: fks,
      metrics: expectedMetrics,
      dimensions: expectedDims,
    };

    const sys =
      'You are naming semantic layer items from database metadata only. Return concise labels (<=40 chars), descriptions (<=200 chars), and up to 6 short synonyms (<=30 chars each, never matching any label). Keys in metrics and dimensions must match the requested names exactly.';

    let userPrompt = `Metadata for entity "${entityName}":\n${JSON.stringify(metadataPayload, null, 2)}`;
    let applied: LabelResponse | null = null;
    let attempts = 0;

    for (let attempt = 1; attempt <= 2; attempt++) {
      attempts = attempt;
      try {
        const res = await model.complete({
          system: sys,
          messages: [{ role: 'user', content: userPrompt }],
          jsonSchema: { name: 'entity_labels', schema: LabelResponseSchema },
          temperature: 0,
          maxOutputTokens: 800,
          timeoutMs: 60_000,
        });
        const parsed = res.json ?? (parse(res.text) as unknown);
        const check = validateLabelResponse(parsed, expectedMetrics, expectedDims);
        if (check.ok) {
          applied = check.data;
          break;
        }
        userPrompt = `Previous output failed validation: ${check.error}. Fix it and return valid JSON for:\n${JSON.stringify(metadataPayload, null, 2)}`;
      } catch (e) {
        userPrompt = `Previous output errored (${(e as Error).message}). Return valid JSON for:\n${JSON.stringify(metadataPayload, null, 2)}`;
      }
    }

    calls.push({ entity: entityName, prompt: userPrompt, attempts, ok: applied !== null });
    if (applied) {
      succeeded++;
      entity.label = applied.entity.label;
      entity.description = applied.entity.description;
      for (const [mName, vals] of Object.entries(applied.metrics)) {
        const m = layer.metrics[mName];
        if (m) {
          m.label = vals.label;
          m.description = vals.description;
          m.synonyms = vals.synonyms;
        }
      }
      for (const [dName, vals] of Object.entries(applied.dimensions)) {
        const d = layer.dimensions[dName];
        if (d) {
          d.label = vals.label;
          d.description = vals.description;
          d.synonyms = vals.synonyms;
        }
      }
    } else {
      failed++;
      failedEntities.add(entityName);
    }
  }

  // Re-serialize preserving original comments and adding `# label-with failed` where needed.
  const doc = parseDocument(draft.yamlText);
  const root = doc.contents;
  if (isMap(root)) {
    const entMap = root.get('entities', true);
    if (isMap(entMap)) {
      for (const [name, e] of Object.entries(layer.entities)) {
        const node = entMap.get(name, true);
        if (isMap(node)) {
          node.set('label', e.label);
          node.set('description', e.description);
        }
        if (failedEntities.has(name)) {
          attachMapKeyComment(entMap, name, ['label-with failed'], true);
        }
      }
    }
    const metMap = root.get('metrics', true);
    if (isMap(metMap)) {
      for (const [name, m] of Object.entries(layer.metrics)) {
        const node = metMap.get(name, true);
        if (isMap(node)) {
          node.set('label', m.label);
          node.set('description', m.description);
          node.set('synonyms', doc.createNode(m.synonyms));
        }
      }
    }
    const dimMap = root.get('dimensions', true);
    if (isMap(dimMap)) {
      for (const [name, d] of Object.entries(layer.dimensions)) {
        const node = dimMap.get(name, true);
        if (isMap(node)) {
          node.set('label', d.label);
          node.set('description', d.description);
          node.set('synonyms', doc.createNode(d.synonyms));
        }
      }
    }
  }

  const yamlText = doc.toString({ lineWidth: 0 });
  return {
    draft: {
      ...draft,
      yamlText,
      layer,
      summary: {
        ...draft.summary,
        needsDecision: countNeedsDecision(yamlText),
      },
    },
    stats: {
      attempted: calls.length,
      succeeded,
      failed,
      calls,
    },
  };
}
