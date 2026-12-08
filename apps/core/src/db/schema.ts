import {
  bigserial,
  boolean,
  char,
  doublePrecision,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

// wingman_core (01 §18). RLS on the core DB itself is a Milestone 2 item: every core query filters by tenant_id.
export const wingman = pgSchema('wingman');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'string' });

export const tenants = wingman.table('tenants', {
  id: uuid('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  displayName: text('display_name').notNull(),
  /** null for a tenant on a single-tenant source (11 §4.1). */
  dataTenantKey: text('data_tenant_key'),
  sourceId: text('source_id').notNull().default(''),
  locale: text('locale').notNull().default(''),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const conversations = wingman.table('conversations', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userRef: text('user_ref').notNull(),
  title: text('title'),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
  deletedAt: ts('deleted_at'),
});

export const contextRecords = wingman.table('context_records', {
  conversationId: uuid('conversation_id')
    .primaryKey()
    .references(() => conversations.id),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  lastRequest: jsonb('last_request'),
  lastDatasetId: text('last_dataset_id'),
  pendingClarification: jsonb('pending_clarification'),
  updatedAt: ts('updated_at').notNull(),
});

export const runs = wingman.table('runs', {
  id: uuid('id').primaryKey(),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => conversations.id),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userRef: text('user_ref').notNull(),
  questionDigest: text('question_digest').notNull(),
  questionText: text('question_text'),
  status: text('status').notNull(),
  outcome: text('outcome'),
  plannerOutput: jsonb('planner_output'),
  validatedRequest: jsonb('validated_request'),
  sqlDigest: text('sql_digest'),
  rowCount: integer('row_count'),
  explainCost: doublePrecision('explain_cost'),
  timings: jsonb('timings'),
  llm: jsonb('llm'),
  /** The blocks streamed for this run, for history (docs/contracts/runtime-api-v1.md §6). */
  blocks: jsonb('blocks').notNull().default([]),
  /** The conversation context before this run, restored when the run is regenerated or edited. */
  contextBefore: jsonb('context_before'),
  replacedBy: uuid('replaced_by'),
  createdAt: ts('created_at').notNull(),
  finishedAt: ts('finished_at'),
});

export const runFeedback = wingman.table('run_feedback', {
  runId: uuid('run_id')
    .primaryKey()
    .references(() => runs.id),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userRef: text('user_ref').notNull(),
  rating: text('rating').notNull(),
  comment: text('comment'),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
});

export const auditLog = wingman.table('audit_log', {
  seq: bigserial('seq', { mode: 'number' }).primaryKey(),
  id: uuid('id').notNull(),
  at: ts('at').notNull(),
  tenantId: uuid('tenant_id').notNull(),
  actor: text('actor').notNull(),
  action: text('action').notNull(),
  runId: uuid('run_id'),
  payload: jsonb('payload').notNull(),
  prevHash: char('prev_hash', { length: 64 }).notNull(),
  hash: char('hash', { length: 64 }).notNull(),
});

/** Assertion IDs already exchanged, kept until the assertion expires (single use, T3.04). */
export const assertionIds = wingman.table(
  'assertion_ids',
  { issuer: text('issuer').notNull(), jti: text('jti').notNull(), expiresAt: ts('expires_at').notNull() },
  (t) => [primaryKey({ columns: [t.issuer, t.jti] })],
);

/** Opaque runtime sessions; only the token's SHA-256 is stored. */
export const sessions = wingman.table('sessions', {
  id: uuid('id').primaryKey(),
  tokenHash: char('token_hash', { length: 64 }).notNull().unique(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userRef: text('user_ref').notNull(),
  roles: jsonb('roles').notNull(),
  assertionId: text('assertion_id').notNull(),
  createdAt: ts('created_at').notNull(),
  lastSeenAt: ts('last_seen_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
});

/** T3.11 exact plan cache: a plan is reused only for the same tenant, layer, policy and canonical intent, and only once an admin approved it. */
export const planCache = wingman.table('plan_cache', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  cacheKey: char('cache_key', { length: 64 }).notNull(),
  sourceId: text('source_id').notNull(),
  layerVersion: text('layer_version').notNull(),
  policyVersion: text('policy_version').notNull(),
  /** Normalised question text; null when question text is not stored. */
  question: text('question'),
  plannerOutput: jsonb('planner_output').notNull(),
  status: text('status').notNull(),
  fromRun: uuid('from_run').notNull(),
  hits: integer('hits').notNull().default(0),
  createdAt: ts('created_at').notNull(),
  decidedAt: ts('decided_at'),
  decidedBy: text('decided_by'),
});

/** T4.03: each user's connector tokens, envelope-encrypted (packages/secrets); the key-encryption key is never in the database. */
export const connectorTokens = wingman.table(
  'connector_tokens',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    userRef: text('user_ref').notNull(),
    connector: text('connector').notNull(),
    sealed: text('sealed').notNull(),
    keyId: text('key_id').notNull(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.userRef, t.connector] })],
);

/** T4.04: pending OAuth sign-ins; the state is stored hashed and the PKCE verifier sealed; single use, 10 minutes. */
export const oauthStates = wingman.table('oauth_states', {
  stateHash: char('state_hash', { length: 64 }).primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userRef: text('user_ref').notNull(),
  connector: text('connector').notNull(),
  verifierSealed: text('verifier_sealed').notNull(),
  expiresAt: ts('expires_at').notNull(),
});

/** T4.02: writes waiting for the user's approval, bound to the exact arguments by their digest. */
export const confirmations = wingman.table('confirmations', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userRef: text('user_ref').notNull(),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => conversations.id),
  runId: uuid('run_id').notNull(),
  pack: text('pack').notNull(),
  tool: text('tool').notNull(),
  args: jsonb('args').notNull(),
  argsDigest: char('args_digest', { length: 64 }).notNull(),
  status: text('status').notNull(),
  tainted: boolean('tainted').notNull(),
  createdAt: ts('created_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
  decidedAt: ts('decided_at'),
});

/** T5.02: paired desktop agents. Each holds its own Ed25519 key; the core keeps only the public half. */
export const devices = wingman.table('devices', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userRef: text('user_ref').notNull(),
  name: text('name').notNull(),
  publicKey: text('public_key').notNull(),
  createdAt: ts('created_at').notNull(),
  lastSeenAt: ts('last_seen_at'),
  revokedAt: ts('revoked_at'),
});

/** T5.02: single-use pairing codes (stored hashed), 10 minutes. */
export const pairingCodes = wingman.table('pairing_codes', {
  codeHash: char('code_hash', { length: 64 }).primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userRef: text('user_ref').notNull(),
  expiresAt: ts('expires_at').notNull(),
});
