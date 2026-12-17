import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ChatApp } from '../src/App.js';
import { createRuntimeClient } from '../src/api.js';
import { createMockRuntimeState, createRuntimeMockHandlers } from '../src/mocks/runtime-mock.js';

// Model choice and "Use my PC" in the chat app (computer-use-v1 §6).
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollTo ??= () => {};

const pc = { connected: true, sent: [] as unknown[], started: [] as unknown[], decided: [] as string[] };
let events: { event: string; data: object }[] = [];
let release: () => void = () => {};
const enc = new TextEncoder();
const frame = (e: { event: string; data: object }) =>
  enc.encode(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);

const handlers = [
  http.get('*/runtime/v1/models', () =>
    HttpResponse.json({
      models: [
        { id: 'chat:7b', size: '7.6B', vision: false, default: true },
        { id: 'tiny:1b', size: '1B', vision: false, default: false },
        { id: 'eyes:4b', size: '3.9B', vision: true, default: false },
      ],
    }),
  ),
  http.get('*/runtime/v1/devices', () =>
    HttpResponse.json({
      devices: [{ id: 'd1', name: 'Desk PC', createdAt: '2026-12-17T00:00:00Z', connected: pc.connected }],
    }),
  ),
  http.post('*/runtime/v1/devices/pairing-codes', () =>
    HttpResponse.json({ code: 'ABCD-EF23', expiresAt: '2026-12-17T00:10:00Z' }, { status: 201 }),
  ),
  http.get('*/runtime/v1/computer/apps', () =>
    HttpResponse.json({
      apps: [
        { name: 'Calculator', tier: 'full' },
        { name: 'Paint', tier: 'click' },
      ],
    }),
  ),
  http.post('*/runtime/v1/computer/confirmations/:id/:decision', ({ params }) => {
    pc.decided.push(`${params.id}:${params.decision}`);
    release();
    return HttpResponse.json({ status: 'approved' });
  }),
  http.post('*/runtime/v1/computer/sessions', async ({ request }) => {
    pc.started.push(await request.json());
    const body = new ReadableStream({
      async start(c) {
        for (const e of events) {
          c.enqueue(frame(e));
          if (e.event === 'cu.confirm')
            await new Promise<void>((r) => {
              release = r;
            });
        }
        c.close();
      },
    });
    return new HttpResponse(body, { headers: { 'content-type': 'text/event-stream' } });
  }),
];
const server = setupServer();
beforeAll(() => server.listen());
beforeEach(() => {
  localStorage.clear();
  Object.assign(pc, { connected: true, sent: [], started: [], decided: [] });
  server.resetHandlers(...handlers, ...createRuntimeMockHandlers(createMockRuntimeState()));
  server.events.removeAllListeners();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});
afterAll(() => server.close());

const open = async () => {
  const user = userEvent.setup();
  const view = render(<ChatApp client={createRuntimeClient({ baseUrl: 'http://localhost' })} />);
  await screen.findByRole('button', { name: 'Model: chat:7b' });
  return { user, ...view };
};
const step = (n: number, action: object, target: string | null = null, ok = true) => ({
  event: 'cu.step',
  data: { n, action, target, app: 'Calculator', ok, error: ok ? null : 'the app has no open window' },
});

describe('model picker', () => {
  it('sends the chosen model with the message and remembers it', async () => {
    const { user } = await open();
    let sent: { model?: string } = {};
    server.events.on('request:start', async ({ request }) => {
      if (request.url.endsWith('/messages')) sent = await request.clone().json();
    });
    await user.click(screen.getByRole('button', { name: 'Model: chat:7b' }));
    await user.click(screen.getByRole('button', { name: /tiny:1b/ }));
    expect(screen.getByRole('button', { name: 'Model: tiny:1b' })).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: 'Ask a question' }), 'Revenue by store last month{Enter}');
    await waitFor(() => expect(sent.model).toBe('tiny:1b'));
    expect(localStorage.getItem('wingman.model')).toBe('tiny:1b');
  });
});

