import type {
  ConfirmationDecisionResponse,
  ConnectionItem,
  ConversationDetail,
  ConversationSummary,
  DevTenantInfo,
  Feedback,
  MeResponse,
  ModelInfo,
  PcApp,
  PcDevice,
  PcEvent,
  Problem,
  RuntimeEvent,
  SessionResponse,
  StartersResponse,
  UiTurn,
} from './types.js';

export class ApiProblemError extends Error {
  readonly problem: Problem;

  constructor(problem: Problem) {
    super(problem.detail ?? problem.title);
    this.name = 'ApiProblemError';
    this.problem = problem;
  }
}

/** Maps RFC 9457 problem codes to user-facing messages (docs/contracts/runtime-api-v1.md §4). */
export function uiMessageForProblem(p: Problem): string {
  switch (p.code) {
    case 'UNAUTHENTICATED':
    case 'TENANT_UNKNOWN':
      return 'Your session has ended. Please sign in again.';
    case 'NOT_FOUND':
      return 'That conversation or run could not be found.';
    case 'INPUT_INVALID':
    case 'QUERY_TOO_EXPENSIVE':
      return p.detail ?? p.title;
    case 'LIMIT_EXCEEDED':
      return 'A run is already active in this conversation. Stop it before sending another message.';
    case 'SOURCE_UNAVAILABLE':
      return 'The data source is unavailable right now.';
    case 'PLANNER_TIMEOUT':
      return 'The model took too long to answer. Try again, or pick a smaller model.';
    case 'FORBIDDEN':
      return p.detail ?? 'You do not have permission for this action.';
    default:
      return p.title || 'Something went wrong.';
  }
}

export interface AuthState {
  /** Opaque session token kept strictly in memory (never in localStorage). */
  sessionToken: string | null;
  devTenant: string;
  devUser: string;
  devRoles: string;
  /** Optional host assertion provider (widget postMessage bridge or host sign-in). */
  requestAssertion?: (() => Promise<string | null>) | undefined;
}

export interface RuntimeClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  initialAuth?: Partial<AuthState>;
  onSessionExpired?: () => void;
}

