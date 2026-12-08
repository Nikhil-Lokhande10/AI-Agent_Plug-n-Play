export const PROBLEM_CODES = [
  'CONFIG_INVALID',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'LICENCE_REQUIRED',
  'TENANT_UNKNOWN',
  'INPUT_INVALID',
  'NOT_FOUND',
  'PLANNER_FAILED',
  'PLANNER_TIMEOUT',
  'REQUEST_INVALID',
  'METRIC_UNKNOWN',
  'DIMENSION_UNREACHABLE',
  'VALUE_UNKNOWN',
  'QUERY_TIMEOUT',
  'QUERY_TOO_EXPENSIVE',
  'QUERY_FAILED',
  'SOURCE_UNAVAILABLE',
  'ROLE_UNSAFE',
  'PACK_INVALID',
  'PACK_LOAD_FAILED',
  'TOOL_OUTPUT_INVALID',
  'AUDIT_WRITE_FAILED',
  'LIMIT_EXCEEDED',
  'REMOTE_MODEL_FORBIDDEN',
  'INTERNAL',
] as const;

export type ProblemCode = (typeof PROBLEM_CODES)[number];

/** RFC 9457 problem object. `detail` never carries row values, params, secrets or stacks. */
export interface Problem {
  type: string;
  title: string;
  status: number;
  code: ProblemCode;
  detail?: string;
  instance?: string;
}

const META: Record<ProblemCode, [status: number, title: string]> = {
  CONFIG_INVALID: [500, 'Configuration is invalid'],
  UNAUTHENTICATED: [401, 'Not authenticated'],
  FORBIDDEN: [403, 'Not allowed'],
  LICENCE_REQUIRED: [403, 'A valid licence is required'],
  TENANT_UNKNOWN: [401, 'Unknown tenant'],
  INPUT_INVALID: [400, 'Input is invalid'],
  NOT_FOUND: [404, 'Not found'],
  PLANNER_FAILED: [502, 'The planner failed'],
  PLANNER_TIMEOUT: [504, 'The planner timed out'],
  REQUEST_INVALID: [422, 'The request is invalid'],
  METRIC_UNKNOWN: [422, 'Unknown metric'],
  DIMENSION_UNREACHABLE: [422, 'Dimension not reachable'],
  VALUE_UNKNOWN: [422, 'Unknown value'],
  QUERY_TIMEOUT: [504, 'The query timed out'],
  QUERY_TOO_EXPENSIVE: [422, 'The query is too expensive'],
  QUERY_FAILED: [502, 'The query failed'],
  SOURCE_UNAVAILABLE: [503, 'The data source is unavailable'],
  ROLE_UNSAFE: [500, 'The database role is unsafe'],
  PACK_INVALID: [500, 'A pack is invalid'],
  PACK_LOAD_FAILED: [500, 'A pack failed to load'],
  TOOL_OUTPUT_INVALID: [500, 'A tool returned invalid output'],
  AUDIT_WRITE_FAILED: [500, 'The audit log could not be written'],
  LIMIT_EXCEEDED: [409, 'A limit was exceeded'],
  REMOTE_MODEL_FORBIDDEN: [403, 'Remote model is forbidden'],
  INTERNAL: [500, 'Internal error'],
};

export function problem(code: ProblemCode, detail?: string, status?: number): Problem {
  const [defaultStatus, title] = META[code];
  const p: Problem = { type: `https://errors.wingman.local/${code}`, title, status: status ?? defaultStatus, code };
  if (detail !== undefined) p.detail = detail;
  return p;
}

export class WingmanError extends Error {
  readonly problem: Problem;
  constructor(code: ProblemCode, detail?: string, options?: { status?: number; cause?: unknown }) {
    super(detail ?? code, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'WingmanError';
    this.problem = problem(code, detail, options?.status);
  }
  get code(): ProblemCode {
    return this.problem.code;
  }
}

/** Turn anything thrown into a safe Problem: unknown errors never leak their message. */
export function toProblem(err: unknown): Problem {
  return err instanceof WingmanError ? err.problem : problem('INTERNAL');
}
