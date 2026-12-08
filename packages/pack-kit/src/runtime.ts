import {
  type Catalog,
  type CellValue,
  type Clock,
  createAjv,
  type Dataset,
  type Logger,
  ResultBlockSchema,
  type ToolResult,
  WingmanError,
} from '@wingman/shared';
import type { PackManifest } from './manifest.js';
import type { ToolSchemas } from './validate.js';

export interface QueryRows {
  fields: string[];
  rows: CellValue[][];
  rowCount: number;
  truncated: boolean;
  ms: number;
  explainCost?: number | null;
}
export type AllowedValues = { open: true } | { open: false; values: string[] };
export interface RoleCheckResult {
  ok: boolean;
  failures: { code: string; detail: string }[];
  warnings: string[];
}
export interface TableRef {
  schema: string;
  table: string;
  tenantScoped: boolean;
}

/** The broker as a pack sees it: already bound to the caller's tenant. */
export interface BrokerHandle {
  readonly sourceName: string;
  /** `signal`: on abort the running statement is cancelled on the server (the run was stopped). */
  runReadOnly(q: { sql: string; params: unknown[]; rowCap: number; signal?: AbortSignal }): Promise<QueryRows>;
  /** Distinct values for a dimension, cached per (tenant, key). */
  allowedValues(key: string, q: { sql: string; params: unknown[] }): Promise<AllowedValues>;
  catalog(schemas: string[]): Promise<Catalog>;
  checkRole(tables: TableRef[]): Promise<RoleCheckResult>;
}

/** One in-memory table for the executor (docs/contracts/executor-v1.md). */
export interface ExecutorTable {
  name: string;
  columns: { name: string; type: 'VARCHAR' | 'DOUBLE' | 'BIGINT' | 'DATE' | 'TIMESTAMPTZ' }[];
  rows: CellValue[][];
}

/** The executor as a pack sees it: one locked, in-memory query over the tables it is given. */
export interface ExecutorHandle {
  query(q: { tables: ExecutorTable[]; sql: string; maxRows: number }): Promise<{
    columns: string[];
    rows: CellValue[][];
    truncated: boolean;
    ms: number;
  }>;
}

/**
 * T4.04: calls to a connector's API with the signed-in user's token. The core adds the token, refreshes it,
 * and allows only the pack's declared connectors and egress hosts over HTTPS. Tokens never reach the pack.
 */
export interface ConnectorHandle {
  request(
    connector: string,
    url: string,
    init: {
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
      body?: unknown;
      /** Extra request headers (e.g. Graph `ConsistencyLevel`, `Prefer`); authorization and host are never allowed. */
      headers?: Record<string, string>;
    },
  ): Promise<{ status: number; json: unknown }>;
}

export interface ToolContext {
  runId: string;
  tenant: { id: string; dataKey: string | null };
  user: { ref: string };
  /** The tenant's BCP-47 locale, for numbers and date order (11 §3.6). */
  locale: string;
  clock: Clock;
  logger: Logger;
  config: unknown;
  broker?: BrokerHandle;
  /** Present only for packs whose manifest sets permissions.executor. */
  executor?: ExecutorHandle;
  /** Present only for packs whose manifest lists permissions.oauth connectors. */
  connector?: ConnectorHandle;
  signal: AbortSignal;
}
export type ToolHandler = (input: unknown, ctx: ToolContext) => Promise<ToolResult>;
export type { Dataset, ToolResult };

export type PlanCheck =
  | { ok: true; request: unknown; notes: string[] }
  | { repair: string[] }
  | {
      clarify: { question: string; options: string[] };
      /** Option → the full planner output to run if the user picks it (no model call for the answer). */
      answers?: Record<string, unknown>;
    }
  | { refuse: { reason: string } };

export interface PlannerContribution {
  toolName: string;
  outputSchema: object;
  /** Stable per tenant and day (date, calendar, dataset): goes in the system prompt, before the few-shots. */
  contextText: string;
  /** The metrics and dimensions offered for this question (may be a retrieved subset): goes after the few-shots. */
  catalogText: string;
  fewShots: { user: string; assistant: string }[];
  retrieval?: { metrics: string[]; dimensions: string[]; truncated: boolean };
  fullCatalogText?: () => Promise<string>;
  /** Semantic validation of a schema-valid planner output (01 §7.2), run by the core's repair loop. */
  validate(output: unknown): Promise<PlanCheck>;
  /** A previous request safe to show the model (sensitive values replaced), and how to undo it in the output. */
  promptSafe?(previous: unknown): { request: unknown; restore(output: unknown): unknown };
}
export type PlannerCtx = Omit<ToolContext, 'runId'> & {
  question?: string;
  previous?: unknown;
};
export type SelfTestCtx = Omit<ToolContext, 'runId'>;
export interface SelfTestResult {
  ok: boolean;
  checks: { name: string; ok: boolean; detail?: string }[];
}

export interface PackModule {
  manifest: PackManifest;
  tools: Record<string, ToolHandler>;
  plannerContribution?: (ctx: PlannerCtx) => Promise<PlannerContribution>;
  selfTest: (ctx: SelfTestCtx) => Promise<SelfTestResult>;
}

export interface LoadedPack {
  manifest: PackManifest;
  schemas: ToolSchemas;
  module: PackModule;
}

/** The context without the broker unless the manifest asks for a connection, and without the executor unless permitted. */
export function packContext<
  T extends { broker?: BrokerHandle; executor?: ExecutorHandle; connector?: ConnectorHandle },
>(manifest: PackManifest, ctx: T): T {
  const { broker, executor, connector, ...rest } = ctx;
  return {
    ...rest,
    ...(manifest.permissions.connections.length > 0 && broker ? { broker } : {}),
    ...(manifest.permissions.executor === true && executor ? { executor } : {}),
    ...((manifest.permissions.oauth?.length ?? 0) > 0 && connector ? { connector } : {}),
  } as T;
}

const ajv = createAjv();
const blockValid = ajv.compile(ResultBlockSchema);
const compiled = new WeakMap<object, ReturnType<typeof ajv.compile>>();
function validatorFor(schema: object) {
  let v = compiled.get(schema);
  if (!v) {
    v = ajv.compile(schema);
    compiled.set(schema, v);
  }
  return v;
}

/** The core's tool invoker: validate input, inject the broker only if permitted, call, validate output. */
export async function invokeTool(
  pack: LoadedPack,
  toolName: string,
  input: unknown,
  ctx: ToolContext,
): Promise<ToolResult> {
  const entry = pack.manifest.tools.find((t) => t.name === toolName);
  const handler = pack.module.tools[toolName];
  const schemas = pack.schemas[toolName];
  if (!entry || !handler || !schemas)
    throw new WingmanError('PACK_INVALID', `unknown tool ${pack.manifest.id}.${toolName}`);
  if (!validatorFor(schemas.input)(input))
    throw new WingmanError('REQUEST_INVALID', `input for ${toolName} does not match its schema`);
  const result = await handler(input, packContext(pack.manifest, ctx));
  const allowed = new Set<string>(entry.resultBlocks);
  const blocksOk = Array.isArray(result?.blocks) && result.blocks.every((b) => blockValid(b) && allowed.has(b.type));
  if (!blocksOk || !validatorFor(schemas.output)(result))
    throw new WingmanError('TOOL_OUTPUT_INVALID', `${pack.manifest.id}.${toolName} returned invalid output`);
  return result;
}
