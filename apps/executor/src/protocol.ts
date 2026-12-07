import { type CellValue, CellValueSchema, ProblemSchema } from '@wingman/shared';
import Type, { type Static } from 'typebox';

// Executor protocol v1 (docs/contracts/executor-v1.md): one request per connection, each message a
// 4-byte big-endian length followed by that many bytes of UTF-8 JSON (ADR-126).

const IDENT = '^[a-z_][a-z0-9_]{0,62}$';
export const COLUMN_TYPES = ['VARCHAR', 'DOUBLE', 'BIGINT', 'DATE', 'TIMESTAMPTZ'] as const;

export const TableSchema = Type.Object(
  {
    name: Type.String({ pattern: IDENT }),
    columns: Type.Array(
      Type.Object(
        {
          name: Type.String({ pattern: IDENT }),
          type: Type.Union([
            Type.Literal('VARCHAR'),
            Type.Literal('DOUBLE'),
            Type.Literal('BIGINT'),
            Type.Literal('DATE'),
            Type.Literal('TIMESTAMPTZ'),
          ]),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 100 },
    ),
    rows: Type.Array(Type.Array(CellValueSchema)),
  },
  { additionalProperties: false },
);
export type Table = Static<typeof TableSchema>;

export const QueryRequestSchema = Type.Object(
  {
    op: Type.Literal('query'),
    /** In-memory tables the SQL may read. Nothing else is reachable. */
    tables: Type.Array(TableSchema, { maxItems: 8 }),
    /** One SELECT built by the core's deterministic code, never by a model (CLAUDE.md rule 1). */
    sql: Type.String({ minLength: 1, maxLength: 20_000 }),
    maxRows: Type.Integer({ minimum: 1, maximum: 100_000 }),
  },
  { additionalProperties: false },
);
export type QueryRequest = Static<typeof QueryRequestSchema>;

export const QueryResponseSchema = Type.Union([
  Type.Object(
    {
      ok: Type.Literal(true),
      columns: Type.Array(Type.String()),
      rows: Type.Array(Type.Array(CellValueSchema)),
      truncated: Type.Boolean(),
      ms: Type.Number({ minimum: 0 }),
    },
    { additionalProperties: false },
  ),
  Type.Object({ ok: Type.Literal(false), problem: ProblemSchema }, { additionalProperties: false }),
]);
export type QueryResponse = Static<typeof QueryResponseSchema>;
export type QueryResult = Extract<QueryResponse, { ok: true }> & { rows: CellValue[][] };

/** Largest message either way: 16 MiB. A 10,000-row result is about 0.5 MB (ADR-126). */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;

export function encodeFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
}

/**
 * Collects one frame from socket chunks. Returns the parsed body when complete, null while waiting,
 * and throws as soon as the declared length is over the cap (before buffering it).
 */
export class FrameReader {
  #chunks: Buffer[] = [];
  #have = 0;
  #need: number | null = null;
  constructor(private readonly maxBytes = MAX_FRAME_BYTES) {}

  push(chunk: Buffer): unknown | null {
    this.#chunks.push(chunk);
    this.#have += chunk.length;
    if (this.#need === null && this.#have >= 4) {
      this.#need = Buffer.concat(this.#chunks).readUInt32BE(0);
      if (this.#need > this.maxBytes) throw new FrameTooLarge(this.#need);
    }
    if (this.#need === null || this.#have < 4 + this.#need) return null;
    if (this.#have > 4 + this.#need) throw new SyntaxError('extra bytes after the frame');
    return JSON.parse(Buffer.concat(this.#chunks).subarray(4).toString('utf8'));
  }
}

export class FrameTooLarge extends Error {
  constructor(readonly bytes: number) {
    super(`frame of ${bytes} bytes is over the limit`);
  }
}
