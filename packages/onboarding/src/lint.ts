import {
  checkCatalog,
  draftItems,
  exprColumns,
  joinPaths,
  type LoadedLayer,
  metricEntity,
  parseLayerShape,
  type SemanticLayer,
  SemanticLoadError,
  timeColumn,
} from '@wingman/semantic';
import type { Catalog } from '@wingman/shared';
import { parse } from 'yaml';
import { classifyColumn } from './patterns.js';
import type { DatabaseProfile, LintFinding, LintResult } from './types.js';

export interface LintOptions {
  catalog?: Catalog | undefined;
  profile?: DatabaseProfile | undefined;
}

/** 12 §2.7: lint a semantic layer YAML file (static + optional live catalog & profile). */
export function lintLayer(yamlText: string, opts: LintOptions = {}): LintResult {
  const errors: LintFinding[] = [];
  const warnings: LintFinding[] = [];
  const notes: LintFinding[] = [];

  const push = (severity: LintFinding['severity'], code: string, path: string, message: string) => {
    const f: LintFinding = { severity, code, path, message };
    if (severity === 'error') errors.push(f);
    else if (severity === 'warning') warnings.push(f);
    else notes.push(f);
  };

  // Raw pre-check: missing `sensitive` on dimensions & NEEDS DECISION comments.
  let rawDoc: Record<string, unknown> | null = null;
  try {
    const parsed = parse(yamlText);
    if (parsed && typeof parsed === 'object') rawDoc = parsed as Record<string, unknown>;
  } catch (e) {
    push('error', 'YAML_INVALID', '/', (e as Error).message);
    return { ok: false, errors, warnings, notes, needsDecisionCount: 0 };
  }

  if (rawDoc?.dimensions && typeof rawDoc.dimensions === 'object') {
    for (const [name, d] of Object.entries(rawDoc.dimensions as Record<string, Record<string, unknown>>)) {
      if (d && typeof d === 'object' && typeof d.sensitive !== 'boolean') {
        push(
          'error',
          'SENSITIVE_MISSING',
          `/dimensions/${name}/sensitive`,
          `dimension "${name}" must set sensitive: true|false`,
        );
      }
    }
  }

  const lines = yamlText.split('\n');
  let needsDecisionCount = 0;
  for (const [idx, line] of lines.entries()) {
    const m = /#\s*NEEDS DECISION\b(.*)$/.exec(line);
    if (m) {
      needsDecisionCount++;
      const detail = m[1]?.replace(/^:\s*/, '').trim() || 'pending human decision';
      push('warning', 'NEEDS_DECISION', `line:${idx + 1}`, detail);
    }
  }

  let layer: SemanticLayer;
  try {
    layer = parseLayerShape(yamlText);
  } catch (e) {
    if (e instanceof SemanticLoadError) {
      for (const i of e.issues) push('error', i.code, i.path, i.message);
    } else {
      push('error', 'SCHEMA', '/', (e as Error).message);
    }
    return { ok: false, errors, warnings, notes, needsDecisionCount };
  }

  // Whole-layer approval consistency & examples rule.
  const drafts = draftItems(layer);
  if (layer.status === 'approved' && layer.examples.length < 3) {
    push('error', 'EXAMPLES', '/examples', 'approval needs at least 3 examples');
  }
  for (const [i, ex] of layer.examples.entries()) {
    if (ex.length > 200) push('error', 'EXAMPLES', `/examples/${i}`, 'examples are at most 200 characters');
  }
  if (layer.status === 'approved' && drafts.length > 0) {
    push('warning', 'DRAFT_ITEMS', '/status', `layer is approved but still has draft items: ${drafts.join(', ')}`);
  }

  // Live catalog rules OR graph rules.
  if (opts.catalog) {
    checkCatalog(layer, opts.catalog, (code, path, msg) => push('error', code, path, msg));
  }

  const entityNames = Object.keys(layer.entities);
  const validJoins = layer.joins.filter((j) => layer.entities[j.from] && layer.entities[j.to]);
  const { paths, issues: graphIssues } = joinPaths(entityNames, validJoins);
  for (const g of graphIssues) {
    const target = g.path.split('->')[1] ?? '';
    const table = layer.entities[target]?.table.name ?? target;
    push(
      'error',
      g.code,
      g.path,
      g.code === 'AMBIGUOUS_JOIN_PATH' ? `${g.message}; create a role entity over ${table} for each path` : g.message,
    );
  }

  // Time via and timeBased rules.
  if (opts.catalog) {
    const columnTypes = new Map<string, string>();
    for (const [name, e] of Object.entries(layer.entities)) {
      for (const c of opts.catalog.columns) {
        if (c.schema === e.table.schema && c.table === e.table.name) {
          columnTypes.set(`${name}.${c.column}`, c.dataType);
        }
      }
    }
    const stubLoaded: Pick<LoadedLayer, 'layer' | 'paths'> = { layer, paths };
    for (const [name, e] of Object.entries(layer.entities)) {
      if (e.time && 'via' in e.time && timeColumn(stubLoaded, name) === null) {
        push(
          'error',
          'TIME_INVALID',
          `/entities/${name}/time`,
          `"via: ${e.time.via}" must name a joined entity with its own time column`,
        );
      }
    }
    for (const [name, m] of Object.entries(layer.metrics)) {
      const entity = metricEntity(layer, m);
      if (!entity || !layer.entities[entity]) continue;
      const t = timeColumn(stubLoaded, entity);
      if (m.timeBased && !t) {
        push('error', 'TIME_INVALID', `/metrics/${name}`, `time-based metric needs a time column on "${entity}"`);
      }
      if (!m.timeBased && layer.entities[entity]?.time !== null) {
        push(
          'error',
          'TIME_INVALID',
          `/metrics/${name}`,
          `"${name}" is not time-based but "${entity}" has a time column`,
        );
      }
    }
  }

  // Excluded column usage check (requires overrideReason).
  const lookupColClass = (entityName: string, colName: string) => {
    const entity = layer.entities[entityName];
    const catCol = entity
      ? opts.catalog?.columns.find(
          (c) => c.schema === entity.table.schema && c.table === entity.table.name && c.column === colName,
        )
      : undefined;
    const tableKey = entity ? `${entity.table.schema}.${entity.table.name}` : '';
    const profCol = opts.profile?.tables[tableKey]?.columns[colName];
    return classifyColumn(
      {
        name: colName,
        dataType: catCol?.dataType ?? 'text',
        sqlType: catCol?.dataType ?? 'text',
      },
      profCol,
    );
  };

  for (const [name, d] of Object.entries(layer.dimensions)) {
    const cols = d.columns ?? (d.column ? [d.column] : []);
    for (const col of cols) {
      const cls = lookupColClass(d.entity, col);
      if (cls.classification === 'excluded' && !d.overrideReason) {
        push(
          'error',
          'EXCLUDED_COLUMN_USED',
          `/dimensions/${name}`,
          `dimension "${name}" uses excluded column "${d.entity}.${col}" (${cls.reasons.join('; ')}) without overrideReason`,
        );
      }
    }
  }

  for (const [name, m] of Object.entries(layer.metrics)) {
    if (m.type !== 'aggregate') continue;
    const cols: string[] = [];
    if (m.expr !== null && m.expr !== undefined) {
      cols.push(...exprColumns(m.expr, `/metrics/${name}/expr`, () => undefined));
    }
    for (const f of m.filters ?? []) cols.push(f.column);
    for (const col of [...new Set(cols)]) {
      const cls = lookupColClass(m.entity, col);
      if (cls.classification === 'excluded' && !m.overrideReason) {
        push(
          'error',
          'EXCLUDED_COLUMN_USED',
          `/metrics/${name}`,
          `metric "${name}" uses excluded column "${m.entity}.${col}" (${cls.reasons.join('; ')}) without overrideReason`,
        );
      }
    }
  }

  // Missing descriptions or synonyms on approved metrics + duplicate metric synonyms.
  const synonymOwners = new Map<string, string[]>();
  for (const [name, m] of Object.entries(layer.metrics)) {
    if (m.status === 'approved') {
      if (!m.description.trim()) {
        push(
          'warning',
          'MISSING_DESCRIPTION',
          `/metrics/${name}/description`,
          `approved metric "${name}" has an empty description`,
        );
      }
      if (m.synonyms.length === 0) {
        push('warning', 'MISSING_SYNONYMS', `/metrics/${name}/synonyms`, `approved metric "${name}" has no synonyms`);
      }
    }
    for (const s of m.synonyms) {
      const k = s.trim().toLowerCase();
      if (!k) continue;
      synonymOwners.set(k, [...(synonymOwners.get(k) ?? []), name]);
    }
    if (m.type === 'ratio') {
      push(
        'note',
        'RATIO_DENOMINATOR_ZERO',
        `/metrics/${name}`,
        `ratio metric "${name}" divides by "${m.denominator}" (compiled with NULLIF(..., 0); returns null if zero)`,
      );
    }
  }
  for (const [syn, owners] of synonymOwners) {
    if (owners.length > 1) {
      push('warning', 'DUPLICATE_SYNONYM', '/metrics', `synonym "${syn}" is shared by metrics: ${owners.join(', ')}`);
    }
  }

  // Dimension label collisions & live cardinality > maxValuesInPrompt on open dimensions.
  const dimLabels = new Map<string, string[]>();
  for (const [name, d] of Object.entries(layer.dimensions)) {
    const lk = d.label.trim().toLowerCase();
    dimLabels.set(lk, [...(dimLabels.get(lk) ?? []), name]);

    if (!d.sensitive && d.column && opts.profile) {
      const ent = layer.entities[d.entity];
      const tk = ent ? `${ent.table.schema}.${ent.table.name}` : '';
      const distinct = opts.profile.tables[tk]?.columns[d.column]?.distinctCount ?? null;
      if (distinct !== null && distinct > d.maxValuesInPrompt) {
        push(
          'warning',
          'OPEN_DIM_CARDINALITY',
          `/dimensions/${name}`,
          `open dimension "${name}" has ${distinct} distinct values (> maxValuesInPrompt ${d.maxValuesInPrompt}); prompt will show count only`,
        );
      }
    }
  }
  for (const [label, dims] of dimLabels) {
    if (dims.length > 1) {
      push(
        'warning',
        'DIMENSION_LABEL_COLLISION',
        '/dimensions',
        `dimension label "${label}" is shared by: ${dims.join(', ')}`,
      );
    }
  }

  // Base filters on joined entities (note) & global tables list (warning in shared_rls).
  const joinTargets = new Set(layer.joins.map((j) => j.to));
  for (const [name, e] of Object.entries(layer.entities)) {
    if (e.baseFilters.length > 0 && joinTargets.has(name)) {
      push(
        'note',
        'BASE_FILTER_ON_JOINED_ENTITY',
        `/entities/${name}/baseFilters`,
        `entity "${name}" has baseFilters and is joined from other entities; those filters apply whenever a query joins "${name}"`,
      );
    }
  }
  if (layer.tenancy.mode === 'shared_rls') {
    const globals = Object.entries(layer.entities)
      .filter(([, e]) => e.tenantScope === 'global')
      .map(([n]) => n);
    if (globals.length > 0) {
      push('warning', 'GLOBAL_TABLES', '/entities', `global entities (shared across tenants): ${globals.join(', ')}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    notes,
    needsDecisionCount,
  };
}
