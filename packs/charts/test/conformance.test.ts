import { join } from 'node:path';
import { type BrokerHandle, invokeTool, runConformance, type ToolContext, validateManifest } from '@wingman/pack-kit';
import { createLogger, fixedClock } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import { chartsPack } from '../src/index.js';
import { RULE_ROWS } from './datasets.js';

const packDir = join(import.meta.dirname, '..');
const ctx: Omit<ToolContext, 'runId'> = {
  tenant: { id: 't', dataKey: 'k' },
  user: { ref: 'u' },
  locale: 'en-IN',
  clock: fixedClock('2026-11-15T10:00:00+05:30'),
  logger: createLogger({ level: 'silent' }),
  config: {},
  broker: { sourceName: 'x' } as unknown as BrokerHandle,
  signal: new AbortController().signal,
};
const fixtures = Object.values(RULE_ROWS).map((input) => ({ tool: 'recommend_chart', input }));

describe('charts pack conformance (02 §7.7)', () => {
  it('passes runConformance with one dataset per rule-table row, and no broker reaches the tool', async () => {
    const res = await runConformance(packDir, { module: chartsPack, fixtures, ctx });
    expect(res.checks.filter((c) => !c.ok)).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.checks).toContainEqual({ name: 'no broker without a connection permission', ok: true });
  });

  it('returns one chart block or none, with audit details that carry no row values', async () => {
    const v = validateManifest(packDir);
    if (!v.ok) throw new Error('manifest must validate');
    const pack = { manifest: v.manifest, schemas: v.schemas, module: chartsPack };
    const bar = await invokeTool(pack, 'recommend_chart', RULE_ROWS.bar, { ...ctx, runId: 'r' });
    expect(bar.blocks).toEqual([
      { type: 'chart', datasetId: 'ds_test', library: 'vega-lite', spec: expect.any(Object) },
    ]);
    expect(bar.auditDetails).toEqual({ chart: 'bar', rowCount: 5 });
    const kpi = await invokeTool(pack, 'recommend_chart', RULE_ROWS.kpi, { ...ctx, runId: 'r' });
    expect(kpi).toEqual({ status: 'ok', blocks: [], auditDetails: { chart: 'none', rowCount: 1 } });
  });
});
