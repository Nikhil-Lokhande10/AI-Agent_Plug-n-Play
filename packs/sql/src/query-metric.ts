import type { ToolHandler, ToolResult } from '@wingman/pack-kit';
import { compile, dateOrder, type PlannerOutput, validateRequest } from '@wingman/semantic';
import { type Dataset, newId, type ResultBlock, sha256 } from '@wingman/shared';
import { answerSentence, formatValue } from './answer.js';
import { allowedValuesFor, effectiveLayer, requireBroker, type SqlConfig } from './layer.js';

export const CANNOT_MAP = "I couldn't map that question to an approved metric.";

/** 01 §12.4: validate (again; tools never trust their caller), compile, run, build blocks. */
export const queryMetric: ToolHandler = async (input, ctx) => {
  const config = ctx.config as SqlConfig;
  const broker = requireBroker(ctx.broker);
  const loaded = await effectiveLayer(config, broker);
  const out = input as PlannerOutput;
  if (out.kind !== 'query' || !out.query) return refused(CANNOT_MAP);

  const v = await validateRequest(
    out.query,
    loaded,
    allowedValuesFor(loaded, broker),
    ctx.clock,
    dateOrder(ctx.locale),
  );
  if ('repair' in v) return refused(CANNOT_MAP);
  if ('refuse' in v) return refused(v.refuse.reason);
  if ('clarify' in v)
    return {
      status: 'clarify',
      blocks: [{ type: 'clarification', ...v.clarify }],
      auditDetails: { validation: 'clarify' },
    };
  const req = v.ok;

  // One row past maxRows, so the broker can tell a full page from a truncated one.
  const c = compile(req, loaded, { maxRows: config.maxRows + 1 });
  const r = await broker.runReadOnly({ sql: c.sql, params: c.params, rowCap: config.maxRows, signal: ctx.signal });
  const dataset: Dataset = {
    id: `ds_${newId()}`,
    columns: c.columns,
    rows: r.rows,
    rowCount: r.rowCount,
    truncated: r.truncated,
    meta: { grain: req.timeGrain, orderBy: req.orderBy },
  };

  const blocks: ResultBlock[] = [{ type: 'text', text: answerSentence(req, loaded, r.rows, ctx.locale) }];
  const single = r.rowCount === 1 && req.dimensions.length === 0 && !req.timeGrain && req.metrics.length === 1;
  if (single) {
    const m = loaded.layer.metrics[req.metrics[0]!]!;
    const raw = r.rows[0]![0] ?? null;
    const value = typeof raw === 'number' ? raw : raw === null ? null : Number(raw);
    let delta:
      | { previous: number | null; change: number | null; changeKind: 'percent' | 'points'; previousLabel: string }
      | undefined;
    if (req.compare && req.compareTime) {
      const prevRaw = r.rows[0]![1] ?? null;
      const chgRaw = r.rows[0]![2] ?? null;
      delta = {
        previous: typeof prevRaw === 'number' ? prevRaw : prevRaw === null ? null : Number(prevRaw),
        change: typeof chgRaw === 'number' ? chgRaw : chgRaw === null ? null : Number(chgRaw),
        changeKind: m.type === 'ratio' ? 'points' : 'percent',
        previousLabel: req.compareTime.label,
      };
    }
    blocks.push({
      type: 'kpi',
      label: m.label,
      value,
      unit: m.unit,
      formatted: formatValue(value, m.decimals, m.unit, ctx.locale),
      ...(delta ? { delta } : {}),
    });
  } else {
    blocks.push({
      type: 'table',
      datasetId: dataset.id,
      columns: c.columns,
      rows: r.rows,
      rowCount: r.rowCount,
      truncated: r.truncated,
    });
  }
  blocks.push({ type: 'sql', dialect: 'postgresql', sql: c.sql, params: c.displayParams, explanation: c.explanation });
  blocks.push({
    type: 'provenance',
    asOf: ctx.clock
      .now()
      .toZonedDateTimeISO(loaded.layer.calendar.timezone)
      .toString({ timeZoneName: 'never', smallestUnit: 'second' }),
    source: broker.sourceName,
    sourceId: broker.sourceName,
    layerId: loaded.layer.id,
    semanticLayerVersion: loaded.layer.version,
    metrics: req.metrics,
    notes: [...req.notes, ...(r.truncated ? [`Truncated to ${r.rowCount} rows.`] : [])],
  });

  return {
    status: 'ok',
    blocks,
    dataset,
    auditDetails: {
      metrics: req.metrics,
      dimensions: req.dimensions,
      filterDimensions: req.filters.map((f) => f.dimension),
      timeLabel: req.timeLabel,
      sqlDigest: sha256(c.sql),
      paramsDigest: sha256(JSON.stringify(c.params)),
      rowCount: r.rowCount,
      truncated: r.truncated,
      queryMs: Math.round(r.ms),
      explainCost: r.explainCost ?? null,
    },
  };
};

function refused(reason: string): ToolResult {
  return { status: 'refused', blocks: [{ type: 'refusal', reason }], auditDetails: { validation: 'refused' } };
}
