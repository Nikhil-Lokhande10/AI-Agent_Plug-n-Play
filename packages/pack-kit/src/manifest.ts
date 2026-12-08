import { BLOCK_TYPES } from '@wingman/shared';
import Type, { type Static } from 'typebox';

const strict = { additionalProperties: false } as const;
const SchemaRef = Type.Object({}, { additionalProperties: true }); // inline JSON Schema or { $ref }

export const ToolEntrySchema = Type.Object(
  {
    name: Type.String({ pattern: '^[a-z][a-z0-9_]{2,47}$' }),
    description: Type.String({ minLength: 20, maxLength: 500 }),
    risk: Type.Union([Type.Literal('read'), Type.Literal('write'), Type.Literal('destructive')]),
    inputSchema: SchemaRef,
    outputSchema: SchemaRef,
    cache: Type.Object(
      {
        mode: Type.Union([Type.Literal('pure'), Type.Literal('ttl'), Type.Literal('none')]),
        ttlSeconds: Type.Optional(Type.Integer({ exclusiveMinimum: 0 })),
        optIn: Type.Optional(Type.Boolean()),
        scope: Type.Optional(Type.Union([Type.Literal('tenant'), Type.Literal('user')])),
        keyFields: Type.Optional(Type.Array(Type.String())),
        sideEffects: Type.Boolean(),
      },
      strict,
    ),
    resultBlocks: Type.Array(Type.Enum(BLOCK_TYPES), { minItems: 1, uniqueItems: true }),
    modelHint: Type.Optional(Type.String({ minLength: 1 })),
    /** T4.02: the output carries text from outside (mail, chat, documents): later writes in the turn need confirmation. */
    untrustedOutput: Type.Optional(Type.Boolean()),
  },
  strict,
);

// id, version and engines.core are plain strings here: their own checks give their own error codes.
export const ManifestSchema = Type.Object(
  {
    manifestVersion: Type.Literal(1),
    id: Type.String({ minLength: 1 }),
    name: Type.String({ minLength: 3, maxLength: 60 }),
    version: Type.String({ minLength: 1 }),
    publisher: Type.String({ minLength: 2, maxLength: 60 }),
    description: Type.String({ minLength: 20, maxLength: 300 }),
    engines: Type.Object({ core: Type.String({ minLength: 1 }) }, strict),
    sku: Type.String({ pattern: '^(edition|addon):[a-z0-9-]+$' }),
    roles: Type.Array(Type.Union([Type.Literal('data-source'), Type.Literal('visualizer')]), { uniqueItems: true }),
    tools: Type.Array(ToolEntrySchema, { minItems: 1, maxItems: 20 }),
    permissions: Type.Object(
      {
        connections: Type.Array(
          Type.Object(
            {
              types: Type.Array(Type.Literal('postgres'), { minItems: 1 }),
              access: Type.Literal('read-only'),
            },
            strict,
          ),
          { maxItems: 1 },
        ),
        /** Hosts (host or host:port) the pack's connector calls may reach (T4.04). */
        egress: Type.Array(
          Type.String({ pattern: '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$' }),
          { maxItems: 10 },
        ),
        /** OAuth connectors (ids in connections.yaml) whose user tokens the pack may use (T4.04). */
        oauth: Type.Optional(Type.Array(Type.String({ pattern: '^[a-z][a-z0-9-]{1,31}$' }), { maxItems: 5 })),
        /** The pack's tools may run calculations in the executor (T3.01): no network, no secrets. */
        executor: Type.Optional(Type.Boolean()),
      },
      strict,
    ),
    configSchema: Type.Object({ type: Type.Literal('object') }, { additionalProperties: true }),
    skills: Type.Array(Type.String({ minLength: 1 })),
    selfTest: Type.String({ pattern: '^[A-Za-z_$][A-Za-z0-9_$]*$' }),
    evals: Type.Optional(
      Type.Object(
        {
          sets: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
          minAccuracy: Type.Number({ minimum: 0, maximum: 1 }),
          minCoverage: Type.Number({ minimum: 0, maximum: 1 }),
        },
        strict,
      ),
    ),
  },
  strict,
);

export type PackManifest = Static<typeof ManifestSchema>;
export type ToolEntry = Static<typeof ToolEntrySchema>;
