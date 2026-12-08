import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  type ChannelSocket,
  checkAgentActionSafety,
  DesktopAgent,
  type DesktopDriver,
  generateDeviceKeys,
  pairDesktopDevice,
  signDeviceChallenge,
} from '../src/index.js';

function createMockSocket() {
  const sent: string[] = [];
  const listeners = new Map<string, Array<(ev: { data: unknown }) => void>>();
  const sock: ChannelSocket & { emit(type: string, data?: unknown): void; sent: string[] } = {
    sent,
    send(d) {
      sent.push(d);
    },
    close() {
      sock.emit('close');
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn as (ev: { data: unknown }) => void);
      listeners.set(type, list);
    },
    emit(type, data) {
      for (const fn of listeners.get(type) ?? []) fn({ data });
    },
  };
  return sock;
}

describe('T5.03 Desktop Agent & Safety (computer-use-v1)', () => {
  it('generates Ed25519 keys, pairs, and authenticates challenge with verifiable signature', async () => {
    const keys = generateDeviceKeys();
    expect(keys.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ deviceId: 'dev-1' }), { status: 201 }));
    const paired = await pairDesktopDevice({
      baseUrl: 'http://127.0.0.1:8443',
      code: 'ABCD-EF23',
      name: 'Ops Laptop',
      publicKey: keys.publicKey,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(paired.deviceId).toBe('dev-1');

    const sig = signDeviceChallenge(keys.privateKeyPem, 'dev-1', 'nonce-123');
    const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: keys.publicKey }, format: 'jwk' });
    expect(verify(null, Buffer.from('wingman-device-v1|dev-1|nonce-123'), pub, Buffer.from(sig, 'base64url'))).toBe(
      true,
    );
  });

  it('enforces per-app tiers and last-screenshot bounds, digests screenshots locally, and stops immediately on hotkey', async () => {
    const keys = generateDeviceKeys();
    const executed: string[] = [];
    const driver: DesktopDriver = {
      async getFrontmostApp() {
        return 'Calculator';
      },
      async captureScreen() {
        return { width: 1280, height: 720, pixels: Buffer.from('fake-pixels') };
      },
      async executeAction(action, signal) {
        executed.push(action.kind);
        if (action.kind === 'wait') {
          await new Promise((resolve) => {
            signal.addEventListener('abort', resolve, { once: true });
          });
        }
      },
    };

    const tiers = new Map([['Calculator', 'click' as const]]);
    const agent = new DesktopAgent({
      deviceId: 'dev-1',
      privateKeyPem: keys.privateKeyPem,
      driver,
      appTiers: tiers,
      defaultTier: 'none',
    });

    const sock = createMockSocket();
    agent.connect('ws://127.0.0.1:8443/device/v1/channel', () => sock);

    // Challenge -> hello -> ready
    sock.emit('message', JSON.stringify({ type: 'challenge', nonce: 'n'.repeat(43) }));
    expect(JSON.parse(sock.sent[0] ?? '{}')).toMatchObject({ type: 'hello', deviceId: 'dev-1' });
    sock.emit('message', JSON.stringify({ type: 'ready' }));
    expect(agent.getStatus()).toBe('ready');

    // 1. Screenshot succeeds and returns sha256 digest (not pixels)
    sock.emit('message', JSON.stringify({ type: 'action', id: 'a1', sessionId: 's1', action: { kind: 'screenshot' } }));
    await vi.waitFor(() => expect(sock.sent.length).toBeGreaterThanOrEqual(2));
    const res1 = JSON.parse(sock.sent[1] ?? '{}');
    expect(res1).toMatchObject({
      type: 'result',
      id: 'a1',
      ok: true,
      frontmostApp: 'Calculator',
      screen: { width: 1280, height: 720, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
    });

    // 2. Out-of-bounds click is blocked before reaching driver
    sock.emit(
      'message',
      JSON.stringify({
        type: 'action',
        id: 'a2',
        sessionId: 's1',
        action: { kind: 'click', x: 1500, y: 200, button: 'left', count: 1 },
      }),
    );
    await vi.waitFor(() => expect(sock.sent.length).toBeGreaterThanOrEqual(3));
    expect(JSON.parse(sock.sent[2] ?? '{}')).toMatchObject({ type: 'result', id: 'a2', ok: false });

    // 3. `type` on a `click`-tier app is denied by tier guard
    const denied = checkAgentActionSafety({
      action: { kind: 'type', text: 'hello' },
      frontmostApp: 'Calculator',
      appTiers: tiers,
      lastScreen: { width: 1280, height: 720 },
    });
    expect(denied.ok).toBe(false);

    // 4. Global stop hotkey halts active session immediately
    sock.emit(
      'message',
      JSON.stringify({ type: 'action', id: 'a3', sessionId: 's1', action: { kind: 'wait', ms: 4000 } }),
    );
    await vi.waitFor(() => expect(executed).toContain('wait'));
    const t0 = performance.now();
    agent.triggerStop('hotkey');
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(JSON.parse(sock.sent.at(-1) ?? '{}')).toEqual({ type: 'stopped', sessionId: 's1', by: 'hotkey' });
  });
});