export function createRuntimeClient(options: RuntimeClientOptions = {}) {
  const baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

  const auth: AuthState = {
    sessionToken: options.initialAuth?.sessionToken ?? null,
    devTenant: options.initialAuth?.devTenant ?? '',
    devUser: options.initialAuth?.devUser ?? 'user-1',
    devRoles: options.initialAuth?.devRoles ?? 'member',
    requestAssertion: options.initialAuth?.requestAssertion,
  };

  function setAuth(patch: Partial<AuthState>) {
    Object.assign(auth, patch);
  }

  function getAuth(): Readonly<AuthState> {
    return auth;
  }

  function authHeaders(): Record<string, string> {
    if (auth.sessionToken) return { authorization: `Bearer ${auth.sessionToken}` };
    const h: Record<string, string> = {};
    if (auth.devTenant) h['x-dev-tenant'] = auth.devTenant;
    if (auth.devUser) h['x-dev-user'] = auth.devUser;
    if (auth.devRoles) h['x-dev-roles'] = auth.devRoles;
    return h;
  }

  async function parseProblem(res: Response): Promise<Problem> {
    try {
      const body = (await res.json()) as Partial<Problem>;
      if (body && typeof body.code === 'string') {
        return {
          type: body.type ?? 'about:blank',
          title: body.title ?? 'Request failed',
          status: body.status ?? res.status,
          code: body.code,
          ...(body.detail !== undefined ? { detail: body.detail } : {}),
        };
      }
    } catch {
      // Fall back to generic status problem below.
    }
    return {
      type: 'about:blank',
      title: res.statusText || 'Request failed',
      status: res.status,
      code: res.status === 401 ? 'UNAUTHENTICATED' : res.status === 404 ? 'NOT_FOUND' : 'INTERNAL',
    };
  }

  async function tryRefreshSession(): Promise<boolean> {
    if (!auth.requestAssertion) return false;
    const assertion = await auth.requestAssertion();
    if (!assertion) return false;
    const res = await fetchFn(`${baseUrl}/runtime/v1/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ assertion }),
    });
    if (!res.ok) return false;
    const session = (await res.json()) as SessionResponse;
    auth.sessionToken = session.token;
    return true;
  }

  async function requestJson<T>(path: string, init: RequestInit = {}, allowRetry = true): Promise<T> {
    const hasBody = init.body !== undefined;
    const res = await fetchFn(`${baseUrl}${path}`, {
      ...init,
      headers: {
        accept: 'application/json',
        ...(hasBody ? { 'content-type': 'application/json' } : {}),
        ...authHeaders(),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (res.status === 401 && allowRetry && (await tryRefreshSession())) {
      return requestJson<T>(path, init, false);
    }
    if (!res.ok) {
      const prob = await parseProblem(res);
      if (prob.status === 401) options.onSessionExpired?.();
      throw new ApiProblemError(prob);
    }
    if (res.status === 204 || res.status === 202) return undefined as T;
    return (await res.json()) as T;
  }

  return {
    setAuth,
    getAuth,

    async exchangeSession(assertion: string): Promise<SessionResponse> {
      const res = await fetchFn(`${baseUrl}/runtime/v1/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ assertion }),
      });
      if (!res.ok) throw new ApiProblemError(await parseProblem(res));
      const session = (await res.json()) as SessionResponse;
      auth.sessionToken = session.token;
      return session;
    },

    async revokeSession(): Promise<void> {
      try {
        await requestJson<void>('/runtime/v1/sessions/current', { method: 'DELETE' }, false);
      } finally {
        auth.sessionToken = null;
      }
    },

    getMe(): Promise<MeResponse> {
      return requestJson<MeResponse>('/runtime/v1/me');
    },

    getStarters(): Promise<StartersResponse> {
      return requestJson<StartersResponse>('/runtime/v1/starters');
    },

    async listModels(): Promise<ModelInfo[]> {
      return (await requestJson<{ models: ModelInfo[] }>('/runtime/v1/models')).models;
    },

    async listDevices(): Promise<PcDevice[]> {
      return (await requestJson<{ devices: PcDevice[] }>('/runtime/v1/devices')).devices;
    },

    createPairingCode(): Promise<{ code: string; expiresAt: string }> {
      return requestJson('/runtime/v1/devices/pairing-codes', { method: 'POST' });
    },

    removeDevice(id: string): Promise<void> {
      return requestJson(`/runtime/v1/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },

    async listPcApps(): Promise<PcApp[]> {
      return (await requestJson<{ apps: PcApp[] }>('/runtime/v1/computer/apps')).apps;
    },

    decidePcAction(confirmationId: string, decision: 'approve' | 'deny'): Promise<{ status: string }> {
      return requestJson(`/runtime/v1/computer/confirmations/${encodeURIComponent(confirmationId)}/${decision}`, {
        method: 'POST',
      });
    },

    /** Runs one PC task; aborting the signal closes the stream, which stops the agent. */
    async runPcTask(
      body: { deviceId: string; goal: string; apps: string[]; model?: string },
      signal: AbortSignal,
      onEvent: (e: PcEvent) => void,
    ): Promise<void> {
      const res = await fetchFn(`${baseUrl}/runtime/v1/computer/sessions`, {
        method: 'POST',
        headers: { accept: 'text/event-stream', 'content-type': 'application/json', ...authHeaders() },
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok || !res.body) throw new ApiProblemError(await parseProblem(res));
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += value;
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        for (const f of frames) {
          const event = /^event: (.*)$/m.exec(f)?.[1];
          const data = /^data: (.*)$/m.exec(f)?.[1];
          if (event && data) onEvent({ event, data: JSON.parse(data) } as PcEvent);
        }
      }
    },

    listConversations(params: { query?: string; cursor?: string; limit?: number } = {}): Promise<{
      conversations: ConversationSummary[];
      nextCursor: string | null;
    }> {
      const qs = new URLSearchParams();
      if (params.query && params.query.trim().length > 0) qs.set('query', params.query.trim());
      if (params.cursor) qs.set('cursor', params.cursor);
      if (params.limit !== undefined) qs.set('limit', String(params.limit));
      const suffix = qs.size > 0 ? `?${qs.toString()}` : '';
      return requestJson(`/runtime/v1/conversations${suffix}`);
    },

    createConversation(): Promise<{ conversationId: string }> {
      return requestJson('/runtime/v1/conversations', { method: 'POST', body: '{}' });
    },

    getConversation(id: string): Promise<ConversationDetail> {
      return requestJson(`/runtime/v1/conversations/${encodeURIComponent(id)}`);
    },

    renameConversation(id: string, title: string): Promise<ConversationSummary> {
      return requestJson(`/runtime/v1/conversations/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: title.trim() }),
      });
    },

    deleteConversation(id: string): Promise<void> {
      return requestJson(`/runtime/v1/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },

    getRun(runId: string): Promise<UiTurn> {
      return requestJson(`/runtime/v1/runs/${encodeURIComponent(runId)}`);
    },

    cancelRun(runId: string): Promise<void> {
      return requestJson(`/runtime/v1/runs/${encodeURIComponent(runId)}/cancel`, {
        method: 'POST',
        body: '{}',
      });
    },

    putFeedback(runId: string, feedback: Feedback): Promise<void> {
      return requestJson(`/runtime/v1/runs/${encodeURIComponent(runId)}/feedback`, {
        method: 'PUT',
        body: JSON.stringify(feedback),
      });
    },

    deleteFeedback(runId: string): Promise<void> {
      return requestJson(`/runtime/v1/runs/${encodeURIComponent(runId)}/feedback`, { method: 'DELETE' });
    },

    decideConfirmation(id: string, decision: 'approve' | 'deny'): Promise<ConfirmationDecisionResponse> {
      return requestJson(`/runtime/v1/confirmations/${encodeURIComponent(id)}/${decision}`, {
        method: 'POST',
      });
    },

    async listConnections(): Promise<ConnectionItem[]> {
      try {
        const res = await requestJson<{ connections: ConnectionItem[] }>('/runtime/v1/connections');
        return res.connections;
      } catch (e) {
        if (e instanceof ApiProblemError && e.problem.status === 404) return [];
        throw e;
      }
    },

    startConnection(id: string): Promise<{ authorizeUrl: string }> {
      return requestJson(`/runtime/v1/connections/${encodeURIComponent(id)}/start`, { method: 'POST' });
    },

    disconnectConnection(id: string): Promise<void> {
      return requestJson(`/runtime/v1/connections/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },

    async getDevTenants(): Promise<DevTenantInfo[]> {
      try {
        const res = await fetchFn(`${baseUrl}/dev/meta`, { headers: { accept: 'application/json' } });
        if (!res.ok) return [];
        const body = (await res.json()) as { tenants?: DevTenantInfo[] };
        return body.tenants ?? [];
      } catch {
        return [];
      }
    },

    /**
     * Streams a message over POST /runtime/v1/conversations/:id/messages (SSE).
     * Automatically ignores unknown additive events and recovers via GET /runs/:runId
     * if the stream drops without a terminal event (runtime-api-v1.md §2.9, §3).
     */
    async streamMessage(params: {
      conversationId: string;
      text: string;
      replacesRunId?: string | null;
      model?: string | null;
      signal?: AbortSignal;
      pollIntervalMs?: number;
      onEvent: (evt: RuntimeEvent) => void;
      onRecoveredTurn?: (turn: UiTurn) => void;
    }): Promise<void> {
      const payload: { text: string; replacesRunId?: string; model?: string } = { text: params.text };
      if (params.model) payload.model = params.model;
      if (params.replacesRunId) payload.replacesRunId = params.replacesRunId;

      let res = await fetchFn(
        `${baseUrl}/runtime/v1/conversations/${encodeURIComponent(params.conversationId)}/messages`,
        {
          method: 'POST',
          headers: {
            accept: 'text/event-stream',
            'content-type': 'application/json',
            ...authHeaders(),
          },
          body: JSON.stringify(payload),
          ...(params.signal ? { signal: params.signal } : {}),
        },
      );

      if (res.status === 401 && (await tryRefreshSession())) {
        res = await fetchFn(
          `${baseUrl}/runtime/v1/conversations/${encodeURIComponent(params.conversationId)}/messages`,
          {
            method: 'POST',
            headers: {
              accept: 'text/event-stream',
              'content-type': 'application/json',
              ...authHeaders(),
            },
            body: JSON.stringify(payload),
            ...(params.signal ? { signal: params.signal } : {}),
          },
        );
      }

      if (!res.ok) {
        const prob = await parseProblem(res);
        if (prob.status === 401) options.onSessionExpired?.();
        throw new ApiProblemError(prob);
      }

      if (!res.body) throw new Error('Stream body unavailable');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let activeRunId: string | null = null;
      let sawTerminal = false;

      const KNOWN_EVENTS = new Set(['run.started', 'step', 'block', 'run.completed', 'run.failed', 'run.cancelled']);

      const processFrame = (frame: string) => {
        const lines = frame.split(/\r?\n/);
        let eventName = '';
        const dataLines: string[] = [];
        for (const line of lines) {
          if (!line || line.startsWith(':')) continue;
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (!eventName || dataLines.length === 0 || !KNOWN_EVENTS.has(eventName)) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(dataLines.join('\n'));
        } catch {
          return;
        }
        const evt = { event: eventName, data: parsed } as RuntimeEvent;
        if (evt.event === 'run.started') activeRunId = evt.data.runId;
        if (evt.event === 'run.completed' || evt.event === 'run.failed' || evt.event === 'run.cancelled') {
          sawTerminal = true;
        }
        params.onEvent(evt);
      };

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            if (frame.trim().length > 0) processFrame(frame);
          }
        }
        buffer += decoder.decode();
        if (buffer.trim().length > 0) processFrame(buffer);
      } catch (err) {
        if (params.signal?.aborted) return;
        if (!activeRunId) throw err;
      }

      if (!sawTerminal && activeRunId && !params.signal?.aborted) {
        const interval = params.pollIntervalMs ?? 1000;
        for (let attempt = 0; attempt < 30; attempt++) {
          if (params.signal?.aborted) return;
          const turn = await requestJson<UiTurn>(`/runtime/v1/runs/${encodeURIComponent(activeRunId)}`);
          if (turn.status !== 'running') {
            params.onRecoveredTurn?.(turn);
            return;
          }
          await new Promise<void>((resolve) => setTimeout(resolve, interval));
        }
      }
    },
  };
}

export type RuntimeClient = ReturnType<typeof createRuntimeClient>;
