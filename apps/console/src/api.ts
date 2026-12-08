import type { AdminFeedbackItem, AdminPlanItem, HealthResponse, PlanStatus, Problem } from './types.js';

export class ConsoleApiError extends Error {
  readonly problem: Problem;

  constructor(problem: Problem) {
    super(problem.detail ?? problem.title);
    this.name = 'ConsoleApiError';
    this.problem = problem;
  }
}

export interface AdminAuth {
  sessionToken: string | null;
  devTenant: string;
  devUser: string;
  devRoles: string;
}

export interface AdminClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  initialAuth?: Partial<AdminAuth>;
}

export function createAdminClient(options: AdminClientOptions = {}) {
  const baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

  const auth: AdminAuth = {
    sessionToken: options.initialAuth?.sessionToken ?? null,
    devTenant: options.initialAuth?.devTenant ?? '',
    devUser: options.initialAuth?.devUser ?? 'admin-1',
    devRoles: options.initialAuth?.devRoles ?? 'member,admin',
  };

  function setAuth(patch: Partial<AdminAuth>) {
    Object.assign(auth, patch);
  }

  function getAuth(): Readonly<AdminAuth> {
    return auth;
  }

  function headers(): Record<string, string> {
    if (auth.sessionToken) return { authorization: `Bearer ${auth.sessionToken}` };
    const h: Record<string, string> = {};
    if (auth.devTenant) h['x-dev-tenant'] = auth.devTenant;
    if (auth.devUser) h['x-dev-user'] = auth.devUser;
    if (auth.devRoles) h['x-dev-roles'] = auth.devRoles;
    return h;
  }

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetchFn(`${baseUrl}${path}`, {
      ...init,
      headers: {
        accept: 'application/json',
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers(),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (!res.ok) {
      let prob: Problem = {
        type: 'about:blank',
        title: res.statusText || 'Request failed',
        status: res.status,
        code: res.status === 403 ? 'FORBIDDEN' : res.status === 401 ? 'UNAUTHENTICATED' : 'INTERNAL',
      };
      try {
        const j = (await res.json()) as Partial<Problem>;
        if (j && typeof j.code === 'string') {
          prob = {
            type: j.type ?? 'about:blank',
            title: j.title ?? prob.title,
            status: j.status ?? res.status,
            code: j.code,
            ...(j.detail !== undefined ? { detail: j.detail } : {}),
          };
        }
      } catch {
        // Keep status fallback.
      }
      throw new ConsoleApiError(prob);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  return {
    setAuth,
    getAuth,

    async listPlans(status: PlanStatus = 'pending'): Promise<AdminPlanItem[]> {
      const res = await request<{ plans: AdminPlanItem[] }>(`/admin/v1/plans?status=${encodeURIComponent(status)}`);
      return res.plans;
    },

    approvePlan(id: string): Promise<void> {
      return request(`/admin/v1/plans/${encodeURIComponent(id)}/approve`, { method: 'POST' });
    },

    rejectPlan(id: string): Promise<void> {
      return request(`/admin/v1/plans/${encodeURIComponent(id)}/reject`, { method: 'POST' });
    },

    async listFeedback(): Promise<AdminFeedbackItem[]> {
      const res = await request<{ feedback: AdminFeedbackItem[] }>('/admin/v1/feedback');
      return res.feedback;
    },

    getHealth(): Promise<HealthResponse> {
      return request('/health');
    },

    async getDevTenants(): Promise<Array<{ slug: string; name: string; source: string }>> {
      try {
        const res = await fetchFn(`${baseUrl}/dev/meta`, { headers: { accept: 'application/json' } });
        if (!res.ok) return [];
        const body = (await res.json()) as { tenants?: Array<{ slug: string; name: string; source: string }> };
        return body.tenants ?? [];
      } catch {
        return [];
      }
    },
  };
}

export type AdminClient = ReturnType<typeof createAdminClient>;
