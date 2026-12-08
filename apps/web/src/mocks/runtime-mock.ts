import { HttpResponse, http } from 'msw';
import conversationCreatedFixture from '../../../../docs/contracts/runtime-v1/conversation.created.json' with {
  type: 'json',
};
import conversationDetailFixture from '../../../../docs/contracts/runtime-v1/conversation.detail.json' with {
  type: 'json',
};
import conversationsListFixture from '../../../../docs/contracts/runtime-v1/conversations.list.json' with {
  type: 'json',
};
import meFixture from '../../../../docs/contracts/runtime-v1/me.json' with { type: 'json' };
import notFoundFixture from '../../../../docs/contracts/runtime-v1/problem.not-found.json' with { type: 'json' };
import runFixture from '../../../../docs/contracts/runtime-v1/run.json' with { type: 'json' };
import sessionCreatedFixture from '../../../../docs/contracts/runtime-v1/session.created.json' with { type: 'json' };
import startersFixture from '../../../../docs/contracts/runtime-v1/starters.json' with { type: 'json' };
import streamAnsweredFixture from '../../../../docs/contracts/runtime-v1/stream.answered.json' with { type: 'json' };
import streamCancelledFixture from '../../../../docs/contracts/runtime-v1/stream.cancelled.json' with { type: 'json' };
import streamClarifiedFixture from '../../../../docs/contracts/runtime-v1/stream.clarified.json' with { type: 'json' };
import streamCompareFixture from '../../../../docs/contracts/runtime-v1/stream.compare.json' with { type: 'json' };
import streamConfirmationFixture from '../../../../docs/contracts/runtime-v1/stream.confirmation.json' with {
  type: 'json',
};
import streamFailedFixture from '../../../../docs/contracts/runtime-v1/stream.failed.json' with { type: 'json' };
import streamRefusedFixture from '../../../../docs/contracts/runtime-v1/stream.refused.json' with { type: 'json' };
import type {
  ConnectionItem,
  ConversationDetail,
  ConversationSummary,
  Feedback,
  RuntimeEvent,
  UiTurn,
} from '../types.js';

export interface MockRuntimeState {
  conversations: ConversationSummary[];
  details: Map<string, ConversationDetail>;
  runs: Map<string, UiTurn>;
  cancelledRuns: Set<string>;
  connections: ConnectionItem[];
  lastSentMessage: { conversationId: string; text: string; replacesRunId: string | null } | null;
  streamDelayMs: number;
  dropNextStream: boolean;
}

export function createMockRuntimeState(): MockRuntimeState {
  const conversations = structuredClone(conversationsListFixture.conversations) as ConversationSummary[];
  const detail = structuredClone(conversationDetailFixture) as ConversationDetail;
  const details = new Map<string, ConversationDetail>([[detail.conversation.id, detail]]);
  const runs = new Map<string, UiTurn>([[(runFixture as UiTurn).runId, structuredClone(runFixture) as UiTurn]]);
  for (const t of detail.turns) runs.set(t.runId, structuredClone(t));

  return {
    conversations,
    details,
    runs,
    cancelledRuns: new Set(),
    connections: [
      {
        id: 'm365',
        name: 'Microsoft 365',
        scopes: ['Mail.Read', 'Mail.Send', 'Calendars.ReadWrite'],
        connected: false,
      },
      { id: 'google', name: 'Google Workspace', scopes: ['gmail.readonly', 'calendar.events'], connected: true },
    ],
    lastSentMessage: null,
    streamDelayMs: 5,
    dropNextStream: false,
  };
}

function pickStreamForQuestion(question: string): RuntimeEvent[] {
  const q = question.toLowerCase();
  if (q.includes('compare')) return structuredClone(streamCompareFixture) as RuntimeEvent[];
  if (q.includes('weather')) return structuredClone(streamRefusedFixture) as RuntimeEvent[];
  if (q.includes('which')) return structuredClone(streamClarifiedFixture) as RuntimeEvent[];
  if (q.includes('fail')) return structuredClone(streamFailedFixture) as RuntimeEvent[];
  if (q.includes('email') || q.includes('confirm')) return structuredClone(streamConfirmationFixture) as RuntimeEvent[];
  if (q.includes('general') || q.includes('cagr')) {
    return [
      {
        event: 'run.started',
        data: { runId: '01938a6e-5000-7c00-9000-000000000099', conversationId: '01938a6e-4c2a-7d10-8a00-000000000001' },
      },
      {
        event: 'block',
        data: {
          runId: '01938a6e-5000-7c00-9000-000000000099',
          block: {
            type: 'text',
            text: 'CAGR stands for Compound Annual Growth Rate.',
            origin: 'general',
          },
        },
      },
      {
        event: 'run.completed',
        data: {
          runId: '01938a6e-5000-7c00-9000-000000000099',
          outcome: 'answered',
          timings: { planMs: 120, queryMs: 0, totalMs: 240 },
          llm: {
            calls: 2,
            inputTokens: 400,
            outputTokens: 45,
            promptTokens: 400,
            retrievalRetry: false,
            provider: 'ollama',
            model: 'example-model',
          },
        },
      },
    ];
  }
  return structuredClone(streamAnsweredFixture) as RuntimeEvent[];
}

