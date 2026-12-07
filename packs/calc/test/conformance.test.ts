import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type BrokerHandle, invokeTool, runConformance, type ToolContext, validateManifest } from '@wingman/pack-kit';
import { createLogger, type Dataset, fixedClock } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { calcPack } from '../src/index.js';
import { executor, sales, stores } from './fixtures.js';

const packDir = join(import.meta.dirname, '..');
const ctx: Omit<ToolContext, 'runId'> = {
  tenant: { id: 't', dataKey: 'k' },
  user: { ref: 'u' },
  locale: 'en-US',
  clock: fixedClock('2026-11-15T10:00:00+05:30'),
  logger: createLogger({ level: 'silent' }),
  config: {},
  broker: { sourceName: 'x' } as unknown as BrokerHandle,
  executor,
  signal: new AbortController().signal,
};

interface Item {
  id: string;
  tool: string;
  input: Record<string, unknown>;
  expect: { value?: number; tolerance?: number; refused?: boolean; rows?: unknown[][]; rowCount?: number };
}
const DATASETS: Record<string, Dataset> = { sales, stores };
const golden = parse(readFileSync(join(packDir, 'evals/calc-golden.yaml'), 'utf8')) as { items: Item[] };
/** Replace dataset names in an item's input with the fixture datasets. */
const resolve = (input: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(input).map(([k, v]) => [k, ['dataset', 'left', 'right'].includes(k) ? DATASETS[v as string] : v]),
  );
const loaded = () => {
  const v = validateManifest(packDir);
  if (!v.ok) throw new Error(v.errors.map((e) => e.message).join('; '));
  return { manifest: v.manifest, schemas: v.schemas, module: calcPack };
};

describe('calc pack conformance', () => {
  it('passes runConformance; pure tools; the broker never reaches it; the executor does', async () => {
    const fixtures = golden.items.map((i) => ({ tool: i.tool, input: resolve(i.input) }));
    const res = await runConformance(packDir, { module: calcPack, fixtures, ctx });
    expect(res.checks.filter((c) => !c.ok)).toEqual([]);
    expect(res.checks).toContainEqual({ name: 'no broker without a connection permission', ok: true });
    expect(res.checks.some((c) => c.name === 'no executor without the executor permission')).toBe(false);
  });

  it('a malformed expression is rejected by the schema before the tool runs', async () => {
    const pack = loaded();
    for (const bad of [
      { expression: { fn: 'eval', args: [{ num: 1 }] } },
      { expression: { num: '1+1' } },
      { expression: { fn: 'add', args: [{ num: 1 }, { sql: 'SELECT 1' }] } },
      { expression: { convert: { num: 1 }, from: 'km', to: 'parsec' } },
      { expression: { fn: 'add', args: [] } },
    ])
      await expect(invokeTool(pack, 'calculate', bad, { ...ctx, runId: 'r' })).rejects.toMatchObject({
        code: 'REQUEST_INVALID',
      });
  });
});

describe('calc golden set (evals/calc-golden.yaml)', () => {
  it.each(golden.items.map((i) => [i.id, i] as const))('%s', async (_id, item) => {
    const r = await invokeTool(loaded(), item.tool, resolve(item.input), { ...ctx, runId: item.id });
    const e = item.expect;
    if (e.refused) {
      expect(r.status).toBe('refused');
      expect(r.blocks[0]?.type).toBe('refusal');
      return;
    }
    expect(r.status).toBe('ok');
    if (e.value !== undefined) {
      const kpi = r.blocks.find((b) => b.type === 'kpi') as { value: number };
      expect(Math.abs(kpi.value - e.value)).toBeLessThanOrEqual(e.tolerance ?? 1e-9);
    }
    if (e.rows) expect(r.dataset?.rows).toEqual(e.rows);
    if (e.rowCount !== undefined) expect(r.dataset?.rowCount).toBe(e.rowCount);
    expect(JSON.stringify(r.auditDetails)).not.toMatch(/North|South|1000|1440/); // no values in audit details
  });
});
