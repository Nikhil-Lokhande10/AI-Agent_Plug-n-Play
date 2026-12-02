import Type, { type Static } from 'typebox';
import { CellValueSchema, ColumnSchema, ResultBlockSchema } from './blocks.js';

export const GRAINS = ['day', 'week', 'month', 'quarter', 'year', 'fiscal_quarter', 'fiscal_year'] as const;
export const GrainSchema = Type.Enum(GRAINS);
export type Grain = (typeof GRAINS)[number];

export const OrderBySchema = Type.Object(
  {
    by: Type.Union([Type.Literal('metric'), Type.Literal('dimension')]),
    name: Type.String(),
    direction: Type.Union([Type.Literal('asc'), Type.Literal('desc')]),
  },
  { additionalProperties: false },
);
export type OrderBy = Static<typeof OrderBySchema>;

export const DatasetSchema = Type.Object(
  {
    id: Type.String({ pattern: '^ds_' }),
    columns: Type.Array(ColumnSchema, { minItems: 1 }),
    rows: Type.Array(Type.Array(CellValueSchema)),
    rowCount: Type.Integer({ minimum: 0 }),
    truncated: Type.Boolean(),
    meta: Type.Object(
      {
        grain: Type.Union([GrainSchema, Type.Null()]),
        orderBy: Type.Union([OrderBySchema, Type.Null()]),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
export type Dataset = Static<typeof DatasetSchema>;

export const ToolResultSchema = Type.Object(
  {
    status: Type.Union([Type.Literal('ok'), Type.Literal('clarify'), Type.Literal('refused'), Type.Literal('error')]),
    blocks: Type.Array(ResultBlockSchema),
    dataset: Type.Optional(DatasetSchema),
    auditDetails: Type.Object({}, { additionalProperties: true }),
  },
  { additionalProperties: false },
);
export type ToolResult = Static<typeof ToolResultSchema>;

/** Plain JSON Schema (2020-12) for writing pack schema files. */
export const toJsonSchema = (schema: unknown): Record<string, unknown> => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  ...(JSON.parse(JSON.stringify(schema)) as Record<string, unknown>),
});
