import Type from 'typebox';

/** Structural shape of a semantic layer file (01 §6.1); load-time rules live in load.ts. */
const S = Type.String({ minLength: 1 });
const strict = { additionalProperties: false } as const;
const StrList = Type.Array(Type.String());
const common = {
  label: S,
  description: S,
  synonyms: StrList,
  unit: Type.Union([Type.String(), Type.Null()]),
  decimals: Type.Integer({ minimum: 0, maximum: 6 }),
  timeBased: Type.Boolean(),
};
export const LayerSchema = Type.Object(
  {
    version: S,
    dialect: Type.Literal('postgresql'),
    timezone: S,
    weekStart: Type.Literal('monday'),
    tenant: Type.Object(
      {
        setting: Type.Literal('app.tenant'),
        type: Type.Union([Type.Literal('uuid'), Type.Literal('text'), Type.Literal('bigint')]),
      },
      strict,
    ),
    entities: Type.Record(
      Type.String(),
      Type.Object(
        {
          schema: S,
          table: S,
          alias: S,
          primaryKey: S,
          tenantColumn: Type.Union([S, Type.Null()]),
          time: Type.Union([
            Type.Object({ column: S, type: Type.Union([Type.Literal('timestamptz'), Type.Literal('date')]) }, strict),
            Type.Object({ via: S }, strict),
            Type.Null(),
          ]),
        },
        strict,
      ),
    ),
    joins: Type.Array(
      Type.Object(
        { from: S, to: S, fromColumn: S, toColumn: S, kind: Type.Literal('many_to_one'), nullable: Type.Boolean() },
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
            agg: Type.Union(['count', 'count_distinct', 'sum', 'avg', 'min', 'max'].map((a) => Type.Literal(a))),
            expr: Type.Unknown(),
            filters: Type.Optional(
              Type.Array(
                Type.Object(
                  {
                    column: S,
                    op: Type.Union([Type.Literal('eq'), Type.Literal('in'), Type.Literal('not_in')]),
                    values: Type.Array(Type.Union([Type.String(), Type.Number(), Type.Boolean()]), { minItems: 1 }),
                  },
                  strict,
                ),
              ),
            ),
            scale: Type.Optional(
              Type.Union([
                Type.Object({ divideBy: Type.Number() }, strict),
                Type.Object({ multiplyBy: Type.Number() }, strict),
              ]),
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
          column: S,
          dataType: Type.Literal('string'),
          label: S,
          description: S,
          synonyms: StrList,
          sensitive: Type.Boolean(),
          maxValuesInPrompt: Type.Integer({ minimum: 0, maximum: 200 }),
          phrase: Type.String({ pattern: '\\{value\\}' }),
        },
        strict,
      ),
    ),
  },
  strict,
);
