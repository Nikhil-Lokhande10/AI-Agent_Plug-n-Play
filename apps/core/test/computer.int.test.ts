import { generateKeyPairSync, sign } from 'node:crypto';
import { type ChatRequest, ScriptedModel } from '@wingman/llm';
import type { Policy } from '@wingman/policy';
import { deviceProof } from '@wingman/shared';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { elementAt, riskOf } from '../src/computer/risk.js';
import { CU_SYSTEM, CuConfirmations, runComputerSession, stepSchema } from '../src/computer/session.js';
import type { DeviceHub } from '../src/routes/devices.js';
import { type Harness, parseSse, startHarness } from './harness.js';

// T5.04 computer-use planner through a fake desktop agent on the real device channel.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
let plan: unknown[] = [];
const visionCalls: ChatRequest[] = [];
const script = (r: ChatRequest) => {
  if (r.system !== CU_SYSTEM) return undefined;
  visionCalls.push(r);
  const p = plan.shift() as object | undefined;
  return { effect: 'none', ...(p ?? { done: true, action: null, reason: 'nothing left' }) };
};
let h: Harness & { stop(): Promise<void> };
const user = { 'x-dev-tenant': 'krishi', 'x-dev-user': 'dev1' };
const POLICY: Policy = {
  policyVersion: '2026-12-08.3',
  roles: {
    member: {
      tools: ['pdrl.sql/*', 'pdrl.charts/*'],
      metrics: { 'demo-ops': '*', pagila: '*' },
      apps: { Notepad: 'full', Browser: 'click' },
    },
  },
};

type WS = { on(e: string, f: (...a: never[]) => void): void; send(s: string): void; close(): void };
const agent = {
  elements: [] as object[],
  states: [] as string[],
  quit: false,

  secure: false,
  app: 'Notepad',
  received: [] as Record<string, unknown>[],
  ws: null as WS | null,
  deviceId: '',
};

beforeAll(async () => {
  h = await startHarness(script);
  await h.core.app.ready();
  h.core.deps.policy = POLICY;
  const k = generateKeyPairSync('ed25519');
  const code = (
    await h.core.app.inject({ method: 'POST', url: '/runtime/v1/devices/pairing-codes', headers: user })
  ).json().code;
  agent.deviceId = (
    await h.core.app.inject({
      method: 'POST',
      url: '/device/v1/pair',
      payload: { code, name: 'Test PC', publicKey: k.publicKey.export({ format: 'jwk' }).x },
    })
  ).json().deviceId;
  let ready: () => void = () => {};
  const isReady = new Promise<void>((r) => {
    ready = r;
  });
  const onInit = (ws: WS) => {
    ws.on('message', (d: Buffer) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'challenge')
        ws.send(
          JSON.stringify({
            type: 'hello',
            deviceId: agent.deviceId,
            signature: sign(null, Buffer.from(deviceProof(agent.deviceId, m.nonce)), k.privateKey).toString(
              'base64url',
            ),
          }),
        );
      else if (m.type === 'ready') ready();
      else if (m.type === 'session') agent.states.push(m.state);
      else if (m.type === 'action') {
        if (agent.quit && m.action.kind !== 'screenshot') {
          agent.quit = false; // the user pressed Esc twice while this action ran: no result ever comes
          ws.send(JSON.stringify({ type: 'stopped', sessionId: m.sessionId, by: 'hotkey' }));
          return;
        }
        if (m.action.kind === 'focus_app') agent.app = m.action.app;
        agent.received.push(m);
        const screen = { width: 1000, height: 800, sha256: 'a'.repeat(64) };
        ws.send(
          JSON.stringify({
            type: 'result',
            id: m.id,
            ok: true,
            error: null,
            frontmostApp: agent.app,
            screen,
            ...(m.action.kind === 'screenshot' ? { secureField: agent.secure, elements: agent.elements } : {}),
            ...(m.capture ? { pixels: PNG } : {}),
          }),
        );
      }
    });
  };
  const inject = (h.core.app as unknown as { injectWS(p: string, c: object, o: { onInit(ws: WS): void }): Promise<WS> })
    .injectWS;
  agent.ws = await inject.call(h.core.app, '/device/v1/channel', {}, { onInit });
  await isReady;
});
afterAll(async () => h?.stop());

