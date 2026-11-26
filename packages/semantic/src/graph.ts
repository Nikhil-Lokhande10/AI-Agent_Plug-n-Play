import type { Dimension, Join } from './types.js';

export interface GraphIssue {
  code: 'JOIN_CYCLE' | 'AMBIGUOUS_JOIN_PATH';
  path: string;
  message: string;
}

/**
 * Every many-to-one path from each entity. A target reached by two distinct paths is ambiguous;
 * an edge back onto the current path is a cycle.
 */
export function joinPaths(entities: string[], joins: Join[]) {
  const out = new Map<string, Join[]>();
  for (const j of joins) out.set(j.from, [...(out.get(j.from) ?? []), j]);
  const issues: GraphIssue[] = [];
  const paths = new Map<string, Map<string, Join[]>>();

  for (const start of entities) {
    const found = new Map<string, Join[][]>();
    const walk = (node: string, path: Join[], onPath: Set<string>) => {
      for (const j of out.get(node) ?? []) {
        if (onPath.has(j.to)) {
          issues.push({
            code: 'JOIN_CYCLE',
            path: `joins/${j.from}->${j.to}`,
            message: `joins form a cycle through "${j.to}"`,
          });
          continue;
        }
        const next = [...path, j];
        found.set(j.to, [...(found.get(j.to) ?? []), next]);
        walk(j.to, next, new Set([...onPath, j.to]));
      }
    };
    walk(start, [], new Set([start]));
    const unique = new Map<string, Join[]>();
    for (const [target, ps] of found) {
      if (ps.length > 1)
        issues.push({
          code: 'AMBIGUOUS_JOIN_PATH',
          path: `joins/${start}->${target}`,
          message: `"${start}" reaches "${target}" by ${ps.length} different paths`,
        });
      else unique.set(target, ps[0]!);
    }
    paths.set(start, unique);
  }
  // A cycle is found once per entity on it; report each edge once.
  const seen = new Set<string>();
  return { paths, issues: issues.filter((i) => !seen.has(i.path + i.code) && seen.add(i.path + i.code)) };
}

export function reachableDimensions(
  entities: string[],
  paths: Map<string, Map<string, Join[]>>,
  dimensions: Record<string, Dimension>,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const e of entities) {
    const reach = new Set([e, ...(paths.get(e)?.keys() ?? [])]);
    out.set(
      e,
      new Set(
        Object.entries(dimensions)
          .filter(([, d]) => reach.has(d.entity))
          .map(([n]) => n),
      ),
    );
  }
  return out;
}
