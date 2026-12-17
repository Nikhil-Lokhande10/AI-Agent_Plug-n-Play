import Type, { type Static } from 'typebox';
import { ProblemSchema, ResultBlockSchema } from './blocks.js';

// Chat runtime API v1 (docs/contracts/runtime-api-v1.md). Request bodies and responses of
// /runtime/v1/*, and the data of every server-sent event. The chat app imports these as types.

const strict = { additionalProperties: false } as const;
const Nullable = <T extends Type.TSchema>(t: T) => Type.Union([t, Type.Null()]);
const Id = Type.String({ format: 'uuid' });
const Instant = Type.String({ format: 'date-time' });

export const OutcomeSchema = Type.Union([
  Type.Literal('answered'),
  Type.Literal('clarified'),
  Type.Literal('refused'),
  Type.Literal('failed'),
]);
export type Outcome = Static<typeof OutcomeSchema>;

export const RunStatusSchema = Type.Union([
  Type.Literal('running'),
  Type.Literal('done'),
  Type.Literal('failed'),
  Type.Literal('cancelled'),
]);
export type RunStatus = Static<typeof RunStatusSchema>;

export const RatingSchema = Type.Union([Type.Literal('up'), Type.Literal('down')]);

export const FeedbackSchema = Type.Object(
  { rating: RatingSchema, comment: Nullable(Type.String({ maxLength: 1000 })) },
  strict,
);
export type Feedback = Static<typeof FeedbackSchema>;

// ── sessions (T3.04, docs/contracts/identity-v1.md) ─────────────────────

export const CreateSessionBodySchema = Type.Object(
  { assertion: Type.String({ minLength: 1, maxLength: 4000 }) },
  strict,
);
export type CreateSessionBody = Static<typeof CreateSessionBodySchema>;

export const SessionResponseSchema = Type.Object(
  {
    token: Type.String({ pattern: '^wms_[A-Za-z0-9_-]{43}$' }),
    expiresAt: Instant,
    idleTimeoutSeconds: Type.Integer({ minimum: 1 }),
  },
  strict,
);
export type SessionResponse = Static<typeof SessionResponseSchema>;

// ── identity and starters ────────────────────────────────────────────────

export const MeResponseSchema = Type.Object(
  {
    tenant: Type.Object({ slug: Type.String(), name: Type.String(), locale: Type.String() }, strict),
    user: Type.Object({ ref: Type.String() }, strict),
  },
  strict,
);
export type MeResponse = Static<typeof MeResponseSchema>;

export const StartersResponseSchema = Type.Object(
  {
    starters: Type.Array(Type.Object({ text: Type.String({ minLength: 1, maxLength: 200 }) }, strict), {
      maxItems: 6,
    }),
  },
  strict,
);
export type StartersResponse = Static<typeof StartersResponseSchema>;

// ── conversations ────────────────────────────────────────────────────────

export const ConversationSummarySchema = Type.Object(
  { id: Id, title: Nullable(Type.String({ minLength: 1, maxLength: 120 })), createdAt: Instant, updatedAt: Instant },
  strict,
);
export type ConversationSummary = Static<typeof ConversationSummarySchema>;

export const ListConversationsQuerySchema = Type.Object(
  {
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  },
  strict,
);
export type ListConversationsQuery = Static<typeof ListConversationsQuerySchema>;

export const ListConversationsResponseSchema = Type.Object(
  { conversations: Type.Array(ConversationSummarySchema), nextCursor: Nullable(Type.String()) },
  strict,
);
export type ListConversationsResponse = Static<typeof ListConversationsResponseSchema>;

export const CreateConversationResponseSchema = Type.Object({ conversationId: Id }, strict);
export type CreateConversationResponse = Static<typeof CreateConversationResponseSchema>;

export const RenameConversationBodySchema = Type.Object(
  { title: Type.String({ minLength: 1, maxLength: 120 }) },
  strict,
);
export type RenameConversationBody = Static<typeof RenameConversationBodySchema>;

