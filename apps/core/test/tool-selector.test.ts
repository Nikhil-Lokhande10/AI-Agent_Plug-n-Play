import { join } from 'node:path';
import { validateManifest, validatePackSet } from '@wingman/pack-kit';
import { describe, expect, it } from 'vitest';
import { findHome, loadRegistry, type Registry, selectTools } from '../src/index.js';

// T3.10: at most 20 tools per model call; overlapping tool descriptions fail CI.
const root = findHome();

describe('tool selector (T3.10)', () => {
  it('no two tools of the first-party packs overlap (TOOL_OVERLAP fails CI)', () => {
    const manifests = ['sql', 'charts', 'calc'].map((p) => {
      const v = validateManifest(join(root, 'packs', p));
      if (!v.ok) throw new Error(`${p}: ${v.errors.map((e) => e.message).join('; ')}`);
      return v.manifest;
    });
    expect(validatePackSet(manifests)).toEqual([]);
  });

  it('role tools first, then by shared words, never more than 20', async () => {
    const registry = await loadRegistry(['sql', 'charts', 'calc'], root, { charts: {}, calc: {} });
    const pick = (q: string) => selectTools(q, registry).map((t) => `${t.pack}/${t.tool}`);
    const first = pick('Pivot revenue with months as rows and stores as columns');
    expect(first.slice(0, 3)).toEqual(['sql/query_metric', 'sql/list_metrics', 'charts/recommend_chart']);
    expect(first[3]).toBe('calc/pivot');
    expect(pick('What is the median and percentile of this column?')[3]).toBe('calc/column_stats');
    expect(pick('Join the two tables on store')[3]).toBe('calc/join');

    // A wide installation: 40 extra tools are cut to 20 in total, role tools kept.
    const fake = Array.from({ length: 40 }, (_, i) => ({ name: `tool_${i}`, description: `does thing number ${i}` }));
    const wide = {
      ...registry,
      packs: [...registry.packs, { name: 'extra', manifest: { tools: fake } }],
    } as unknown as Registry;
    const picked = selectTools('thing number 7', wide).map((t) => `${t.pack}/${t.tool}`);
    expect(picked).toHaveLength(20);
    expect(picked.slice(0, 3)).toEqual(['sql/query_metric', 'sql/list_metrics', 'charts/recommend_chart']);
    expect(picked).toContain('extra/tool_7');
  });
});
