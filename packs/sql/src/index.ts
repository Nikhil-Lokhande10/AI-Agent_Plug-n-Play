import type { PackManifest, PackModule, PlanCheck, ToolHandler } from '@wingman/pack-kit';
import {
  compileAllowedValues,
  consistencyProblems,
  dateOrder,
  layerTables,
  metricEntity,
  type PlannerOutput,
  type PlannerQuery,
  redactSensitive,
  retrieveCatalog,
  synthesizeFewShots,
  validateRequest,
} from '@wingman/semantic';
import { sha256 } from '@wingman/shared';
import manifestJson from '../in.pdrl.agent/manifest.json' with { type: 'json' };
import plannerSchema from '../schemas/planner-output.json' with { type: 'json' };
import { catalogText, contextText } from './catalog-text.js';
import { allowedValuesFor, effectiveLayer, getLayer, loadFewShots, requireBroker, type SqlConfig } from './layer.js';
import { queryMetric } from './query-metric.js';

export { answerSentence, filterPhrase, formatValue } from './answer.js';
export { catalogText, contextText } from './catalog-text.js';
export { getLayer, loadFewShots, type SqlConfig } from './layer.js';
export { CANNOT_MAP } from './query-metric.js';

// The JSON import widens literals; the core validates the file itself (validateManifest).
export const manifest = manifestJson as unknown as PackManifest;

const listMetrics: ToolHandler = async (_input, ctx) => {
  const loaded = await effectiveLayer(ctx.config as SqlConfig, requireBroker(ctx.broker));
  const { layer } = loaded;
  const rows = Object.values(layer.metrics).map((m) => {
    const dims = [...(loaded.reachable.get(metricEntity(layer, m) as string) ?? [])].map(
      (d) => layer.dimensions[d]!.label,
    );
    return [m.label, m.description, dims.join(', ') || '—'];
  });
  const col = (key: string, label: string) => ({
    key,
    label,
    kind: 'dimension' as const,
    dataType: 'string' as const,
    unit: null,
    decimals: null,
  });
  const header = [layer.label, layer.description].filter(Boolean).join(' — ');
  const examples = layer.examples.length > 0 ? ` Examples: ${layer.examples.map((e) => `"${e}"`).join('; ')}.` : '';
  const text = `${header ? `${header} ` : ''}You can ask about ${rows.length} metrics, optionally split, filtered and limited to a time range.${examples}`;
  return {
    status: 'ok',
    blocks: [
      {
        type: 'text',
        text,
      },
      {
        type: 'table',
        datasetId: `ds_catalog_${sha256(layer.version).slice(0, 12)}`,
        columns: [col('metric', 'Metric'), col('description', 'What it means'), col('split_by', 'Can be split by')],
        rows,
        rowCount: rows.length,
        truncated: false,
      },
    ],
    auditDetails: { metricCount: rows.length },
  };
};

export const tools: PackModule['tools'] = { query_metric: queryMetric, list_metrics: listMetrics };

const fewShotCache = new Map<string, { user: string; assistant: string }[]>();

export const plannerContribution: NonNullable<PackModule['plannerContribution']> = async (ctx) => {
  const config = ctx.config as SqlConfig;
  const broker = requireBroker(ctx.broker);
  const loaded = await effectiveLayer(config, broker);
  const allowed: Record<string, string[]> = {};
  for (const [name, d] of Object.entries(loaded.layer.dimensions)) {
    if (d.valueLabels) {
      allowed[name] = Object.values(d.valueLabels);
    } else {
      const v = await broker.allowedValues(name, compileAllowedValues(loaded, name));
      if (!v.open) allowed[name] = v.values;
    }
  }
  const retrieval = retrieveCatalog({
    loaded,
    question: ctx.question ?? '',
    previous: (ctx.previous as PlannerQuery | null | undefined) ?? null,
    config: config.retrieval ?? { maxMetrics: 15, maxDimensions: 15, fullCatalogBelow: 40 },
    allowedValues: allowed,
  });
  const fsKey = `${loaded.layer.id}:${loaded.layer.version}:${ctx.tenant.id}:${config.fewShotPath ?? ''}:${config.allowedMetrics?.join(',') ?? '*'}`;
  let fewShots = fewShotCache.get(fsKey);
  if (!fewShots) {
    const curated = loadFewShots(config.fewShotPath);
    fewShots = synthesizeFewShots({ loaded, allowedValues: allowed, curated }).map((f) => ({
      user: `QUESTION: ${f.question}`,
      assistant: JSON.stringify(f.output),
    }));
    fewShotCache.set(fsKey, fewShots);
  }
  return {
    toolName: 'query_metric',
    outputSchema: plannerSchema,
    contextText: contextText(loaded, ctx.clock),
    catalogText: await catalogText(loaded, broker, retrieval),
    fewShots,
    retrieval,
    ...(retrieval.truncated ? { fullCatalogText: () => catalogText(loaded, broker) } : {}),
    async validate(output): Promise<PlanCheck> {
      const o = output as PlannerOutput;
      const problems = consistencyProblems(o);
      if (problems.length > 0) return { repair: problems };
      if (o.kind !== 'query' || !o.query) return { ok: true, request: null, notes: [] };
      const v = await validateRequest(
        o.query,
        loaded,
        allowedValuesFor(loaded, broker),
        ctx.clock,
        dateOrder(ctx.locale),
      );
      if ('ok' in v) return { ok: true, request: v.ok.canonical, notes: v.ok.notes };
      if ('clarify' in v && v.at) {
        // Precompute each option's request, so the user's choice never goes through the model.
        const { filter, value } = v.at;
        const answers = Object.fromEntries(
          v.clarify.options.map((opt) => {
            const query = structuredClone(o.query) as NonNullable<PlannerOutput['query']>;
            query.filters[filter]!.values[value] = opt;
            return [opt, { ...o, query }];
          }),
        );
        return { clarify: v.clarify, answers };
      }
      return v;
    },
    promptSafe: (previous) => redactSensitive(previous, loaded),
  };
};

export const selfTest: PackModule['selfTest'] = async (ctx) => {
  const checks: { name: string; ok: boolean; detail?: string }[] = [];
  const attempt = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      checks.push({ name, ok: true });
    } catch (e) {
      checks.push({ name, ok: false, detail: (e as Error).message });
    }
  };
  const broker = ctx.broker;
  if (!broker) return { ok: false, checks: [{ name: 'database connection', ok: false, detail: 'no broker' }] };
  let tables: { schema: string; table: string; tenantScoped: boolean }[] = [];
  await attempt('semantic layer loads against the live catalog', async () => {
    const { layer } = await getLayer(ctx.config as SqlConfig, broker);
    tables = layerTables(layer);
  });
  await attempt('reader role is safe', async () => {
    const r = await broker.checkRole(tables);
    if (!r.ok) throw new Error(r.failures.map((f) => f.code).join(', '));
  });
  await attempt('SELECT 1 runs through the broker', async () => {
    const r = await broker.runReadOnly({ sql: 'SELECT 1 AS one', params: [], rowCap: 1 });
    if (r.rows[0]?.[0] !== 1) throw new Error('unexpected result');
  });
  return { ok: checks.every((c) => c.ok), checks };
};

export const sqlPack: PackModule = { manifest, tools, plannerContribution, selfTest };
