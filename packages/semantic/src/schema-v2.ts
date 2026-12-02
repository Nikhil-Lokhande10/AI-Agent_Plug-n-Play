import Type from 'typebox';
import { TIME_COLUMN_TYPES, WEEKDAYS } from './types.js';

/** Structural shape of a v2 semantic layer file (docs/build/11 §2.1). Load rules live in load.ts. */
const S = Type.String({ minLength: 1 });
const strict = { additionalProperties: false } as const;
const Status = Type.Union([Type.Literal('draft'), Type.Literal('approved')]);
const Nullable = <T extends Type.TSchema>(t: T) => Type.Union([t, Type.Null()]);
const Scalar = Type.Union([Type.String(), Type.Number(), Type.Boolean()]);
const ColumnFilter = Type.Object(
  {
    column: S,
    op: Type.Enum(['eq', 'in', 'not_in', 'is_null', 'is_not_null']),
    values: Type.Optional(Type.Array(Scalar)),
  },
  strict,
);
const common = {
  label: S,
  description: Type.String(),
  synonyms: Type.Array(Type.String()),
  unit: Nullable(Type.String()),
  decimals: Type.Integer({ minimum: 0, maximum: 6 }),
  timeBased: Type.Boolean(),
  status: Status,
  overrideReason: Type.Optional(Type.String({ minLength: 1 })),
};

export const LayerSchemaV2 = Type.Object(
  {
    schemaVersion: Type.Literal(2),
    id: Type.String({ pattern: '^[a-z0-9-]{2,40}$' }),
    version: S,
    label: S,
    description: Type.String(),
    dialect: Type.Literal('postgresql'),
    status: Status,
    approvedBy: Nullable(Type.String()),
    approvedAt: Nullable(Type.String()),
    contentHash: Nullable(Type.String({ pattern: '^[0-9a-f]{64}$' })),
    calendar: Type.Object(
      {
        timezone: S,
        weekStart: Type.Enum(WEEKDAYS),
        fiscalYearStartMonth: Type.Integer({ minimum: 1, maximum: 12 }),
        fiscalYearLabel: Type.Optional(Type.Enum(['start_end', 'end_year'])),
      },
      strict,
    ),
    tenancy: Type.Union([
      Type.Object({ mode: Type.Literal('single') }, strict),
      Type.Object(
        {
          mode: Type.Literal('shared_rls'),
          setting: Type.String({ pattern: '^[a-z_]+\\.[a-z_]+$' }),
          keyType: Type.Enum(['uuid', 'text', 'bigint']),
        },
        strict,
      ),
    ]),
    entities: Type.Record(
      Type.String(),
      Type.Object(
        {
          table: Type.Object({ schema: S, name: S }, strict),
          alias: S,
          label: S,
          description: Type.String(),
          primaryKey: Type.Array(S, { minItems: 1 }),
          tenantScope: Nullable(Type.Enum(['tenant', 'global'])),
          tenantColumn: Nullable(S),
          baseFilters: Type.Array(ColumnFilter),
          time: Type.Union([
            Type.Object({ column: S, type: Type.Enum(TIME_COLUMN_TYPES) }, strict),
            Type.Object({ via: S }, strict),
            Type.Null(),
          ]),
          status: Status,
        },
        strict,
      ),
    ),
    joins: Type.Array(
      Type.Object(
        {
          name: Type.String({ pattern: '^[a-z][a-z0-9_]{0,40}$' }),
          from: S,
          to: S,
          on: Type.Array(Type.Object({ fromColumn: S, toColumn: S }, strict), { minItems: 1 }),
          kind: Type.Enum(['many_to_one', 'one_to_one']),
          nullable: Type.Boolean(),
          verifyUnique: Type.Boolean(),
          status: Status,
        },
        strict,
      ),
    ),
    metrics: Type.Record(
      Type.String(),
      Type.Union([
        Type.Object(
          {
            type: Type.Literal('aggregate'),
            entity: S,
            agg: Type.Enum(['count', 'count_distinct', 'sum', 'avg', 'min', 'max']),
            expr: Type.Unknown(),
            filters: Type.Optional(Type.Array(ColumnFilter)),
            scale: Type.Optional(
              Nullable(
                Type.Union([
                  Type.Object({ divideBy: Type.Number() }, strict),
                  Type.Object({ multiplyBy: Type.Number() }, strict),
                ]),
              ),
            ),
            ...common,
          },
          strict,
        ),
        Type.Object(
          { type: Type.Literal('ratio'), numerator: S, denominator: S, multiplyBy: Type.Number(), ...common },
          strict,
        ),
      ]),
    ),
    dimensions: Type.Record(
      Type.String(),
      Type.Object(
        {
          entity: S,
          column: Type.Optional(S),
          columns: Type.Optional(Type.Array(S)),
          separator: Type.Optional(Type.String({ maxLength: 5 })),
          dataType: Type.Enum(['string', 'integer', 'boolean', 'date']),
          label: S,
          description: Type.String(),
          synonyms: Type.Array(Type.String()),
          sensitive: Type.Boolean(),
          maxValuesInPrompt: Type.Integer({ minimum: 0, maximum: 200 }),
          phrase: Type.String({ pattern: '\\{value\\}' }),
          valueLabels: Type.Optional(Type.Record(Type.String(), Type.String({ minLength: 1 }))),
          nullLabel: Type.Optional(Type.String()),
          status: Status,
          overrideReason: Type.Optional(Type.String({ minLength: 1 })),
        },
        strict,
      ),
    ),
    examples: Type.Array(Type.String()),
  },
  strict,
);