/** One question and its answer. `question` is null when the server does not store question text. */
export const TurnSchema = Type.Object(
  {
    runId: Id,
    question: Nullable(Type.String()),
    createdAt: Instant,
    finishedAt: Nullable(Instant),
    status: RunStatusSchema,
    outcome: Nullable(OutcomeSchema),
    blocks: Type.Array(ResultBlockSchema),
    feedback: Nullable(FeedbackSchema),
  },
  strict,
);
export type Turn = Static<typeof TurnSchema>;

export const ConversationDetailSchema = Type.Object(
  { conversation: ConversationSummarySchema, turns: Type.Array(TurnSchema) },
  strict,
);
export type ConversationDetail = Static<typeof ConversationDetailSchema>;

/** `GET /runtime/v1/models`: what the user may pick. `vision` models can also drive the PC (computer-use-v1 §6). */
export const ModelInfoSchema = Type.Object(
  { id: Type.String(), size: Nullable(Type.String()), vision: Type.Boolean(), default: Type.Boolean() },
  strict,
);
export type ModelInfo = Static<typeof ModelInfoSchema>;

// ── messages and runs ────────────────────────────────────────────────────

export const SendMessageBodySchema = Type.Object(
  {
    text: Type.String({ minLength: 1, maxLength: 500 }),
    /** Regenerate or edit-and-resend: the latest finished run of this conversation, which this one replaces. */
    replacesRunId: Type.Optional(Nullable(Id)),
    /** A model id from `GET /runtime/v1/models`; the server's default when absent. */
    model: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  },
  strict,
);
export type SendMessageBody = Static<typeof SendMessageBodySchema>;

export const TimingsSchema = Type.Object(
  {
    planMs: Type.Integer({ minimum: 0 }),
    queryMs: Type.Integer({ minimum: 0 }),
    totalMs: Type.Integer({ minimum: 0 }),
  },
  strict,
);

export const LlmUsageSchema = Type.Object(
  {
    calls: Type.Integer({ minimum: 0 }),
    inputTokens: Type.Integer({ minimum: 0 }),
    outputTokens: Type.Integer({ minimum: 0 }),
    promptTokens: Type.Integer({ minimum: 0 }),
    retrievalRetry: Type.Boolean(),
    provider: Type.String(),
    model: Type.String(),
  },
  strict,
);

// ── server-sent events (POST …/messages) ────────────────────────────────

export const RunStartedDataSchema = Type.Object({ runId: Id, conversationId: Id }, strict);

/** Activity for the tool panel: planning calls and tool calls, each started then finished. */
export const StepDataSchema = Type.Object(
  {
    runId: Id,
    stepId: Type.String({ minLength: 1 }),
    kind: Type.Union([Type.Literal('plan'), Type.Literal('tool')]),
    name: Type.String(),
    status: Type.Union([Type.Literal('started'), Type.Literal('ok'), Type.Literal('error'), Type.Literal('cancelled')]),
    durationMs: Nullable(Type.Integer({ minimum: 0 })),
  },
  strict,
);

export const BlockDataSchema = Type.Object({ runId: Id, block: ResultBlockSchema }, strict);

export const RunCompletedDataSchema = Type.Object(
  { runId: Id, outcome: OutcomeSchema, timings: TimingsSchema, llm: LlmUsageSchema },
  strict,
);

export const RunFailedDataSchema = Type.Object({ runId: Id, problem: ProblemSchema }, strict);

export const RunCancelledDataSchema = Type.Object({ runId: Id }, strict);

export const RuntimeEventSchema = Type.Union([
  Type.Object({ event: Type.Literal('run.started'), data: RunStartedDataSchema }, strict),
  Type.Object({ event: Type.Literal('step'), data: StepDataSchema }, strict),
  Type.Object({ event: Type.Literal('block'), data: BlockDataSchema }, strict),
  Type.Object({ event: Type.Literal('run.completed'), data: RunCompletedDataSchema }, strict),
  Type.Object({ event: Type.Literal('run.failed'), data: RunFailedDataSchema }, strict),
  Type.Object({ event: Type.Literal('run.cancelled'), data: RunCancelledDataSchema }, strict),
]);
export type RuntimeEvent = Static<typeof RuntimeEventSchema>;
export type RuntimeEventName = RuntimeEvent['event'];
