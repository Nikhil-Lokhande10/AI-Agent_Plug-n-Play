import type { PackManifest, PackModule, ToolHandler } from '@wingman/pack-kit';
import type { Dataset } from '@wingman/shared';
import manifestJson from '../in.pdrl.agent/manifest.json' with { type: 'json' };
import { recommendChart } from './recommend.js';
import { assertSafeSpec } from './safe-spec.js';

export { type ChartSpec, recommendChart, VEGA_LITE_SCHEMA } from './recommend.js';
export { assertSafeSpec } from './safe-spec.js';

// The JSON import widens literals; the loader validates the file itself (validateManifest).
export const manifest = manifestJson as unknown as PackManifest;

const recommend: ToolHandler = async (input) => {
  const ds = input as Dataset;
  const spec = recommendChart(ds);
  if (spec) assertSafeSpec(spec);
  return {
    status: 'ok',
    blocks: spec ? [{ type: 'chart', datasetId: ds.id, library: 'vega-lite', spec }] : [],
    auditDetails: {
      chart: spec ? ('mark' in spec ? spec.mark.type : 'grouped_bar') : 'none',
      rowCount: ds.rowCount,
    },
  };
};

export const tools: PackModule['tools'] = { recommend_chart: recommend };

const SAMPLE: Dataset = {
  id: 'ds_selftest',
  columns: [
    { key: 'category', label: 'Category', kind: 'dimension', dataType: 'string', unit: null, decimals: null },
    { key: 'total_hours', label: 'Total hours', kind: 'measure', dataType: 'number', unit: 'h', decimals: 1 },
  ],
  rows: [
    ['A', 2],
    ['B', 1],
  ],
  rowCount: 2,
  truncated: false,
  meta: { grain: null, orderBy: null },
};

export const selfTest: PackModule['selfTest'] = async () => {
  const spec = recommendChart(SAMPLE);
  let safe = true;
  try {
    assertSafeSpec(spec);
  } catch {
    safe = false;
  }
  const checks = [
    { name: 'recommends a bar chart for a sample dataset', ok: !!spec && 'mark' in spec && spec.mark.type === 'bar' },
    { name: 'the sample spec is safe', ok: safe },
  ];
  return { ok: checks.every((c) => c.ok), checks };
};

export const chartsPack: PackModule = { manifest, tools, selfTest };