export function createRuntimeMockHandlers(state: MockRuntimeState) {
  let createdCount = 0;

  return [
    http.get('*/dev/meta', () => HttpResponse.json({ tenants: [] })),
    http.post('*/runtime/v1/sessions', () => HttpResponse.json(sessionCreatedFixture, { status: 201 })),
    http.delete('*/runtime/v1/sessions/current', () => new HttpResponse(null, { status: 204 })),
    http.get('*/runtime/v1/me', () => HttpResponse.json(meFixture)),
    http.get('*/runtime/v1/starters', () => HttpResponse.json(startersFixture)),

    http.get('*/runtime/v1/conversations', ({ request }) => {
      const url = new URL(request.url);
      const q = (url.searchParams.get('query') ?? '').trim().toLowerCase();
      const filtered = q
        ? state.conversations.filter((c) => (c.title ?? '').toLowerCase().includes(q))
        : state.conversations;
      return HttpResponse.json({ conversations: filtered, nextCursor: null });
    }),

    http.post('*/runtime/v1/conversations', () => {
      createdCount += 1;
      const id =
        createdCount === 1
          ? conversationCreatedFixture.conversationId
          : `01938a6e-4c2a-7d10-8a00-00000000010${createdCount}`;
      const summary: ConversationSummary = {
        id,
        title: null,
        createdAt: '2026-11-15T16:00:00Z',
        updatedAt: '2026-11-15T16:00:00Z',
      };
      state.conversations = [summary, ...state.conversations.filter((c) => c.id !== id)];
      state.details.set(id, { conversation: summary, turns: [] });
      return HttpResponse.json({ conversationId: id }, { status: 201 });
    }),

    http.get('*/runtime/v1/conversations/:id', ({ params }) => {
      const id = String(params.id);
      const detail = state.details.get(id);
      if (!detail) {
        const summary = state.conversations.find((c) => c.id === id);
        if (!summary) return HttpResponse.json(notFoundFixture, { status: 404 });
        return HttpResponse.json({ conversation: summary, turns: [] });
      }
      return HttpResponse.json(detail);
    }),

    http.patch('*/runtime/v1/conversations/:id', async ({ params, request }) => {
      const id = String(params.id);
      const body = (await request.json()) as { title: string };
      const existing = state.conversations.find((c) => c.id === id);
      if (!existing) return HttpResponse.json(notFoundFixture, { status: 404 });
      const updated: ConversationSummary = { ...existing, title: body.title.trim() };
      state.conversations = state.conversations.map((c) => (c.id === id ? updated : c));
      const detail = state.details.get(id);
      if (detail) detail.conversation = updated;
      return HttpResponse.json(updated);
    }),

    http.delete('*/runtime/v1/conversations/:id', ({ params }) => {
      const id = String(params.id);
      state.conversations = state.conversations.filter((c) => c.id !== id);
      state.details.delete(id);
      return new HttpResponse(null, { status: 204 });
    }),

    http.post('*/runtime/v1/conversations/:id/messages', async ({ params, request }) => {
      const conversationId = String(params.id);
      const body = (await request.json()) as { text: string; replacesRunId?: string | null };
      state.lastSentMessage = {
        conversationId,
        text: body.text,
        replacesRunId: body.replacesRunId ?? null,
      };

      const events = pickStreamForQuestion(body.text);
      const startedEvt = events.find((e) => e.event === 'run.started');
      const runId =
        startedEvt?.event === 'run.started' ? startedEvt.data.runId : '01938a6e-5000-7c00-9000-000000000088';

      // Update conversation title on first question if null.
      const conv = state.conversations.find((c) => c.id === conversationId);
      if (conv && conv.title === null) {
        conv.title = body.text.slice(0, 80);
      }

      // Store final turn in state.runs for GET /runs/:runId recovery & detail reload.
      const blocks = events
        .filter((e): e is Extract<RuntimeEvent, { event: 'block' }> => e.event === 'block')
        .map((e) => e.data.block);
      const completed = events.find(
        (e): e is Extract<RuntimeEvent, { event: 'run.completed' }> => e.event === 'run.completed',
      );
      const storedTurn: UiTurn = {
        runId,
        question: body.text,
        createdAt: '2026-11-15T16:00:05Z',
        finishedAt: '2026-11-15T16:00:07Z',
        status: completed ? 'done' : 'failed',
        outcome: completed?.data.outcome ?? 'failed',
        blocks,
        feedback: null,
      };
      state.runs.set(runId, storedTurn);
      const detail = state.details.get(conversationId);
      if (detail) {
        const baseTurns = body.replacesRunId
          ? detail.turns.filter((t) => t.runId !== body.replacesRunId)
          : detail.turns;
        detail.turns = [...baseTurns, storedTurn as ConversationDetail['turns'][number]];
      }

      const dropThisStream = state.dropNextStream;
      state.dropNextStream = false;

      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          let counter = 0;
          controller.enqueue(encoder.encode(': keep-alive\n\n'));
          for (const evt of events) {
            if (state.cancelledRuns.has(runId)) {
              const cancelEvents = structuredClone(streamCancelledFixture) as RuntimeEvent[];
              const terminal = cancelEvents[cancelEvents.length - 1];
              if (terminal) {
                counter += 1;
                controller.enqueue(
                  encoder.encode(`id: ${counter}\nevent: ${terminal.event}\ndata: ${JSON.stringify({ runId })}\n\n`),
                );
              }
              break;
            }
            if (dropThisStream && (evt.event === 'run.completed' || evt.event === 'run.failed')) {
              // Simulate dropped connection before terminal SSE event.
              break;
            }
            if (state.streamDelayMs > 0) {
              await new Promise((r) => setTimeout(r, state.streamDelayMs));
            }
            counter += 1;
            controller.enqueue(
              encoder.encode(`id: ${counter}\nevent: ${evt.event}\ndata: ${JSON.stringify(evt.data)}\n\n`),
            );
          }
          controller.close();
        },
      });

      return new HttpResponse(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8' },
      });
    }),

    http.get('*/runtime/v1/runs/:runId', ({ params }) => {
      const run = state.runs.get(String(params.runId));
      if (!run) return HttpResponse.json(notFoundFixture, { status: 404 });
      return HttpResponse.json(run);
    }),

    http.post('*/runtime/v1/runs/:runId/cancel', ({ params }) => {
      const runId = String(params.runId);
      state.cancelledRuns.add(runId);
      const existing = state.runs.get(runId);
      if (existing) existing.status = 'cancelled';
      return new HttpResponse(null, { status: 202 });
    }),

    http.put('*/runtime/v1/runs/:runId/feedback', async ({ params, request }) => {
      const runId = String(params.runId);
      const fb = (await request.json()) as Feedback;
      const existing = state.runs.get(runId);
      if (existing) existing.feedback = fb;
      return new HttpResponse(null, { status: 204 });
    }),

    http.delete('*/runtime/v1/runs/:runId/feedback', ({ params }) => {
      const runId = String(params.runId);
      const existing = state.runs.get(runId);
      if (existing) existing.feedback = null;
      return new HttpResponse(null, { status: 204 });
    }),

    http.post('*/runtime/v1/confirmations/:id/:decision', ({ params }) => {
      const decision = String(params.decision);
      if (decision === 'deny') {
        return HttpResponse.json({ status: 'denied', blocks: [] });
      }
      return HttpResponse.json({
        status: 'ok',
        blocks: [{ type: 'text', text: 'Email sent to ops@example.com.' }],
      });
    }),

    http.get('*/runtime/v1/connections', () => HttpResponse.json({ connections: state.connections })),

    http.post('*/runtime/v1/connections/:id/start', ({ params }) =>
      HttpResponse.json({ authorizeUrl: `https://auth.example.test/oauth/${String(params.id)}` }),
    ),

    http.delete('*/runtime/v1/connections/:id', ({ params }) => {
      const id = String(params.id);
      state.connections = state.connections.map((c) => (c.id === id ? { ...c, connected: false } : c));
      return new HttpResponse(null, { status: 204 });
    }),
  ];
}
