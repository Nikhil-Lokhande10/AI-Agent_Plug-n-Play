import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createDataPool } from '@wingman/broker';
import { SENTINEL_NOTE, SENTINEL_PILOT, TENANTS } from '@wingman/demo';
import { startTestDatabase, type TestDatabase } from '@wingman/demo/testing';
import type { ChatModel } from '@wingman/llm';
import { metricEntity, parseLayerShape } from '@wingman/semantic';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { draftLayer, labelDraftWithModel } from '../src/draft.js';
import { checkSource, introspectDatabase, profileDatabase } from '../src/source.js';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const DEMO_LAYER_PATH = resolve(ROOT, 'deploy', 'dev', 'semantic', 'demo-ops.yaml');

describe('12 §2.9 draft quality on demo_ops', () => {
  let db: TestDatabase;
  let readerPool: pg.Pool;

  beforeAll(async () => {
    db = await startTestDatabase({ scale: 0.2 });
    readerPool = createDataPool(db.url('wingman_reader', 'demo_ops'));
  }, 180_000);

  afterAll(async () => {
    await readerPool?.end();
    await db?.stop();
  });

  test('meets all 12 §2.9 entities, joins, tenancy, unfiltered metrics, classification, and sentinel leak targets', async () => {
    const catalog = await introspectDatabase(readerPool);
    const krishi = TENANTS.find((t) => t.slug === 'krishi')!;
    const profile = await profileDatabase(readerPool, catalog, {
      tenancy: { mode: 'shared_rls', setting: 'app.tenant', keyType: 'uuid' },
      tenantKey: krishi.id,
      sampleLimit: 10_000,
    });

    const draft = draftLayer(catalog, profile, {
      sourceId: 'demo-ops',
      tenantColumn: 'operator_id',
    });

    const hand = parseLayerShape(readFileSync(DEMO_LAYER_PATH, 'utf8'));

    // 1. Entities >= 80% matched by table
    const draftedTables = new Set(Object.values(draft.layer.entities).map((e) => `${e.table.schema}.${e.table.name}`));
    const handEntities = Object.values(hand.entities);
    const matchedEntities = handEntities.filter((e) => draftedTables.has(`${e.table.schema}.${e.table.name}`)).length;
    const entityRate = matchedEntities / handEntities.length;
    expect(entityRate).toBeGreaterThanOrEqual(0.8);

    // 2. Tenancy: shared_rls with operator_id; operators treated as tenant table, not join target
    expect(draft.layer.tenancy).toEqual({ mode: 'shared_rls', setting: 'app.tenant', keyType: 'uuid' });
    expect(draft.layer.entities.operators).toBeUndefined();
    expect(draft.layer.joins.some((j) => j.to === 'operators')).toBe(false);

    // 3. Joins >= 80% matched by column pairs
    const joinSig = (fromTable: string, toTable: string, on: { fromColumn: string; toColumn: string }[]) =>
      `${fromTable}->${toTable}:${on
        .map((o) => `${o.fromColumn}=${o.toColumn}`)
        .sort()
        .join(',')}`;

    const draftedJoinSigs = new Set(
      draft.layer.joins.map((j) => {
        const f = draft.layer.entities[j.from]!;
        const t = draft.layer.entities[j.to]!;
        return joinSig(`${f.table.schema}.${f.table.name}`, `${t.table.schema}.${t.table.name}`, j.on);
      }),
    );
    const handJoinSigs = hand.joins.map((j) => {
      const f = hand.entities[j.from]!;
      const t = hand.entities[j.to]!;
      return joinSig(`${f.table.schema}.${f.table.name}`, `${t.table.schema}.${t.table.name}`, j.on);
    });
    const matchedJoins = handJoinSigs.filter((s) => draftedJoinSigs.has(s)).length;
    const joinRate = matchedJoins / handJoinSigs.length;
    expect(joinRate).toBeGreaterThanOrEqual(0.8);

    // 4. Unfiltered aggregate metrics >= 80% matched by (table, agg, column)
    const metricSig = (layer: typeof hand, m: (typeof hand.metrics)[string]) => {
      if (m.type !== 'aggregate') return null;
      const ent = layer.entities[metricEntity(layer, m)!]!;
      const tbl = `${ent.table.schema}.${ent.table.name}`;
      if (
        m.agg === 'count' &&
        (!m.expr ||
          (typeof m.expr === 'object' &&
            'column' in m.expr &&
            (m.expr as { column: string }).column === ent.primaryKey[0]))
      ) {
        return `${tbl}|count|*`;
      }
      if (m.expr && typeof m.expr === 'object' && 'column' in m.expr) {
        return `${tbl}|${m.agg}|${String((m.expr as { column: string }).column)}`;
      }
      return null;
    };
    const draftedMetricSigs = new Set(
      Object.values(draft.layer.metrics)
        .map((m) => metricSig(draft.layer, m))
        .filter(Boolean),
    );
    const handUnfiltered = Object.values(hand.metrics).filter(
      (m) =>
        m.type === 'aggregate' &&
        (m.filters?.length ?? 0) === 0 &&
        (!m.expr || (typeof m.expr === 'object' && 'column' in m.expr)),
    );
    const handFilteredRatioOrExpr = Object.values(hand.metrics).length - handUnfiltered.length;
    const matchedMetrics = handUnfiltered.filter((m) => draftedMetricSigs.has(metricSig(hand, m))).length;
    const metricRate = matchedMetrics / handUnfiltered.length;
    expect(metricRate).toBeGreaterThanOrEqual(0.8);
    expect(handFilteredRatioOrExpr).toBeGreaterThan(0);

    // 5. Column classifications + omitted from draft
    expect(draft.classifications.pilots?.name?.classification).toBe('sensitive');
    expect(draft.classifications.incidents?.notes?.classification).toBe('excluded');
    expect(draft.layer.dimensions).not.toHaveProperty('notes');

    // 6. Model labelling call does not see sentinels or excluded column `notes`
    const capturedPrompts: string[] = [];
    const mockLabelModel: ChatModel = {
      provider: 'scripted',
      model: 'mock-local',
      async complete(req) {
        capturedPrompts.push(req.messages.map((m) => m.content).join('\n'));
        return {
          text: '{}',
          json: {},
          usage: { inputTokens: 1, outputTokens: 1 },
          latencyMs: 1,
          provider: 'scripted',
          model: 'mock-local',
        };
      },
    };
    await labelDraftWithModel(draft, catalog, mockLabelModel);

    // 7. Zero sentinel leaks across catalog, profile, draft YAML, and labelling calls
    const catalogJson = JSON.stringify(catalog);
    const profileJson = JSON.stringify(profile);
    const promptsJoined = capturedPrompts.join('\n');
    for (const sentinel of [SENTINEL_PILOT, SENTINEL_NOTE]) {
      expect(catalogJson).not.toContain(sentinel);
      expect(profileJson).not.toContain(sentinel);
      expect(draft.yamlText).not.toContain(sentinel);
      expect(promptsJoined).not.toContain(sentinel);
    }
    expect(promptsJoined).not.toContain('"notes"');

    // Print metrics cleanly for PROGRESS.md reporting
    console.info(
      `12 §2.9 draft-quality metrics: entities ${matchedEntities}/${handEntities.length} (${(entityRate * 100).toFixed(0)}%) | joins ${matchedJoins}/${handJoinSigs.length} (${(joinRate * 100).toFixed(0)}%) | unfiltered metrics ${matchedMetrics}/${handUnfiltered.length} (${(metricRate * 100).toFixed(0)}%) | added by hand: ${handFilteredRatioOrExpr}`,
    );

    // 8. checkSource on live demo-ops passes reader-role, lint, and ANALYZE check
    const check = await checkSource({
      sourceId: 'demo-ops',
      url: db.url('wingman_reader', 'demo_ops'),
      layerPath: DEMO_LAYER_PATH,
      tenants: TENANTS.map((t) => ({ slug: t.slug, dataTenantKey: t.id })),
    });
    expect(check.ok).toBe(true);
    expect(check.connectionOk).toBe(true);
  });
});
