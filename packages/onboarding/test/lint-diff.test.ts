import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatModel } from '@wingman/llm';
import { fixedClock } from '@wingman/shared';
import { describe, expect, test } from 'vitest';
import { diffLayers } from '../src/diff.js';
import { draftLayer, labelDraftWithModel } from '../src/draft.js';
import { buildEvalTemplateCsv, importEvalCsv } from '../src/eval-tools.js';
import { lintLayer } from '../src/lint.js';
import { addSourceConfig, applyRlsScript, generateRlsScript } from '../src/source.js';
import type { DatabaseProfile, IntrospectedCatalog } from '../src/types.js';

const syntheticCatalog: IntrospectedCatalog = {
  version: 1,
  server: { version: '18.0' },
  database: { timezone: 'UTC', extensions: [] },
  schemas: ['public'],
  excluded: [],
  tables: [
    {
      schema: 'public',
      name: 'tenants',
      kind: 'r',
      owner: 'postgres',
      rlsEnabled: true,
      rlsForced: true,
      reloptions: [],
      partitionParent: null,
      partitionChildren: [],
      comment: null,
      tuplesEstimate: 3,
      columns: [
        {
          name: 'id',
          sqlType: 'uuid',
          dataType: 'uuid',
          typmod: -1,
          nullable: false,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
        {
          name: 'name',
          sqlType: 'text',
          dataType: 'text',
          typmod: -1,
          nullable: false,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
      ],
      primaryKey: ['id'],
      uniqueKeys: [['id']],
      foreignKeys: [],
      indexes: [],
      policies: [],
      privileges: { select: true, insert: false, update: false, delete: false },
    },
    {
      schema: 'public',
      name: 'addresses',
      kind: 'r',
      owner: 'postgres',
      rlsEnabled: false,
      rlsForced: false,
      reloptions: [],
      partitionParent: null,
      partitionChildren: [],
      comment: 'Address book',
      tuplesEstimate: 50,
      columns: [
        {
          name: 'id',
          sqlType: 'bigint',
          dataType: 'bigint',
          typmod: -1,
          nullable: false,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
        {
          name: 'city',
          sqlType: 'text',
          dataType: 'text',
          typmod: -1,
          nullable: false,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
      ],
      primaryKey: ['id'],
      uniqueKeys: [['id']],
      foreignKeys: [],
      indexes: [],
      policies: [],
      privileges: { select: true, insert: false, update: false, delete: false },
    },
    {
      schema: 'public',
      name: 'orders',
      kind: 'p',
      owner: 'postgres',
      rlsEnabled: true,
      rlsForced: true,
      reloptions: [],
      partitionParent: null,
      partitionChildren: [{ schema: 'public', name: 'orders_2026' }],
      comment: null,
      tuplesEstimate: 100,
      columns: [
        {
          name: 'id',
          sqlType: 'bigint',
          dataType: 'bigint',
          typmod: -1,
          nullable: false,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
        {
          name: 'org_id',
          sqlType: 'uuid',
          dataType: 'uuid',
          typmod: -1,
          nullable: false,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
        {
          name: 'first_name',
          sqlType: 'text',
          dataType: 'text',
          typmod: -1,
          nullable: false,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
        {
          name: 'last_name',
          sqlType: 'text',
          dataType: 'text',
          typmod: -1,
          nullable: false,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
        {
          name: 'billing_addr_id',
          sqlType: 'bigint',
          dataType: 'bigint',
          typmod: -1,
          nullable: true,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
        {
          name: 'shipping_addr_id',
          sqlType: 'bigint',
          dataType: 'bigint',
          typmod: -1,
          nullable: true,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
        {
          name: 'ordered_at',
          sqlType: 'timestamp without time zone',
          dataType: 'timestamp without time zone',
          typmod: -1,
          nullable: false,
          defaultExpr: 'now()',
          comment: null,
          enumLabels: null,
        },
        {
          name: 'status_code',
          sqlType: 'integer',
          dataType: 'integer',
          typmod: -1,
          nullable: false,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
        {
          name: 'total_amt',
          sqlType: 'numeric(10,2)',
          dataType: 'numeric',
          typmod: -1,
          nullable: false,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
        {
          name: 'secret_token',
          sqlType: 'text',
          dataType: 'text',
          typmod: -1,
          nullable: true,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
      ],
      primaryKey: ['id'],
      uniqueKeys: [['id']],
      foreignKeys: [
        {
          name: 'orders_org_fk',
          columns: [{ fromColumn: 'org_id', toSchema: 'public', toTable: 'tenants', toColumn: 'id' }],
          nullable: false,
        },
        {
          name: 'orders_bill_fk',
          columns: [{ fromColumn: 'billing_addr_id', toSchema: 'public', toTable: 'addresses', toColumn: 'id' }],
          nullable: true,
        },
        {
          name: 'orders_ship_fk',
          columns: [{ fromColumn: 'shipping_addr_id', toSchema: 'public', toTable: 'addresses', toColumn: 'id' }],
          nullable: true,
        },
      ],
      indexes: [],
      policies: [],
      privileges: { select: true, insert: false, update: false, delete: false },
    },
    {
      schema: 'public',
      name: 'order_notes_view',
      kind: 'v',
      owner: 'postgres',
      rlsEnabled: false,
      rlsForced: false,
      reloptions: [],
      partitionParent: null,
      partitionChildren: [],
      comment: null,
      tuplesEstimate: 10,
      columns: [
        {
          name: 'org_id',
          sqlType: 'uuid',
          dataType: 'uuid',
          typmod: -1,
          nullable: false,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
        {
          name: 'created_ts',
          sqlType: 'bigint',
          dataType: 'bigint',
          typmod: -1,
          nullable: false,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
      ],
      primaryKey: [],
      uniqueKeys: [],
      foreignKeys: [
        {
          name: 'view_org_fk',
          columns: [{ fromColumn: 'org_id', toSchema: 'public', toTable: 'tenants', toColumn: 'id' }],
          nullable: false,
        },
      ],
      indexes: [],
      policies: [],
      privileges: { select: true, insert: false, update: false, delete: false },
    },
    {
      schema: 'public',
      name: 'shipments',
      kind: 'r',
      owner: 'postgres',
      rlsEnabled: true,
      rlsForced: true,
      reloptions: [],
      partitionParent: null,
      partitionChildren: [],
      comment: null,
      tuplesEstimate: 10,
      columns: [
        {
          name: 'id',
          sqlType: 'bigint',
          dataType: 'bigint',
          typmod: -1,
          nullable: false,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
        {
          name: 'org_id',
          sqlType: 'uuid',
          dataType: 'uuid',
          typmod: -1,
          nullable: false,
          defaultExpr: null,
          comment: null,
          enumLabels: null,
        },
      ],
      primaryKey: ['id'],
      uniqueKeys: [['id']],
      foreignKeys: [
        {
          name: 'ship_org_fk',
          columns: [{ fromColumn: 'org_id', toSchema: 'public', toTable: 'tenants', toColumn: 'id' }],
          nullable: false,
        },
      ],
      indexes: [],
      policies: [],
      privileges: { select: true, insert: false, update: false, delete: false },
    },
  ],
};

const syntheticProfile: DatabaseProfile = {
  version: 1,
  tenancy: 'shared_rls',
  tenant: 't1',
  sampleLimit: 10000,
  sampleMethod: 'first_n_deterministic',
  tables: {
    'public.addresses': {
      rowCount: 50,
      estimated: false,
      sampleRows: 50,
      columns: {
        city: {
          nullFraction: 0,
          nonNullCount: 50,
          distinctCount: 25,
          distinctSampled: false,
          min: null,
          max: null,
          avgLength: 8,
          patternHits: {},
          sampleRowCount: 50,
          epochKind: null,
        },
      },
    },
    'public.orders': {
      rowCount: 100,
      estimated: false,
      sampleRows: 100,
      columns: {
        first_name: {
          nullFraction: 0,
          nonNullCount: 100,
          distinctCount: 60,
          distinctSampled: false,
          min: null,
          max: null,
          avgLength: 6,
          patternHits: {},
          sampleRowCount: 100,
          epochKind: null,
        },
        last_name: {
          nullFraction: 0,
          nonNullCount: 100,
          distinctCount: 70,
          distinctSampled: false,
          min: null,
          max: null,
          avgLength: 7,
          patternHits: {},
          sampleRowCount: 100,
          epochKind: null,
        },
        ordered_at: {
          nullFraction: 0,
          nonNullCount: 100,
          distinctCount: 100,
          distinctSampled: false,
          min: '2026-01-01',
          max: '2026-10-01',
          avgLength: null,
          patternHits: {},
          sampleRowCount: 100,
          epochKind: null,
        },
        status_code: {
          nullFraction: 0,
          nonNullCount: 100,
          distinctCount: 3,
          distinctSampled: false,
          min: '0',
          max: '2',
          avgLength: null,
          patternHits: {},
          sampleRowCount: 100,
          epochKind: null,
        },
        total_amt: {
          nullFraction: 0,
          nonNullCount: 100,
          distinctCount: 90,
          distinctSampled: false,
          min: '10.00',
          max: '500.00',
          avgLength: null,
          patternHits: {},
          sampleRowCount: 100,
          epochKind: null,
        },
        secret_token: {
          nullFraction: 0.5,
          nonNullCount: 50,
          distinctCount: 50,
          distinctSampled: false,
          min: null,
          max: null,
          avgLength: 32,
          patternHits: {},
          sampleRowCount: 50,
          epochKind: null,
        },
      },
    },
    'public.order_notes_view': {
      rowCount: 10,
      estimated: false,
      sampleRows: 10,
      columns: {
        created_ts: {
          nullFraction: 0,
          nonNullCount: 10,
          distinctCount: 10,
          distinctSampled: false,
          min: '1700000000',
          max: '1760000000',
          avgLength: null,
          patternHits: {},
          sampleRowCount: 10,
          epochKind: 'epoch_s',
        },
      },
    },
  },
};

describe('draft, lint, diff, rls-script, and eval CSV tools', () => {
  test('draftLayer handles inferred shared_rls, composite name dims, timestamp_local, epoch_s, ambiguous joins, no-PK, currency', () => {
    const draft = draftLayer(
      syntheticCatalog,
      syntheticProfile,
      { sourceId: 'shop-db' },
      fixedClock('2026-12-01T00:00:00Z'),
    );
    expect(draft.layer.tenancy).toEqual({ mode: 'shared_rls', setting: 'app.tenant', keyType: 'uuid' });
    expect(draft.layer.entities.tenants).toBeUndefined();
    expect(draft.layer.entities.addresses?.tenantScope).toBe('global');
    expect(draft.layer.entities.orders?.time).toEqual({ column: 'ordered_at', type: 'timestamp_local' });
    expect(draft.layer.entities.order_notes_view?.time).toEqual({ column: 'created_ts', type: 'epoch_s' });
    // no-PK entity gets only count(*)
    expect(Object.keys(draft.layer.metrics).filter((k) => k.startsWith('order_notes_view'))).toEqual([
      'order_notes_view_count',
    ]);
    // paired first_name + last_name dimension
    expect(draft.layer.dimensions.orders_name?.columns).toEqual(['first_name', 'last_name']);
    expect(draft.layer.dimensions.orders_name?.sensitive).toBe(true);
    // excluded column omitted
    expect(draft.yamlText).not.toContain('secret_token');
    // ambiguous join noted
    const lint = lintLayer(draft.yamlText);
    expect(lint.errors.some((e) => e.code === 'AMBIGUOUS_JOIN_PATH')).toBe(true);
    expect(lint.warnings.some((w) => w.code === 'GLOBAL_TABLES')).toBe(true);
    expect(lint.needsDecisionCount).toBeGreaterThan(5);
  });

  test('addSourceConfig respects --confidential path and never embeds connection URL', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wg-src-'));
    try {
      const res = addSourceConfig({
        id: 'acme-db',
        dialect: 'postgresql',
        urlEnv: 'ACME_READER_URL',
        confidential: true,
        home: dir,
        deployDir: join(dir, 'deploy', 'dev'),
      });
      expect(res.path).toContain(join('local', 'sources', 'acme-db.yaml'));
      expect(res.yamlText).toContain('urlEnv: ACME_READER_URL');
      expect(res.yamlText).not.toContain('postgres://');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('lintLayer enforces SENSITIVE_MISSING and EXCLUDED_COLUMN_USED unless overrideReason is present', () => {
    const draft = draftLayer(
      {
        ...syntheticCatalog,
        tables: [syntheticCatalog.tables[1]!],
      },
      syntheticProfile,
      { sourceId: 'addr-only' },
    );
    const badSensitive = draft.yamlText.replace('sensitive: true', '# removed sensitive');
    expect(lintLayer(badSensitive).errors.some((e) => e.code === 'SENSITIVE_MISSING')).toBe(true);

    const withExcludedDim = `${draft.yamlText.replace('city:', 'password_hash:').replace('column: city', 'column: password_hash')}`;
    const res1 = lintLayer(withExcludedDim);
    expect(res1.errors.some((e) => e.code === 'EXCLUDED_COLUMN_USED')).toBe(true);
  });

  test('generateRlsScript emits PERMISSIVE + RESTRICTIVE guard policies, security_invoker, and partition revokes; applyRlsScript guards', async () => {
    const draft = draftLayer(
      syntheticCatalog,
      syntheticProfile,
      { sourceId: 'shop-db' },
      fixedClock('2026-12-01T00:00:00Z'),
    );
    const sql = generateRlsScript(draft.layer, syntheticCatalog, {
      readerRole: 'wingman_shop_reader',
      clock: fixedClock('2026-12-01T00:00:00Z'),
    });
    expect(sql).toContain("LOGIN PASSWORD :'reader_password' NOSUPERUSER NOBYPASSRLS");
    expect(sql).toContain('AS PERMISSIVE FOR SELECT');
    expect(sql).toContain('AS RESTRICTIVE FOR SELECT');
    expect(sql).toContain('SET (security_invoker = true)');
    expect(sql).toContain('REVOKE SELECT ON "public"."orders_2026"');

    await expect(
      applyRlsScript('postgres://x:y@127.0.0.1:5432/db', sql, {
        trial: false,
        readerRole: 'r',
        readerPassword: 'p',
        env: { WINGMAN_TRIAL_APPLY_APPROVED: '1' },
      }),
    ).rejects.toThrow(/trial: true/);

    await expect(
      applyRlsScript('postgres://x:y@127.0.0.1:5432/db', sql, {
        trial: true,
        readerRole: 'r',
        readerPassword: 'p',
        env: {},
      }),
    ).rejects.toThrow(/WINGMAN_TRIAL_APPLY_APPROVED/);
  });

  test('diffLayers detects field changes and impacted eval items, and eval CSV template/import round-trips', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wg-diff-'));
    try {
      const cat = { ...syntheticCatalog, tables: [syntheticCatalog.tables[1]!] };
      const d1 = draftLayer(cat, syntheticProfile, { sourceId: 'shop-db' });
      const yaml2 = d1.yamlText
        .replace('Addresses count', 'Address total')
        .replace('addresses_count:', 'addresses_total:');
      const evalDir = join(dir, 'evals');
      mkdirSync(evalDir, { recursive: true });
      writeFileSync(
        join(evalDir, 'shop.yaml'),
        `version: 1
clock: "2026-12-01T00:00:00Z"
semanticLayer: deploy/dev/semantic/shop.yaml
seedFingerprint: null
items:
  - id: q01
    split: dev
    tenant: t1
    category: count
    question: "How many addresses?"
    reviewed: true
    expected:
      outcome: answered
      ordered: false
      request:
        metrics: [addresses_count]
        dimensions: []
        filters: []
        timeRange: null
        timeGrain: null
        compare: null
        orderBy: null
        limit: null
      sql: "SELECT 1"
`,
      );
      const diff = diffLayers(d1.yamlText, yaml2, evalDir);
      expect(
        diff.changes.some((c) => c.kind === 'metric' && c.name === 'addresses_count' && c.change === 'removed'),
      ).toBe(true);
      expect(diff.impactedEvals).toEqual([{ file: 'shop.yaml', id: 'q01', references: ['metric:addresses_count'] }]);

      const csv = buildEvalTemplateCsv(d1.layer, 't1');
      expect(csv.split('\n')[0]).toBe('question,tenant_slug,asked_by_role,what_a_correct_answer_shows,priority,notes');
      const imp = importEvalCsv(csv, {
        semanticLayer: 'deploy/dev/semantic/shop.yaml',
        semanticLayerVersion: d1.layer.version,
        clock: '2026-12-01T00:00:00Z',
      });
      expect(imp.count).toBe(3);
      expect(imp.yamlText).toContain('origin: real');
      expect(imp.yamlText).toContain('request: TODO');
      expect(imp.yamlText).toContain('sql: TODO');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('labelDraftWithModel handles success, retry, fallback, and never leaks values/profile stats/excluded columns', async () => {
    const cat: IntrospectedCatalog = {
      ...syntheticCatalog,
      tables: [
        {
          ...syntheticCatalog.tables[1]!,
          columns: [
            ...syntheticCatalog.tables[1]!.columns,
            {
              name: 'secret_notes',
              sqlType: 'text',
              dataType: 'text',
              typmod: -1,
              nullable: true,
              defaultExpr: null,
              comment: 'SENTINEL_COMMENT_EXCLUDED',
              enumLabels: null,
            },
          ],
        },
      ],
    };
    const prof: DatabaseProfile = {
      ...syntheticProfile,
      tables: {
        'public.addresses': {
          rowCount: 98765,
          estimated: false,
          sampleRows: 98765,
          columns: {
            city: {
              nullFraction: 0.1234,
              nonNullCount: 98765,
              distinctCount: 42,
              distinctSampled: false,
              min: null,
              max: null,
              avgLength: 9.5,
              patternHits: {},
              sampleRowCount: 98765,
              epochKind: null,
            },
            secret_notes: {
              nullFraction: 0,
              nonNullCount: 98765,
              distinctCount: 5,
              distinctSampled: false,
              min: null,
              max: null,
              avgLength: 100,
              patternHits: {},
              sampleRowCount: 98765,
              epochKind: null,
            },
          },
        },
      },
    };
    const d = draftLayer(cat, prof, { sourceId: 'addr-test' });
    const prompts: string[] = [];
    let attempt = 0;

    const retryModel: ChatModel = {
      provider: 'scripted',
      model: 'mock',
      async complete(req) {
        prompts.push(req.messages.map((m) => m.content).join('\n'));
        attempt++;
        if (attempt === 1) {
          // Return invalid JSON (duplicate synonym matching a label)
          const bad = {
            entity: { label: 'Locations', description: 'Places' },
            metrics: { addresses_count: { label: 'Address count', description: 'Total', synonyms: ['Locations'] } },
            dimensions: { city: { label: 'City', description: 'City name', synonyms: ['town'] } },
          };
          return {
            text: JSON.stringify(bad),
            json: bad,
            usage: { inputTokens: 1, outputTokens: 1 },
            latencyMs: 1,
            provider: 'scripted',
            model: 'mock',
          };
        }
        const ok = {
          entity: { label: 'Locations', description: 'Places' },
          metrics: { addresses_count: { label: 'Location count', description: 'Total places', synonyms: ['places'] } },
          dimensions: { city: { label: 'City', description: 'City name', synonyms: ['town'] } },
        };
        return {
          text: JSON.stringify(ok),
          json: ok,
          usage: { inputTokens: 1, outputTokens: 1 },
          latencyMs: 1,
          provider: 'scripted',
          model: 'mock',
        };
      },
    };

    const res = await labelDraftWithModel(d, cat, retryModel);
    expect(res.stats).toMatchObject({ attempted: 1, succeeded: 1, failed: 0 });
    expect(res.draft.layer.entities.addresses?.label).toBe('Locations');
    expect(res.draft.layer.metrics.addresses_count?.synonyms).toEqual(['places']);
    // 11 §11.6 leak assertions
    for (const p of prompts) {
      expect(p).not.toContain('secret_notes');
      expect(p).not.toContain('SENTINEL_COMMENT_EXCLUDED');
      expect(p).not.toContain('98765');
      expect(p).not.toContain('0.1234');
    }

    const failingModel: ChatModel = {
      provider: 'scripted',
      model: 'mock-fail',
      async complete() {
        return {
          text: '{}',
          json: {},
          usage: { inputTokens: 1, outputTokens: 1 },
          latencyMs: 1,
          provider: 'scripted',
          model: 'mock-fail',
        };
      },
    };
    const resFail = await labelDraftWithModel(d, cat, failingModel);
    expect(resFail.stats.failed).toBe(1);
    expect(resFail.draft.yamlText).toContain('# label-with failed');
  });

  test('draftLayer skips non-standard table identifiers, supports comma-separated tenantColumn aliases, and addSourceConfig honours custom deployDir', () => {
    const cat: IntrospectedCatalog = {
      ...syntheticCatalog,
      tables: [
        syntheticCatalog.tables[2]!, // orders with org_id: uuid
        {
          ...syntheticCatalog.tables[4]!,
          name: 'invoices',
          columns: [
            syntheticCatalog.tables[4]!.columns[0]!,
            {
              name: 'orgid',
              sqlType: 'uuid',
              dataType: 'uuid',
              typmod: -1,
              nullable: false,
              defaultExpr: null,
              comment: null,
              enumLabels: null,
            },
          ],
          foreignKeys: [],
        },
        {
          ...syntheticCatalog.tables[4]!,
          name: 'legacy-events',
          foreignKeys: [],
        },
      ],
    };
    const draft = draftLayer(cat, syntheticProfile, { sourceId: 'multi-col', tenantColumn: 'org_id,orgid' });
    expect(draft.layer.entities['legacy-events']).toBeUndefined();
    expect(draft.layer.entities.orders?.tenantScope).toBe('tenant');
    expect(draft.layer.entities.orders?.tenantColumn).toBe('org_id');
    expect(draft.layer.entities.invoices?.tenantScope).toBe('tenant');
    expect(draft.layer.entities.invoices?.tenantColumn).toBe('orgid');

    const dir = mkdtempSync(join(tmpdir(), 'wg-src-env-'));
    try {
      const res = addSourceConfig({
        id: 'trial-src',
        dialect: 'postgresql',
        urlEnv: 'TRIAL_READER_URL',
        confidential: true,
        trial: true,
        home: dir,
        deployDir: join(dir, 'deploy', 'trial'),
      });
      expect(res.yamlText).toContain('semanticLayer: deploy/trial/local/semantic/trial-src.yaml');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
