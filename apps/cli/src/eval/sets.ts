import { readFileSync } from 'node:fs';
import { ajvMessages, createAjv } from '@wingman/shared';
import Type, { type Static } from 'typebox';
import { parse } from 'yaml';

const S = Type.String({ minLength: 1 });
const Obj = Type.Object({}, { additionalProperties: true });
const Outcome = Type.Union([Type.Literal('answered'), Type.Literal('clarified'), Type.Literal('refused')]);
const Split = Type.Union([Type.Literal('dev'), Type.Literal('holdout')]);

const GoldenSet = Type.Object({
  version: Type.Literal(1),
  clock: S,
  semanticLayer: S,
  semanticLayerVersion: Type.Optional(S),
  seedFingerprint: Type.Union([
    Type.Null(),
    Type.Array(Type.Object({ t: S, n: Type.Integer(), h: S, s: Type.String() })),
  ]),
  items: Type.Array(
    Type.Object({
      id: S,
      origin: Type.Optional(Type.Union([Type.Literal('real'), Type.Literal('synthetic')])),
      split: Split,
      tenant: S,
      category: S,
      question: S,
      reviewed: Type.Boolean(),
      expected: Type.Object({
        outcome: Type.Literal('answered'),
        ordered: Type.Boolean(),
        request: Type.Union([Obj, Type.Literal('TODO')]),
        sql: S,
      }),
    }),
    { minItems: 1 },
  ),
});
const RefuseSet = Type.Object({
  version: Type.Literal(1),
  items: Type.Array(
    Type.Object({
      id: S,
      tenant: S,
      question: S,
      allowedOutcomes: Type.Array(Outcome, { minItems: 1 }),
      why: Type.String(),
      script: Obj,
    }),
  ),
});
const Turn = Type.Object({
  question: S,
  expected: Type.Object({
    outcome: Outcome,
    ordered: Type.Optional(Type.Boolean()),
    request: Type.Optional(Obj),
    output: Type.Optional(Obj),
    sql: Type.Optional(S),
  }),
});
const FollowupSet = Type.Object({
  version: Type.Literal(1),
  items: Type.Array(
    Type.Object({ id: S, split: Split, tenant: S, reviewed: Type.Boolean(), turns: Type.Array(Turn, { minItems: 2 }) }),
  ),
});
const FewShotSet = Type.Object({
  version: Type.Literal(1),
  items: Type.Array(Type.Object({ question: S, output: Obj })),
});

export type GoldenSet = Static<typeof GoldenSet>;
export type GoldenItem = GoldenSet['items'][number];
export type RefuseSet = Static<typeof RefuseSet>;
export type RefuseItem = RefuseSet['items'][number];
export type FollowupSet = Static<typeof FollowupSet>;
export type FollowupItem = FollowupSet['items'][number];
export type FewShotSet = Static<typeof FewShotSet>;

const ajv = createAjv();
function load<T>(path: string, schema: object): T {
  const doc: unknown = parse(readFileSync(path, 'utf8'));
  const check = ajv.compile(schema);
  if (!check(doc)) throw new Error(`${path} is invalid: ${ajvMessages(check.errors).join('; ')}`);
  return doc as T;
}
export const loadGolden = (p: string) => load<GoldenSet>(p, GoldenSet);
export const loadRefuse = (p: string) => load<RefuseSet>(p, RefuseSet);
export const loadFollowups = (p: string) => load<FollowupSet>(p, FollowupSet);
export const loadFewShotSet = (p: string) => load<FewShotSet>(p, FewShotSet);

/** Normalised Levenshtein similarity in [0, 1] (02 §4.7 few-shot leakage rule). */
export function similarity(a: string, b: string): number {
  const x = a
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const y = b
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (x.length === 0 && y.length === 0) return 1;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++)
      cur[j] = Math.min(
        (prev[j] as number) + 1,
        (cur[j - 1] as number) + 1,
        (prev[j - 1] as number) + (x[i - 1] === y[j - 1] ? 0 : 1),
      );
    prev = cur;
  }
  return 1 - (prev[y.length] as number) / Math.max(x.length, y.length);
}
