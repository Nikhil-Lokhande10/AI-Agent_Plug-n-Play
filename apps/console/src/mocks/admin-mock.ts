import { HttpResponse, http } from 'msw';
import type { AdminFeedbackItem, AdminPlanItem, HealthResponse, PlanStatus } from '../types.js';

export interface MockAdminState {
  plans: AdminPlanItem[];
  feedback: AdminFeedbackItem[];
  health: HealthResponse;
  requireAdminHeader: boolean;
}

export function createMockAdminState(): MockAdminState {
  return {
    requireAdminHeader: true,
    plans: [
      {
        id: '01938a6e-7000-7c00-9000-000000000001',
        question: 'Revenue by store last month',
        status: 'pending',
        sourceId: 'pagila',
        layerVersion: '2026-12-06.1',
        policyVersion: '2026-12-08.1',
        plannerOutput: { kind: 'query', query: { metrics: ['revenue'], dimensions: ['store'] } },
        hits: 0,
        fromRun: '01938a6e-5000-7c00-9000-000000000011',
      },
    ],
    feedback: [
      {
        runId: '01938a6e-5000-7c00-9000-000000000013',
        question: 'Revenue this quarter compared with last quarter',
        outcome: 'answered',
        rating: 'down',
        comment: 'Break down by store too',
        at: '2026-12-08T09:10:00Z',
      },
    ],
    health: {
      status: 'ok',
      checks: {
        coreDb: 'ok',
        sources: {
          'demo-ops': { status: 'ok', layerVersion: '2026-12-02.1' },
          pagila: { status: 'ok', layerVersion: '2026-12-06.1' },
        },
        llm: 'reachable',
      },
    },
  };
}

export function createAdminMockHandlers(state: MockAdminState) {
  const checkAdmin = (request: Request) => {
    if (!state.requireAdminHeader) return null;
    const roles = (request.headers.get('x-dev-roles') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!roles.includes('admin')) {
      return HttpResponse.json(
        {
          type: 'https://errors.wingman.local/FORBIDDEN',
          title: 'Forbidden',
          status: 403,
          code: 'FORBIDDEN',
          detail: 'this needs the admin role',
        },
        { status: 403 },
      );
    }
    return null;
  };

  return [
    http.get('*/dev/meta', () => HttpResponse.json({ tenants: [] })),
    http.get('*/admin/v1/plans', ({ request }) => {
      const denied = checkAdmin(request);
      if (denied) return denied;
      const status = (new URL(request.url).searchParams.get('status') ?? 'pending') as PlanStatus;
      return HttpResponse.json({ plans: state.plans.filter((p) => p.status === status) });
    }),
    http.post('*/admin/v1/plans/:id/approve', ({ params, request }) => {
      const denied = checkAdmin(request);
      if (denied) return denied;
      const id = String(params.id);
      state.plans = state.plans.map((p) => (p.id === id ? { ...p, status: 'approved' } : p));
      return new HttpResponse(null, { status: 204 });
    }),
    http.post('*/admin/v1/plans/:id/reject', ({ params, request }) => {
      const denied = checkAdmin(request);
      if (denied) return denied;
      const id = String(params.id);
      state.plans = state.plans.map((p) => (p.id === id ? { ...p, status: 'rejected' } : p));
      return new HttpResponse(null, { status: 204 });
    }),
    http.get('*/admin/v1/feedback', ({ request }) => {
      const denied = checkAdmin(request);
      if (denied) return denied;
      return HttpResponse.json({ feedback: state.feedback });
    }),
    http.get('*/health', () => HttpResponse.json(state.health)),
  ];
}