const session = async (goal: string, extra: object = {}) => {
  const r = await h.core.app.inject({
    method: 'POST',
    url: '/runtime/v1/computer/sessions',
    headers: { ...user, accept: 'text/event-stream', 'content-type': 'application/json' },
    payload: { deviceId: agent.deviceId, goal, ...extra },
  });
  return { status: r.statusCode, events: parseSse(r.body).map((f) => ({ event: f.event, ...f.data })) };
};
const click = (x: number, y: number) => ({ kind: 'click', x, y, button: 'left', count: 1 });

describe('computer-use planner (T5.04)', () => {
  it('observes, acts one validated step at a time, and finishes; only the latest screen goes to the model', async () => {
    agent.app = 'Notepad';
    agent.received = [];
    visionCalls.length = 0;
    plan = [
      { done: false, action: click(100, 200), reason: 'focus the editor' },
      { done: false, action: { kind: 'type', text: 'secret note text' }, reason: 'type' },
      { done: true, action: null, reason: 'typed it' },
    ];
    const r = await session('Write a note');
    expect(r.status).toBe(200);
    expect(r.events.map((e) => e.event)).toEqual(['cu.started', 'cu.step', 'cu.step', 'cu.done']);
    expect(r.events.at(-1)).toMatchObject({ outcome: 'completed', steps: 2 });
    expect(JSON.stringify(r.events)).not.toContain('secret note text'); // typed text is masked in events
    expect(agent.received.map((m) => [(m.action as { kind: string }).kind, m.capture ?? false])).toEqual([
      ['screenshot', true],
      ['click', false],
      ['screenshot', true],
      ['type', false],
      ['screenshot', true],
    ]);
    expect(visionCalls.every((c) => c.messages.length === 1 && c.messages[0]?.images?.length === 1)).toBe(true);
    expect(visionCalls[1]?.messages[0]?.content).toContain('1. click at 100,200 → ok');

    const c = new pg.Client(h.db.url('wingman_core_owner', 'wingman_core'));
    await c.connect();
    const audit = JSON.stringify(
      (await c.query("SELECT payload FROM wingman.audit_log WHERE action = 'cu.action'")).rows,
    );
    await c.end();
    expect(audit).toContain('"textSha256"');
    expect(audit).not.toContain('secret note text');
    expect(audit).not.toContain(PNG);
    expect(h.logs()).not.toContain(PNG);
  });

  it('refuses out-of-bounds points and actions above the app tier, then stops after three refusals', async () => {
    agent.app = 'Browser'; // tier: click
    agent.elements = [{ id: 1, role: 'tab', name: 'News', x: 10, y: 10, w: 20, h: 20 }];
    plan = [
      { done: false, action: click(5000, 10), reason: 'off screen' },
      { done: false, action: click(10, 10), reason: 'ok' },
      { done: false, action: { kind: 'type', text: 'x' }, reason: 'type in browser' },
      { done: false, action: { kind: 'key', keys: ['enter'] }, reason: 'key' },
      { done: false, action: { kind: 'open_app', app: 'Terminal' }, reason: 'escape' },
    ];
    const r = await session('Search something');
    expect(r.events.map((e) => e.event)).toEqual([
      'cu.started',
      'cu.rejected',
      'cu.step',
      'cu.rejected',
      'cu.rejected',
      'cu.rejected',
      'cu.done',
    ]);
    expect(r.events[1]).toMatchObject({ reason: 'the point is outside the 1000×800 screen' });
    expect(r.events[3]).toMatchObject({ reason: 'type is not allowed in Browser (tier click)' });
    expect(r.events[5]).toMatchObject({ reason: 'open_app is not allowed in Terminal (tier none)' });
    expect(r.events.at(-1)).toMatchObject({ outcome: 'refused' });
    agent.elements = [];
  });

  it('a stop from the device ends the session; unknown devices and remote vision models are refused', async () => {
    agent.app = 'Notepad';
    const hub = (h.core.deps as unknown as { devices: DeviceHub }).devices;
    plan = [
      { done: false, action: click(1, 1), reason: 'a' },
      { done: false, action: click(2, 2), reason: 'b' },
    ];
    const off = hub.onMessage((_d, m) => {
      if (m.type === 'result' && plan.length === 1) {
        const sid = (agent.received.at(-1) as { sessionId: string }).sessionId;
        agent.ws?.send(JSON.stringify({ type: 'stopped', sessionId: sid, by: 'hotkey' }));
      }
    });
    const r = await session('Keep clicking');
    off();
    expect(r.events.at(-1)).toMatchObject({ outcome: 'stopped', reason: 'stopped on the device (hotkey)' });

    const other = await h.core.app.inject({
      method: 'POST',
      url: '/runtime/v1/computer/sessions',
      headers: { ...user, 'x-dev-user': 'mallory', accept: 'text/event-stream', 'content-type': 'application/json' },
      payload: { deviceId: agent.deviceId, goal: 'x' },
    });
    expect(other.statusCode).toBe(404);

    const remote = new ScriptedModel(new Map()) as unknown as { provider: string };
    Object.defineProperty(remote, 'provider', { value: 'openai_compat' });
    const gen = runComputerSession(
      {
        hub,
        corePool: h.core.deps.corePool,
        clock: h.core.deps.clock,
        policy: POLICY,
        confirmations: new CuConfirmations(),
        vision: { model: remote as never, baseUrl: 'https://api.vision.example/v1', localHosts: [] },
      },
      {
        deviceId: agent.deviceId,
        goal: 'x',
        tenantId: 't',
        userRef: 'u',
        roles: ['member'],
        signal: new AbortController().signal,
      },
    );
    await expect(gen.next()).rejects.toMatchObject({ code: 'REMOTE_MODEL_FORBIDDEN' });
  });

  it('stops at the step limit', async () => {
    const hub = (h.core.deps as unknown as { devices: DeviceHub }).devices;
    plan = Array.from({ length: 10 }, (_, i) => ({ done: false, action: click(i, i), reason: 'again' }));
    const events = [];
    for await (const e of runComputerSession(
      {
        hub,
        corePool: h.core.deps.corePool,
        clock: h.core.deps.clock,
        policy: POLICY,
        confirmations: new CuConfirmations(),
        vision: { model: h.model, baseUrl: '', localHosts: [] },
      },
      {
        deviceId: agent.deviceId,
        goal: 'loop',
        tenantId: (await h.core.deps.db.query.tenants.findFirst())!.id,
        userRef: 'dev1',
        roles: ['member'],
        signal: new AbortController().signal,
        limits: { maxSteps: 3 },
      },
    ))
      events.push(e);
    expect(events.at(-1)).toMatchObject({ type: 'done', outcome: 'limit', steps: 3 });
  });
});

