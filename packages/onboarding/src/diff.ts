import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLayerShape, type SemanticLayer } from '@wingman/semantic';
import canonicalize from 'canonicalize';
import { parse } from 'yaml';
import type { DiffChange, DiffResult, ImpactedEvalItem } from './types.js';

function eq(a: unknown, b: unknown): boolean {
  return canonicalize(a) === canonicalize(b);
}

function fieldDiffs(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  return keys.filter((k) => !eq(a[k], b[k]));
}

function diffRecord(
  kind: DiffChange['kind'],
  a: Record<string, Record<string, unknown>>,
  b: Record<string, Record<string, unknown>>,
  out: DiffChange[],
): void {
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  for (const name of names) {
    const left = a[name];
    const right = b[name];
    if (!left) out.push({ kind, name, change: 'added', details: [] });
    else if (!right) out.push({ kind, name, change: 'removed', details: [] });
    else if (!eq(left, right)) {
      out.push({ kind, name, change: 'changed', details: fieldDiffs(left, right) });
    }
  }
}

/** 12 §2.7: semantic diff between two v2 layers, plus optional golden eval impact check. */
export function diffLayers(yamlA: string, yamlB: string, evalsDir?: string): DiffResult {
  const a: SemanticLayer = parseLayerShape(yamlA);
  const b: SemanticLayer = parseLayerShape(yamlB);
  const changes: DiffChange[] = [];

  if (!eq(a.calendar, b.calendar)) {
    changes.push({
      kind: 'calendar',
      name: 'calendar',
      change: 'changed',
      details: fieldDiffs(
        a.calendar as unknown as Record<string, unknown>,
        b.calendar as unknown as Record<string, unknown>,
      ),
    });
  }
  if (!eq(a.tenancy, b.tenancy)) {
    changes.push({
      kind: 'tenancy',
      name: 'tenancy',
      change: 'changed',
      details: fieldDiffs(
        a.tenancy as unknown as Record<string, unknown>,
        b.tenancy as unknown as Record<string, unknown>,
      ),
    });
  }

  diffRecord(
    'entity',
    a.entities as unknown as Record<string, Record<string, unknown>>,
    b.entities as unknown as Record<string, Record<string, unknown>>,
    changes,
  );

  const joinsA = Object.fromEntries(a.joins.map((j) => [j.name, j as unknown as Record<string, unknown>]));
  const joinsB = Object.fromEntries(b.joins.map((j) => [j.name, j as unknown as Record<string, unknown>]));
  diffRecord('join', joinsA, joinsB, changes);

  diffRecord(
    'metric',
    a.metrics as unknown as Record<string, Record<string, unknown>>,
    b.metrics as unknown as Record<string, Record<string, unknown>>,
    changes,
  );
  diffRecord(
    'dimension',
    a.dimensions as unknown as Record<string, Record<string, unknown>>,
    b.dimensions as unknown as Record<string, Record<string, unknown>>,
    changes,
  );

  if (!eq(a.examples, b.examples)) {
    changes.push({
      kind: 'examples',
      name: 'examples',
      change: 'changed',
      details: [`${a.examples.length} -> ${b.examples.length}`],
    });
  }

  const impactedEvals: ImpactedEvalItem[] = [];
  if (evalsDir && existsSync(evalsDir)) {
    const affectedMetrics = new Set(
      changes
        .filter((c) => c.kind === 'metric' && (c.change === 'removed' || c.change === 'changed'))
        .map((c) => c.name),
    );
    const affectedDims = new Set(
      changes
        .filter((c) => c.kind === 'dimension' && (c.change === 'removed' || c.change === 'changed'))
        .map((c) => c.name),
    );
    if (affectedMetrics.size > 0 || affectedDims.size > 0) {
      const files = readdirSync(evalsDir)
        .filter((f) => /\.ya?ml$/.test(f))
        .sort();
      for (const f of files) {
        const doc = parse(readFileSync(join(evalsDir, f), 'utf8')) as {
          items?: {
            id?: string;
            expected?: { request?: unknown };
            turns?: { expected?: { request?: unknown } }[];
          }[];
        } | null;
        for (const item of doc?.items ?? []) {
          const requests = [item.expected?.request, ...(item.turns?.map((t) => t.expected?.request) ?? [])].filter(
            (r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'),
          );
          const refs = new Set<string>();
          for (const req of requests) {
            for (const m of (req.metrics as string[] | undefined) ?? []) {
              if (affectedMetrics.has(m)) refs.add(`metric:${m}`);
            }
            for (const d of (req.dimensions as string[] | undefined) ?? []) {
              if (affectedDims.has(d)) refs.add(`dimension:${d}`);
            }
            for (const flt of (req.filters as { dimension?: string }[] | undefined) ?? []) {
              if (flt.dimension && affectedDims.has(flt.dimension)) refs.add(`dimension:${flt.dimension}`);
            }
            const ob = req.orderBy as { by?: string; name?: string } | null | undefined;
            if (ob?.by === 'metric' && ob.name && affectedMetrics.has(ob.name)) refs.add(`metric:${ob.name}`);
            if (ob?.by === 'dimension' && ob.name && affectedDims.has(ob.name)) refs.add(`dimension:${ob.name}`);
          }
          if (refs.size > 0 && item.id) {
            impactedEvals.push({ file: f, id: item.id, references: [...refs].sort() });
          }
        }
      }
    }
  }

  return { changes, impactedEvals };
}
