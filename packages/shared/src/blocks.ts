import Type, { type Static } from 'typebox';
import { PROBLEM_CODES } from './errors.js';

const Nullable = <T extends Type.TSchema>(t: T) => Type.Union([t, Type.Null()]);

export const ColumnSchema = Type.Object(
  {
    key: Type.String(),
    label: Type.String(),
    kind: Type.Union([Type.Literal('dimension'), Type.Literal('period'), Type.Literal('measure')]),
    dataType: Type.Union([Type.Literal('string'), Type.Literal('number'), Type.Literal('date')]),
    unit: Nullable(Type.String()),
    decimals: Nullable(Type.Integer()),
    valueLabels: Type.Optional(Type.Record(Type.String(), Type.String())),
    changeKind: Type.Optional(Type.Union([Type.Literal('percent'), Type.Literal('points')])),
  },
  { additionalProperties: false },
);
export type Column = Static<typeof ColumnSchema>;

export const CellValueSchema = Type.Union([Type.String(), Type.Number(), Type.Null()]);
export type CellValue = Static<typeof CellValueSchema>;

export const DisplayParamSchema = Type.Object(
  { position: Type.Integer({ minimum: 1 }), value: Type.String(), note: Nullable(Type.String()) },
  { additionalProperties: false },
);
export type DisplayParam = Static<typeof DisplayParamSchema>;

