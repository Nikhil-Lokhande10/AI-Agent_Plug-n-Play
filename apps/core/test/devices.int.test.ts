import { generateKeyPairSync, sign } from 'node:crypto';
import {
  ActionSchema,
  type AgentMessage,
  createAjv,
  deviceProof,
  inBounds,
  Temporal,
  tierAllows,
} from '@wingman/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeviceHub } from '../src/routes/devices.js';
import { type Harness, startHarness } from './harness.js';

// Wave 3 contract + T5.02: pairing codes, device keys, the authenticated channel, revoke.
let now = Temporal.Instant.from('2026-11-15T04:30:00Z');
let h: Harness & { stop(): Promise<void> };
beforeAll(async () => {
  h = await startHarness(new Map(), { clock: { now: () => now } });
  await h.core.app.ready();
});
afterAll(async () => h?.stop());

const user = { 'x-dev-tenant': 'krishi', 'x-dev-user': 'dev1' };
const keyPair = () => {
  const k = generateKeyPairSync('ed25519');
  return { priv: k.privateKey, x: k.publicKey.export({ format: 'jwk' }).x as string };
};
const code = async () =>
  (await h.core.app.inject({ method: 'POST', url: '/runtime/v1/devices/pairing-codes', headers: user })).json();
const pair = (c: string, x: string) =>
  h.core.app.inject({ method: 'POST', url: '/device/v1/pair', payload: { code: c, name: 'Laptop', publicKey: x } });
const hub = () => (h.core.deps as unknown as { devices: DeviceHub }).devices;

type WS = { on(e: string, f: (...a: never[]) => void): void; send(s: string): void; close(): void };
async function open(): Promise<{ ws: WS; next: () => Promise<unknown>; closed: Promise<number> }> {
  const queue: unknown[] = [];
  const waiters: ((v: unknown) => void)[] = [];
  let resolveClosed: (c: number) => void = () => {};
  const closed = new Promise<number>((r) => {
    resolveClosed = r;
  });
  // Listeners go on before the upgrade completes: the challenge is the first frame.
  const onInit = (ws: WS) => {
    ws.on('message', (d: Buffer) => {
      const m = JSON.parse(d.toString());
      const w = waiters.shift();
      if (w) w(m);
      else queue.push(m);
    });
    ws.on('close', (c: number) => resolveClosed(c));
  };
  const inject = (h.core.app as unknown as { injectWS(p: string, c: object, o: { onInit(ws: WS): void }): Promise<WS> })
    .injectWS;
  const ws = await inject.call(h.core.app, '/device/v1/channel', {}, { onInit });
  return {
    ws,
    closed,
    next: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r))),
  };
}
const hello = (deviceId: string, nonce: string, priv: ReturnType<typeof keyPair>['priv']) =>
  JSON.stringify({
    type: 'hello',
    deviceId,
    signature: sign(null, Buffer.from(deviceProof(deviceId, nonce)), priv).toString('base64url'),
  });

