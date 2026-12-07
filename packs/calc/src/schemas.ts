import { DatasetSchema } from '@wingman/shared';
import Type, { type Static } from 'typebox';

// Tool inputs of the calc pack (docs/contracts/calc-v1.md). The model fills these in; it never writes
// a result, a formula string, SQL or a column name that the dataset does not have (CLAUDE.md rule 1).

export const UNITS = {
  length: { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344 },
  area: { m2: 1, km2: 1e6, ha: 1e4, acre: 4046.8564224, ft2: 0.09290304 },
  volume: { ml: 0.001, l: 1, m3: 1000, gal_us: 3.785411784 },
  mass: { g: 0.001, kg: 1, quintal: 100, t: 1000, lb: 0.45359237 },
  time: { s: 1, min: 60, h: 3600, day: 86400 },
} as const;
export type Unit = { [K in keyof typeof UNITS]: keyof (typeof UNITS)[K] }[keyof typeof UNITS];
const UNIT_NAMES = Object.values(UNITS).flatMap((g) => Object.keys(g)) as Unit[];

export const FUNCTIONS = [
  'add',
  'sub',
  'mul',
  'div',
  'pow',
  'neg',
  'abs',
  'sqrt',
  'round',
  'min',
  'max',
  'percent_of',
  'percent_change',
  'cagr',
] as const;
export type Fn = (typeof FUNCTIONS)[number];

/** A calculation as a tree: numbers from the user's question, functions from a fixed list, unit conversion. */
export type Expr = { num: number } | { fn: Fn; args: Expr[] } | { convert: Expr; from: Unit; to: Unit };

// Recursive, so written as JSON Schema with $defs and wrapped for TypeBox.
const EXPR_JSON = {
  $defs: {
    expr: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['num'],
          properties: { num: { type: 'number' } },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['fn', 'args'],
          properties: {
            fn: { enum: [...FUNCTIONS] },
            args: { type: 'array', minItems: 1, maxItems: 10, items: { $ref: '#/$defs/expr' } },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['convert', 'from', 'to'],
          properties: {
            convert: { $ref: '#/$defs/expr' },
            from: { enum: UNIT_NAMES },
            to: { enum: UNIT_NAMES },
          },
        },
      ],
    },
  },
};

export const CalculateInputSchema = Type.Unsafe<{ expression: Expr }>({
  type: 'object',
  additionalProperties: false,
  required: ['expression'],
  properties: { expression: { $ref: '#/$defs/expr' } },
  ...EXPR_JSON,
});

const Key = Type.String({ minLength: 1, maxLength: 128 });

export const STATS = [
  'count',
  'sum',
  'mean',
  'median',
  'min',
  'max',
  'stddev',
  'percentile',
  'growth',
  'cagr',
] as const;
export const ColumnStatsInputSchema = Type.Object(
  {
    dataset: DatasetSchema,
    column: Key,
    stat: Type.Enum(STATS),
    /** For percentile only: 0–100. */
    p: Type.Union([Type.Number({ minimum: 0, maximum: 100 }), Type.Null()]),
  },
  { additionalProperties: false },
);
export type ColumnStatsInput = Static<typeof ColumnStatsInputSchema>;

export const AGGS = ['sum', 'avg', 'min', 'max', 'count'] as const;
const Agg = Type.Enum(AGGS);
export type Agg = (typeof AGGS)[number];

export const AggregateInputSchema = Type.Object(
  {
    dataset: DatasetSchema,
    groupBy: Type.Array(Key, { maxItems: 3, uniqueItems: true }),
    measures: Type.Array(Type.Object({ column: Key, agg: Agg }, { additionalProperties: false }), {
      minItems: 1,
      maxItems: 5,
    }),
  },
  { additionalProperties: false },
);
export type AggregateInput = Static<typeof AggregateInputSchema>;

export const PivotInputSchema = Type.Object(
  { dataset: DatasetSchema, rows: Key, columns: Key, values: Key, agg: Agg },
  { additionalProperties: false },
);
export type PivotInput = Static<typeof PivotInputSchema>;

export const JoinInputSchema = Type.Object(
  {
    left: DatasetSchema,
    right: DatasetSchema,
    on: Type.Array(Key, { minItems: 1, maxItems: 3, uniqueItems: true }),
    how: Type.Union([Type.Literal('inner'), Type.Literal('left')]),
  },
  { additionalProperties: false },
);
export type JoinInput = Static<typeof JoinInputSchema>;