export const ProblemSchema = Type.Object(
  {
    type: Type.String(),
    title: Type.String(),
    status: Type.Integer(),
    code: Type.Enum(PROBLEM_CODES),
    detail: Type.Optional(Type.String()),
    instance: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

const strict = { additionalProperties: false } as const;

export const TextBlock = Type.Object(
  {
    type: Type.Literal('text'),
    text: Type.String(),
    /** 'general': written by the model from general knowledge, not from the user's data (T3.09). Absent: from tools. */
    origin: Type.Optional(Type.Literal('general')),
  },
  strict,
);
export const KpiBlock = Type.Object(
  {
    type: Type.Literal('kpi'),
    label: Type.String(),
    value: Nullable(Type.Number()),
    unit: Nullable(Type.String()),
    formatted: Type.String(),
    delta: Type.Optional(
      Type.Object(
        {
          previous: Nullable(Type.Number()),
          change: Nullable(Type.Number()),
          changeKind: Type.Union([Type.Literal('percent'), Type.Literal('points')]),
          previousLabel: Type.String(),
        },
        strict,
      ),
    ),
  },
  strict,
);
export const TableBlock = Type.Object(
  {
    type: Type.Literal('table'),
    datasetId: Type.String(),
    columns: Type.Array(ColumnSchema),
    rows: Type.Array(Type.Array(CellValueSchema)),
    rowCount: Type.Integer({ minimum: 0 }),
    truncated: Type.Boolean(),
  },
  strict,
);
export const ChartBlock = Type.Object(
  {
    type: Type.Literal('chart'),
    datasetId: Type.String(),
    library: Type.Literal('vega-lite'),
    spec: Type.Object({}, { additionalProperties: true }),
  },
  strict,
);
export const SqlBlock = Type.Object(
  {
    type: Type.Literal('sql'),
    dialect: Type.Literal('postgresql'),
    sql: Type.String(),
    params: Type.Array(DisplayParamSchema),
    explanation: Type.String(),
  },
  strict,
);
export const ProvenanceBlock = Type.Object(
  {
    type: Type.Literal('provenance'),
    asOf: Type.String(),
    source: Type.String(),
    sourceId: Type.String(),
    layerId: Type.String(),
    semanticLayerVersion: Type.String(),
    metrics: Type.Array(Type.String()),
    notes: Type.Array(Type.String()),
    retrieval: Type.Optional(
      Type.Object(
        {
          metrics: Type.Array(Type.String()),
          dimensions: Type.Array(Type.String()),
          truncated: Type.Boolean(),
        },
        strict,
      ),
    ),
  },
  strict,
);
export const ClarificationBlock = Type.Object(
  { type: Type.Literal('clarification'), question: Type.String(), options: Type.Array(Type.String()) },
  strict,
);
export const RefusalBlock = Type.Object({ type: Type.Literal('refusal'), reason: Type.String() }, strict);
/** T4.02: a write the user must approve; `args` is exactly what will be sent, bound by its digest. */
export const ConfirmationBlock = Type.Object(
  {
    type: Type.Literal('confirmation'),
    confirmationId: Type.String(),
    pack: Type.String(),
    tool: Type.String(),
    risk: Type.Union([Type.Literal('write'), Type.Literal('destructive')]),
    title: Type.String(),
    args: Type.Object({}, { additionalProperties: true }),
    expiresAt: Type.String(),
  },
  strict,
);
/** T3.03: GeoJSON (WGS84 lng/lat) drawn on the customer's tiles; coordinates bounded so a block stays small. */
// Ajv runs JSON Schema 2020-12, where fixed-position arrays are `prefixItems` (TypeBox tuples emit draft-07 `items`).
const pair = <T>(a: object, b: object) =>
  Type.Unsafe<T>({ type: 'array', prefixItems: [a, b], items: false, minItems: 2 });
const Lng = Type.Number({ minimum: -180, maximum: 180 });
const Lat = Type.Number({ minimum: -90, maximum: 90 });
const LngLat = pair<[number, number]>(Lng, Lat);
const Ring = Type.Array(LngLat, { maxItems: 10_000 });
const Geometry = Type.Union([
  Type.Object({ type: Type.Literal('Point'), coordinates: LngLat }, strict),
  Type.Object({ type: Type.Literal('MultiPoint'), coordinates: Ring }, strict),
  Type.Object({ type: Type.Literal('LineString'), coordinates: Ring }, strict),
  Type.Object({ type: Type.Literal('MultiLineString'), coordinates: Type.Array(Ring, { maxItems: 1000 }) }, strict),
  Type.Object({ type: Type.Literal('Polygon'), coordinates: Type.Array(Ring, { maxItems: 1000 }) }, strict),
  Type.Object(
    {
      type: Type.Literal('MultiPolygon'),
      coordinates: Type.Array(Type.Array(Ring, { maxItems: 1000 }), { maxItems: 1000 }),
    },
    strict,
  ),
]);
export const MapBlock = Type.Object(
  {
    type: Type.Literal('map'),
    datasetId: Type.Optional(Type.String()),
    title: Type.Optional(Type.String()),
    geojson: Type.Object(
      {
        type: Type.Literal('FeatureCollection'),
        features: Type.Array(
          Type.Object(
            {
              type: Type.Literal('Feature'),
              id: Type.Optional(Type.Union([Type.String(), Type.Number()])),
              geometry: Geometry,
              properties: Type.Optional(
                Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()])),
              ),
            },
            strict,
          ),
          { maxItems: 5000 },
        ),
      },
      strict,
    ),
    bounds: Type.Optional(
      Type.Unsafe<[number, number, number, number]>({
        type: 'array',
        prefixItems: [Lng, Lat, Lng, Lat],
        items: false,
        minItems: 4,
      }),
    ),
  },
  strict,
);
export const ErrorBlock = Type.Object({ type: Type.Literal('error'), problem: ProblemSchema }, strict);

export const ResultBlockSchema = Type.Union([
  TextBlock,
  KpiBlock,
  TableBlock,
  ChartBlock,
  SqlBlock,
  ProvenanceBlock,
  ClarificationBlock,
  RefusalBlock,
  ErrorBlock,
  ConfirmationBlock,
  MapBlock,
]);
export type ResultBlock = Static<typeof ResultBlockSchema>;
export type BlockType = ResultBlock['type'];
export const BLOCK_TYPES: readonly BlockType[] = [
  'text',
  'kpi',
  'table',
  'chart',
  'sql',
  'provenance',
  'clarification',
  'refusal',
  'error',
  'confirmation',
  'map',
];