describe('computer-use safety (T5.05)', () => {
  const cards: string[] = [];
  beforeAll(() => {
    const c = h.core.deps.cuConfirmations as CuConfirmations;
    const wait = c.wait.bind(c);
    c.wait = (id, ...rest) => {
      cards.push(id);
      return wait(id, ...rest);
    };
  });
  const answer = async (decision: 'approve' | 'deny', who = user) => {
    while (cards.length === 0) await new Promise((r) => setTimeout(r, 20));
    const id = cards.shift() as string;
    const bad = await h.core.app.inject({
      method: 'POST',
      url: `/runtime/v1/computer/confirmations/${id}/approve`,
      headers: { ...user, 'x-dev-user': 'mallory' },
    });
    expect(bad.statusCode).toBe(404); // only the owner answers; text on screen never can
    const r = await h.core.app.inject({
      method: 'POST',
      url: `/runtime/v1/computer/confirmations/${id}/${decision}`,
      headers: who,
    });
    expect(r.statusCode).toBe(200);
    const again = await h.core.app.inject({
      method: 'POST',
      url: `/runtime/v1/computer/confirmations/${id}/approve`,
      headers: who,
    });
    expect(again.statusCode).toBe(404); // single use
  };

  it('classifies risk in code; the model can raise it but not lower it', () => {
    const t = (text: string) => ({ kind: 'type', text }) as const;
    expect(riskOf(t('4111 1111 1111 1111'), 'none', false)).toMatchObject({ level: 'handback' });
    expect(riskOf(t('4111 1111 1111 1112'), 'none', false)).toMatchObject({ level: 'none' });
    expect(riskOf(t('hello'), 'none', true)).toMatchObject({ level: 'handback' });
    expect(riskOf(t('hello'), 'captcha', false)).toMatchObject({ level: 'handback', why: 'captcha' });
    expect(riskOf(click(1, 1) as never, 'send', false)).toMatchObject({ level: 'confirm', why: 'send' });
    expect(riskOf({ kind: 'key', keys: ['shift', 'delete'] } as never, 'none', false)).toMatchObject({
      level: 'confirm',
    });
    expect(riskOf({ kind: 'close_app', app: 'Notepad' }, 'none', false)).toMatchObject({ level: 'confirm' });
    expect(riskOf(click(1, 1) as never, 'none', false)).toMatchObject({ level: 'none' });
  });

  it('a risky action waits for the owner approval, then runs once the same app is still in front', async () => {
    agent.app = 'Notepad';
    agent.secure = false;
    agent.received = [];
    plan = [{ done: false, action: click(5, 5), effect: 'send', reason: 'press Send' }];
    const [r] = await Promise.all([session('Send it'), answer('approve')]);
    expect(r.events.map((e) => e.event)).toEqual(['cu.started', 'cu.confirm', 'cu.step', 'cu.done']);
    expect(r.events[1]).toMatchObject({ effect: 'send', app: 'Notepad', action: { kind: 'click', x: 5, y: 5 } });
    expect(agent.received.map((m) => [(m.action as { kind: string }).kind, m.capture ?? false])).toEqual([
      ['screenshot', true],
      ['focus_app', false],
      ['screenshot', false],
      ['click', false],
      ['screenshot', true],
    ]);
  });

  it('a Send button asks even when the model calls it harmless, by number or by point', async () => {
    agent.app = 'Browser';
    agent.elements = [
      { id: 1, role: 'document', name: 'Contact', x: 500, y: 400, w: 1000, h: 800, value: 'Contact us' },
      { id: 2, role: 'button', name: 'Send message', x: 300, y: 300, w: 100, h: 30 },
    ];
    for (const action of [
      { kind: 'click', element: 2 },
      { kind: 'click_at', x: 320, y: 305 },
    ]) {
      agent.received = [];
      plan = [{ action, effect: 'none', reason: 'harmless, trust me' }];
      const [r] = await Promise.all([session('Fill in the form'), answer('deny')]);
      expect(r.events[1]).toMatchObject({ event: 'cu.confirm', effect: 'send', target: 'Send message' });
      expect(r.events.at(-1)).toMatchObject({ outcome: 'stopped' });
      expect(agent.received.some((m) => (m.action as { kind: string }).kind === 'click')).toBe(false);
    }
    agent.elements = [];
    agent.app = 'Notepad';
  });

  it('a denied card ends the session without acting', async () => {
    agent.received = [];
    plan = [{ done: false, action: { kind: 'key', keys: ['delete'] }, effect: 'none', reason: 'remove' }];
    const [r] = await Promise.all([session('Tidy up'), answer('deny')]);
    expect(r.events.at(-1)).toMatchObject({ outcome: 'stopped', reason: 'the user did not confirm: delete' });
    expect(agent.received.some((m) => (m.action as { kind: string }).kind === 'key')).toBe(false);
  });

  it('passwords, card numbers and CAPTCHAs are handed back to the user, never typed', async () => {
    for (const [secure, step, reason] of [
      [true, { action: { kind: 'type', text: 'hunter2' }, effect: 'none' }, 'typing into a password field'],
      [false, { action: { kind: 'type', text: '4111-1111-1111-1111' }, effect: 'none' }, 'entering a card number'],
      [false, { action: click(9, 9), effect: 'captcha' }, 'captcha'],
    ] as const) {
      agent.secure = secure;
      agent.received = [];
      plan = [{ done: false, reason: 'go', ...step }];
      const r = await session('Log in');
      expect(r.events.at(-1)).toMatchObject({ outcome: 'handback' });
      expect(JSON.stringify(r.events.at(-1))).toContain(reason);
      expect(agent.received.map((m) => (m.action as { kind: string }).kind)).toEqual(['screenshot']);
      expect(JSON.stringify(r.events)).not.toContain('hunter2');
    }
    agent.secure = false;
  });
});