describe('use my PC', () => {
  it('needs a model that can see, and an app the user picked', async () => {
    const { user, container } = await open();
    await user.click(screen.getByRole('button', { name: 'Use my PC' }));
    expect(await screen.findByText(/Desk PC is connected/)).toBeTruthy();
    // It switched to the model that can read the screen; the others are listed but cannot be picked.
    await user.click(screen.getByRole('button', { name: 'Model: eyes:4b' }));
    expect((screen.getByRole('button', { name: /chat:7b/ }) as HTMLButtonElement).disabled).toBe(true);
    await user.keyboard('{Escape}');

    await user.type(screen.getByRole('textbox', { name: 'Describe a task for this PC' }), 'Add 2 and 2');
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(await screen.findByRole('button', { name: 'Calculator' }));
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false);
    const a11y = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(a11y.violations).toEqual([]);
  });

  it('shows each step in words, waits for approval, and reports the end', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Use my PC' }));
    await user.click(await screen.findByRole('button', { name: 'Calculator' }));
    events = [
      { event: 'cu.started', data: { sessionId: 's', model: 'eyes:4b' } },
      step(1, { kind: 'open_app', app: 'Calculator' }),
      step(2, { kind: 'click', x: 1, y: 2, count: 1 }, 'Equals'),
      step(3, { kind: 'key', keys: ['ctrl', 'c'] }),
      step(4, { kind: 'scroll' }, null, false),
      {
        event: 'cu.confirm',
        data: {
          confirmationId: 'c1',
          n: 5,
          action: { kind: 'close_app', app: 'Calculator' },
          target: null,
          app: 'Calculator',
          effect: 'close an application',
          fields: [{ name: 'To recipients', value: 'a@x.example' }],
          expiresAt: '2026-12-17T00:02:00Z',
        },
      },
      step(5, { kind: 'close_app', app: 'Calculator' }),
      { event: 'cu.done', data: { outcome: 'completed', reason: 'It is 4.', steps: 5 } },
    ];
    await user.type(screen.getByRole('textbox', { name: 'Describe a task for this PC' }), 'Add 2 and 2{Enter}');
    const task = await screen.findByRole('article', { name: 'PC task' });
    expect(await within(task).findByText('Opened Calculator')).toBeTruthy();
    expect(within(task).getByText('Clicked “Equals”')).toBeTruthy();
    expect(within(task).getByText('Pressed Ctrl + C')).toBeTruthy();
    expect(within(task).getByText(/Could not scroll/)).toBeTruthy();
    expect(within(task).getByText(/Wingman wants to close Calculator/)).toBeTruthy();
    expect(within(task).getByText('a@x.example')).toBeTruthy(); // the card says who it goes to
    expect(screen.getByRole('button', { name: /Using your PC. Stop/ })).toBeTruthy();
    expect(pc.started).toEqual([{ deviceId: 'd1', goal: 'Add 2 and 2', apps: ['Calculator'], model: 'eyes:4b' }]);

    await user.click(within(task).getByRole('button', { name: 'Allow once' }));
    expect(await within(task).findByText('It is 4.')).toBeTruthy();
    expect(pc.decided).toEqual(['c1:approve']);
    expect(screen.queryByRole('button', { name: /Using your PC/ })).toBeNull();
  });

  it('Stop ends the task at once', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Use my PC' }));
    await user.click(await screen.findByRole('button', { name: 'Calculator' }));
    events = [
      {
        event: 'cu.confirm',
        data: {
          confirmationId: 'c2',
          n: 1,
          action: { kind: 'type' },
          target: null,
          app: 'X',
          effect: 'send',
          expiresAt: '',
        },
      },
    ];
    await user.type(screen.getByRole('textbox', { name: 'Describe a task for this PC' }), 'Go{Enter}');
    await screen.findByText(/This sends something/);
    await user.click(screen.getByRole('button', { name: 'Stop current run' }));
    expect(await screen.findByText('You stopped it.')).toBeTruthy();
    release();
  });

  it('pairs a PC: shows the command, then notices the connection', async () => {
    pc.connected = false;
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Use my PC' }));
    await user.click(await screen.findByRole('button', { name: 'Connect a PC' }));
    expect(await screen.findByText(/pnpm pc --core .* --code ABCD-EF23/)).toBeTruthy();
    pc.connected = true;
    expect(await screen.findByText('This PC is connected', {}, { timeout: 5000 })).toBeTruthy();
  });
});