describe('device pairing and channel (T5.02)', () => {
  it('a single-use, 10-minute code pairs one device with its own public key', async () => {
    const k = keyPair();
    const c = await code();
    expect(c.code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    const r = await pair(c.code.toLowerCase(), k.x);
    expect(r.statusCode).toBe(201);
    expect((await pair(c.code, k.x)).statusCode).toBe(401); // used
    const late = await code();
    now = now.add({ minutes: 11 });
    expect((await pair(late.code, k.x)).statusCode).toBe(401);
    expect((await pair((await code()).code, 'not-a-key')).statusCode).toBe(400);
    const list = (await h.core.app.inject({ method: 'GET', url: '/runtime/v1/devices', headers: user })).json().devices;
    expect(list.map((d: { id: string }) => d.id)).toContain(r.json().deviceId);
  });

  it('the channel opens only with a signature over a fresh challenge; then actions and results flow', async () => {
    const k = keyPair();
    const deviceId = (await pair((await code()).code, k.x)).json().deviceId;
    const a = await open();
    const ch = (await a.next()) as { type: string; nonce: string };
    expect(ch.type).toBe('challenge');
    a.ws.send(hello(deviceId, ch.nonce, k.priv));
    expect(await a.next()).toEqual({ type: 'ready' });
    expect(hub().connected(deviceId)).toBe(true);

    const got: AgentMessage[] = [];
    hub().onMessage((_id, m) => got.push(m));
    expect(hub().send(deviceId, { type: 'action', id: 'a1', sessionId: 's1', action: { kind: 'screenshot' } })).toBe(
      true,
    );
    expect(await a.next()).toMatchObject({ type: 'action', id: 'a1' });
    a.ws.send(
      JSON.stringify({
        type: 'result',
        id: 'a1',
        ok: true,
        error: null,
        frontmostApp: 'Notepad',
        screen: { width: 1920, height: 1080, sha256: 'a'.repeat(64) },
      }),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(got).toEqual([expect.objectContaining({ type: 'result', id: 'a1' })]);

    // A signature for one challenge is useless on the next connection.
    const b = await open();
    await b.next();
    b.ws.send(hello(deviceId, ch.nonce, k.priv));
    expect(await b.closed).toBe(4001);
  });

  it('wrong keys, invalid messages and revoked devices are refused', async () => {
    const k = keyPair();
    const deviceId = (await pair((await code()).code, k.x)).json().deviceId;
    const wrong = await open();
    const n1 = (await wrong.next()) as { nonce: string };
    wrong.ws.send(hello(deviceId, n1.nonce, keyPair().priv));
    expect(await wrong.closed).toBe(4001);

    const junk = await open();
    await junk.next();
    junk.ws.send(JSON.stringify({ type: 'result', id: 'x', ok: true, error: null, frontmostApp: null, screen: null }));
    expect(await junk.closed).toBe(4001); // hello first
    const bad = await open();
    await bad.next();
    bad.ws.send('{"type":"hello","deviceId":"x"}');
    expect(await bad.closed).toBe(1008);

    const live = await open();
    const n2 = (await live.next()) as { nonce: string };
    live.ws.send(hello(deviceId, n2.nonce, k.priv));
    await live.next();
    const del = await h.core.app.inject({ method: 'DELETE', url: `/runtime/v1/devices/${deviceId}`, headers: user });
    expect(del.statusCode).toBe(204);
    expect(await live.closed).toBe(4001);
    expect(hub().connected(deviceId)).toBe(false);
    const again = await open();
    const n3 = (await again.next()) as { nonce: string };
    again.ws.send(hello(deviceId, n3.nonce, k.priv));
    expect(await again.closed).toBe(4001);
    expect(
      (
        await h.core.app.inject({
          method: 'DELETE',
          url: `/runtime/v1/devices/${deviceId}`,
          headers: { ...user, 'x-dev-user': 'other' },
        })
      ).statusCode,
    ).toBe(404);
  });
});

describe('computer-use action contract (Wave 3 C)', () => {
  const valid = createAjv().compile(ActionSchema);
  it('accepts only typed actions within limits', () => {
    expect(valid({ kind: 'click', x: 10, y: 20, button: 'left', count: 1 })).toBe(true);
    expect(valid({ kind: 'key', keys: ['ctrl', 's'] })).toBe(true);
    for (const bad of [
      { kind: 'run_shell', cmd: 'rm -rf /' },
      { kind: 'click', x: -1, y: 0, button: 'left', count: 1 },
      { kind: 'type', text: 'x'.repeat(501) },
      { kind: 'key', keys: ['ctrl', 'alt', 'delete', 'f4', 'x'] },
      { kind: 'key', keys: ['printscreen'] },
      { kind: 'wait', ms: 60_000 },
      { kind: 'open_app', app: '../../bin/sh;' },
      { kind: 'screenshot', extra: 1 },
    ])
      expect(valid(bad), JSON.stringify(bad)).toBe(false);
  });

  it('tiers and screen bounds', () => {
    const click = { kind: 'click', x: 5, y: 5, button: 'left', count: 1 } as const;
    expect(tierAllows('view', { kind: 'screenshot' })).toBe(true);
    expect(tierAllows('view', click)).toBe(false);
    expect(tierAllows('click', click)).toBe(true);
    expect(tierAllows('click', { kind: 'type', text: 'hi' })).toBe(false);
    expect(tierAllows('none', { kind: 'screenshot' })).toBe(false);
    expect(tierAllows('full', { kind: 'close_app', app: 'Notepad' })).toBe(true);
    expect(inBounds(click, { width: 10, height: 10 })).toBe(true);
    expect(inBounds({ ...click, x: 10 }, { width: 10, height: 10 })).toBe(false);
    expect(inBounds({ kind: 'drag', x: 1, y: 1, toX: 50, toY: 1 }, { width: 10, height: 10 })).toBe(false);
    expect(inBounds({ kind: 'type', text: 'x' }, { width: 10, height: 10 })).toBe(true);
  });
});