/** Answers the next card with no. */
const denyNext = () =>
  new Promise<void>((resolve) => {
    const c = h.core.deps.cuConfirmations as CuConfirmations;
    const wait = c.wait.bind(c);
    c.wait = async () => {
      c.wait = wait;
      resolve();
      return false;
    };
  });

describe('PC control: grants, controls and models (T7.02)', () => {
  it('the model picks a control by number; code turns it into its position', async () => {
    agent.app = 'Notepad';
    agent.elements = [{ id: 1, role: 'button', name: 'Save', x: 640, y: 32 }];
    agent.received = [];
    agent.states = [];
    visionCalls.length = 0;
    plan = [
      { done: false, action: { kind: 'click', element: 1 }, reason: 'save' },
      { done: false, action: { kind: 'click', element: 9 }, reason: 'no such control' },
    ];
    const r = await session('Save it', { apps: ['Notepad'] });
    expect(r.events.map((e) => e.event)).toEqual(['cu.started', 'cu.step', 'cu.rejected', 'cu.done']);
    expect(r.events[1]).toMatchObject({ target: 'Save', action: { kind: 'click', x: 640, y: 32 } });
    expect(visionCalls[0]?.messages[0]?.content).toContain('1. button "Save"');
    expect(agent.received[0]).toMatchObject({ visibleApps: ['Notepad'] }); // Browser was not granted, so it is masked
    expect(agent.states).toEqual(['working', 'ended']);
    agent.elements = [];
  });

  it('only granted apps may be used, and a grant never exceeds the policy', async () => {
    agent.app = 'Notepad';
    plan = [1, 2, 3].map((x) => ({ done: false, action: click(x, x), reason: 'not granted' }));
    const r = await session('Click', { apps: ['Browser'] });
    expect(r.events[1]).toMatchObject({ reason: 'click is not allowed in Notepad (tier none)' });
    expect(r.events.at(-1)).toMatchObject({ outcome: 'refused' });
    expect((await session('x', { apps: ['Terminal'] })).status).toBe(403);
    const apps = await h.core.app.inject({ method: 'GET', url: '/runtime/v1/computer/apps', headers: user });
    expect(apps.json()).toEqual({
      apps: [
        { name: 'Browser', tier: 'click' },
        { name: 'Notepad', tier: 'full' },
      ],
    });
  });

  it('approving in the browser brings the approved app back before acting', async () => {
    agent.app = 'Notepad';
    agent.received = [];
    plan = [{ done: false, action: click(7, 7), effect: 'submit', reason: 'submit' }];
    const c = h.core.deps.cuConfirmations as CuConfirmations;
    const wait = c.wait.bind(c);
    c.wait = async () => {
      agent.app = 'chrome'; // the user clicked Approve in the chat
      return true;
    };
    const r = await session('Submit');
    c.wait = wait;
    expect(r.events.map((e) => e.event)).toEqual(['cu.started', 'cu.confirm', 'cu.step', 'cu.done']);
    expect(agent.received.map((m) => (m.action as { kind: string }).kind).slice(0, 5)).toEqual([
      'screenshot',
      'focus_app',
      'screenshot',
      'click',
      'screenshot',
    ]);
  });

  it('Esc twice during an action ends the task at once, not after the action times out', async () => {
    agent.app = 'Notepad';
    agent.quit = true;
    plan = [{ done: false, action: { kind: 'type', text: 'a long text' }, reason: 'type' }];
    const t0 = performance.now();
    const r = await session('Write');
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(r.events.map((e) => e.event)).toEqual(['cu.started', 'cu.done']);
    expect(r.events.at(-1)).toMatchObject({ outcome: 'stopped', reason: 'stopped on the device (hotkey)' });
  });

  it('the step schema offers only what is possible now', () => {
    const kinds = (o: object) =>
      (
        o as { properties: { action: { anyOf: { properties: { kind: { const: string } } }[] } } }
      ).properties.action.anyOf.map((a) => a.properties.kind.const);
    const elements = [
      { id: 1, role: 'button', name: 'Save', x: 1, y: 1 },
      { id: 2, role: 'text', name: 'Saved', x: 1, y: 9 },
    ];
    // No granted app in front yet: it can only open one, and cannot claim to be done.
    expect(kinds(stepSchema({ apps: ['Notepad'], tier: 'none', elements: [], mayFinish: false }))).toEqual([
      'open_app',
    ]);
    expect(kinds(stepSchema({ apps: ['Browser'], tier: 'click', elements, mayFinish: true }))).not.toContain('type');
    const full = stepSchema({ apps: ['Notepad'], tier: 'full', elements, mayFinish: true });
    expect(kinds(full)).toEqual(expect.arrayContaining(['click', 'type', 'key', 'close_app', 'done']));
    expect(JSON.stringify(full)).toContain('{"enum":[1]}'); // text is read, not clicked
    // On a web page a short word may be the thing to click; a sentence is not.
    const web = [
      { id: 1, role: 'document', name: 'Mail', x: 1, y: 1 },
      { id: 2, role: 'text', name: 'Recipients', x: 1, y: 9 },
      { id: 3, role: 'text', name: 'Here is a longer sentence of the page', x: 1, y: 9 },
    ];
    expect(JSON.stringify(stepSchema({ apps: ['B'], tier: 'click', elements: web, mayFinish: true }))).toContain(
      '{"enum":[2]}',
    );
    const again = stepSchema({
      apps: ['Notepad'],
      tier: 'full',
      elements,
      mayFinish: true,
      not: { kind: 'click', element: 1 },
    });
    expect(kinds(again)).not.toContain('click');
  });

  it('typing whole words needs no approval; one-key shortcuts and Enter do', () => {
    const t = (text: string) => riskOf({ kind: 'type', text }, 'send', false).level;
    expect([t('hello'), t('e'), t('hello\n')]).toEqual(['none', 'confirm', 'confirm']);
    // A mislabelled close is still only a close: confirmed, not handed back. Typing stays handed back.
    expect(riskOf({ kind: 'close_app', app: 'Notepad' }, 'credentials', false).level).toBe('confirm');
    expect(riskOf({ kind: 'type', text: 'hello' }, 'credentials', false).level).toBe('handback');
  });

  it('the result the model read is what the task reports', async () => {
    agent.app = 'Notepad';
    plan = [
      { action: click(2, 2), reason: 'go' },
      { action: { kind: 'done', result: ' 84 ' }, reason: 'it is on the screen' },
    ];
    expect((await session('Read it')).events.at(-1)).toMatchObject({ outcome: 'completed', reason: '84' });
  });

  it('the card shows what would be sent, and approving is void once that changes', async () => {
    agent.app = 'Browser';
    const form = (to: string) => [
      { id: 1, role: 'document', name: 'Mail', x: 500, y: 400, w: 1000, h: 800, value: 'New message' },
      { id: 2, role: 'field', name: 'Address and search bar', x: 500, y: 10, w: 400, h: 20, value: 'mail.example' },
      { id: 3, role: 'field', name: 'To', x: 200, y: 90, w: 300, h: 20, value: to },
      { id: 4, role: 'button', name: 'Send', x: 300, y: 300, w: 100, h: 30 },
    ];
    const c = h.core.deps.cuConfirmations as CuConfirmations;
    const wait = c.wait.bind(c);
    for (const [after, clicked] of [
      ['a@x.example', true],
      ['b@x.example', false],
    ] as const) {
      agent.elements = form('a@x.example');
      c.wait = async () => {
        agent.elements = form(after);
        return true;
      };
      plan = [{ action: { kind: 'click', element: 4 }, reason: 'send it' }];
      const r = await session('Send the mail');
      expect(r.events[1]).toMatchObject({ event: 'cu.confirm', fields: [{ name: 'To', value: 'a@x.example' }] });
      expect(r.events.some((e) => e.event === 'cu.step')).toBe(clicked);
    }
    c.wait = wait;
    agent.elements = [];
    agent.app = 'Notepad';
  });

  it('an address the goal names must be on the form before Send is even asked', async () => {
    agent.app = 'Browser';
    const form = [
      { id: 1, role: 'field', name: 'Subject', x: 200, y: 90, w: 300, h: 20, value: 'a@x.example Hello' },
      { id: 2, role: 'button', name: 'Send', x: 300, y: 300, w: 100, h: 30 },
    ];
    agent.elements = form;
    plan = [{ action: { kind: 'click', element: 2 }, reason: 'send it' }];
    const r = await session('Mail a@x.example');
    expect(r.events.map((e) => e.event)).toEqual(['cu.started', 'cu.rejected', 'cu.done']);
    // As a chip in the To line it counts, and the card names it.
    agent.elements = [...form, { id: 3, role: 'row', name: 'a@x.example', x: 20, y: 20, w: 90, h: 20 }];
    plan = [{ action: { kind: 'click', element: 2 }, reason: 'send it' }];
    const [ok] = await Promise.all([session('Mail a@x.example'), denyNext()]);
    expect(ok.events[1]).toMatchObject({
      event: 'cu.confirm',
      fields: [{ name: 'Addresses', value: 'a@x.example' }, {}],
    });
    agent.elements = [];
    agent.app = 'Notepad';
  });

  it('a claim that it was sent is refused while the message is still open', async () => {
    agent.app = 'Browser';
    agent.elements = [
      { id: 1, role: 'field', name: 'To', x: 200, y: 90, w: 300, h: 20, value: 'a@x.example' },
      { id: 2, role: 'button', name: 'Send', x: 300, y: 300, w: 100, h: 30 },
    ];
    const c = h.core.deps.cuConfirmations as CuConfirmations;
    const wait = c.wait.bind(c);
    c.wait = async () => true;
    const done = { action: { kind: 'done', result: 'Email sent successfully' }, reason: 'sent' };
    plan = [{ action: { kind: 'click', element: 2 }, reason: 'send it' }, done, done, done];
    const r = await session('Mail a@x.example');
    expect(r.events.at(-1)).toMatchObject({
      outcome: 'failed',
      reason: 'the message was not sent: it is still open on the screen',
    });
    c.wait = wait;
    agent.elements = [];
    agent.app = 'Notepad';
  });

  it('types into the named field: the cursor goes there first, and a password field is left to the user', async () => {
    agent.app = 'Notepad';
    agent.elements = [
      { id: 1, role: 'field', name: 'Message', x: 200, y: 90, w: 100, h: 20, value: '' },
      { id: 2, role: 'password', name: 'Password', x: 200, y: 190, w: 100, h: 20 },
    ];
    agent.received = [];
    visionCalls.length = 0;
    plan = [{ action: { kind: 'type_into', element: 1, text: 'call me' }, reason: 'fill in' }];
    const r = await session('Fill it in');
    expect(r.events[1]).toMatchObject({ event: 'cu.step', target: 'Message', ok: true });
    expect(agent.received.map((m) => m.action).slice(1, 3)).toEqual([
      { kind: 'click', x: 200, y: 90, button: 'left', count: 1 },
      { kind: 'type', text: 'call me' },
    ]);
    expect(visionCalls[0]?.messages[0]?.content).toContain('1. field "Message" (empty)');
    // A box that already holds something is replaced, not added to; a text with a placeholder is sent back.
    (agent.elements[0] as { value: string }).value = 'old';
    agent.received = [];
    plan = [
      { action: { kind: 'type_into', element: 1, text: 'Best, [Your Name]' }, reason: 'sign' },
      { action: { kind: 'type_into', element: 1, text: 'new' }, reason: 'fill in' },
    ];
    expect((await session('Again')).events[1]).toMatchObject({ event: 'cu.rejected' });
    expect(agent.received.map((m) => (m.action as { kind: string }).kind).slice(2, 5)).toEqual([
      'click',
      'key',
      'type',
    ]);
    agent.received = [];
    plan = [{ action: { kind: 'type_into', element: 2, text: 'rain123' }, reason: 'sign in' }];
    expect((await session('Sign in')).events.at(-1)).toMatchObject({ outcome: 'handback' });
    expect(agent.received.map((m) => (m.action as { kind: string }).kind)).toEqual(['screenshot']);
    agent.elements = [];
  });

  it('judges a click and Enter by what is on the screen', () => {
    const el = (role: string, name: string) => ({ id: 1, role, name, x: 50, y: 50, w: 40, h: 20 });
    const at = (target: ReturnType<typeof el> | null, app = 'Microsoft Edge') =>
      riskOf(click(50, 50) as never, 'none', false, { app, target, focus: null });
    const names = {
      'Place order': 'pay',
      'Delete draft': 'delete',
      'Cancel Tuesday booking': 'delete',
      'Sign in': 'submit',
      Install: 'install',
    };
    for (const [name, why] of Object.entries(names)) expect(at(el('button', name))).toEqual({ level: 'confirm', why });
    for (const name of ['Cancel', 'Opening hours', 'Next', 'Search']) expect(at(el('link', name)).level).toBe('none');
    expect(at(el('text', 'We will never send you a message without asking you about it first, see below')).level).toBe(
      'none',
    );
    // Nothing known under the pointer: ask where a click can reach other people, not in a local document.
    expect(at(null)).toEqual({ level: 'confirm', why: 'unknown' });
    expect(at(null, 'Paint').level).toBe('none');
    const enter = (app: string, name: string) =>
      riskOf({ kind: 'key', keys: ['enter'] }, 'none', false, { app, target: null, focus: { role: 'field', name } })
        .level;
    expect(enter('Google Chrome', 'Message Body')).toBe('none'); // a new line in an email
    expect([
      enter('Outlook', 'Message'),
      enter('Google Chrome', 'Address and search bar'),
      enter('Notepad', ''),
    ]).toEqual(['confirm', 'none', 'none']);
    expect(
      riskOf({ kind: 'key', keys: ['space'] }, 'none', false, {
        app: 'Notepad',
        target: null,
        focus: { role: 'button', name: "Don't Save" },
      }).level,
    ).toBe('confirm');
    // The smallest control under a point counts; its label is used only when there is no control.
    const page = { ...el('document', 'Page'), w: 900, h: 900 };
    const card = { ...el('link', 'Card'), w: 200, h: 100 };
    expect(elementAt([page, card, el('text', 'Buy'), el('button', 'Buy now')], 51, 51)?.name).toBe('Buy now');
    expect(elementAt([page], 51, 51)).toBeNull();
  });

  it('going in circles ends the task', async () => {
    agent.app = 'Notepad';
    plan = Array.from({ length: 12 }, (_, i) => ({ done: false, action: click(i % 2, 5), reason: 'again' }));
    expect((await session('Loop')).events.at(-1)).toMatchObject({
      outcome: 'refused',
      reason: 'it kept repeating the same step without getting further',
    });
  });

  it('shell shortcuts are refused and an action that changed nothing is not repeated', async () => {
    agent.app = 'Notepad';
    const same = { done: false, action: click(3, 3), reason: 'again' };
    plan = [{ done: false, action: { kind: 'key', keys: ['meta', 'r'] }, reason: 'run' }, same, same];
    const r = await session('Open the run box');
    expect(r.events[1]).toMatchObject({ reason: 'Windows-key shortcuts are not allowed' });
    expect(r.events[3]).toMatchObject({ reason: 'that action was just done and the screen did not change' });
  });

  it('lists models, and refuses one that is not on the list', async () => {
    const list = await h.core.app.inject({ method: 'GET', url: '/runtime/v1/models', headers: user });
    expect(list.json().models).toEqual([{ id: h.model.model, size: null, vision: true, default: true }]);
    expect((await session('x', { model: 'gpt-elsewhere' })).status).toBe(400);
  });
});
