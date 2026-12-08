import { createPublicKey, randomBytes, randomInt, verify } from 'node:crypto';
import { appendAudit } from '@wingman/audit';
import {
  type AgentMessage,
  AgentMessageSchema,
  type CoreMessage,
  createAjv,
  deviceProof,
  MAX_FRAME_BYTES,
  newId,
  sha256,
  WingmanError,
} from '@wingman/shared';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { schema } from '../db/index.js';
import type { IdentityResolver } from '../identity/index.js';
import type { LoopDeps } from '../loop/loop.js';

// T5.02 pairing and the device channel (docs/contracts/computer-use-v1.md §3). A signed-in user gets a
// single-use code; the desktop agent pairs with it and registers its own Ed25519 public key; every channel
// opens with a fresh challenge the device signs. Revoking a device closes its channel at once.
const CODE_TTL_S = 600;
const HELLO_TIMEOUT_MS = 10_000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ED25519_X = /^[A-Za-z0-9_-]{43}$/;
const D = schema.devices;
const P = schema.pairingCodes;
const checkAgent = createAjv().compile(AgentMessageSchema);
const normalise = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** The live device channels: the computer-use planner (T5.04) sends actions and receives results here. */
export class DeviceHub {
  readonly sockets = new Map<string, { send(s: string): void; close(code?: number, reason?: string): void }>();
  readonly listeners: ((deviceId: string, m: AgentMessage) => void)[] = [];
  send(deviceId: string, m: CoreMessage): boolean {
    const s = this.sockets.get(deviceId);
    if (!s) return false;
    s.send(JSON.stringify(m));
    return true;
  }
  onMessage(listener: (deviceId: string, m: AgentMessage) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }
  connected(deviceId: string) {
    return this.sockets.has(deviceId);
  }
}

export async function deviceRoutes(
  app: FastifyInstance,
  deps: LoopDeps & { identity: IdentityResolver },
  hub: DeviceHub,
) {
  const { sockets, listeners } = hub;
  const audit = (tenantId: string, actor: string, action: string, payload: Record<string, unknown>) =>
    appendAudit(deps.corePool, { tenantId, actor, action, runId: null, payload }, deps.clock);

  app.post('/runtime/v1/devices/pairing-codes', async (req, reply) => {
    const id = await deps.identity.resolve(req.headers);
    const raw = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    const now = deps.clock.now();
    await deps.db.delete(P).where(lt(P.expiresAt, now.toString()));
    const expiresAt = now.add({ seconds: CODE_TTL_S }).toString();
    await deps.db.insert(P).values({ codeHash: sha256(raw), tenantId: id.tenant.id, userRef: id.user.ref, expiresAt });
    return reply.code(201).send({ code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt });
  });

  app.post<{ Body: { code?: unknown; name?: unknown; publicKey?: unknown } }>('/device/v1/pair', async (req, reply) => {
    const { code, name, publicKey } = req.body ?? {};
    if (typeof code !== 'string' || typeof name !== 'string' || name.length < 1 || name.length > 80)
      throw new WingmanError('INPUT_INVALID', 'code and name are required');
    if (typeof publicKey !== 'string' || !ED25519_X.test(publicKey))
      throw new WingmanError('INPUT_INVALID', 'publicKey must be a raw Ed25519 public key, base64url');
    const now = deps.clock.now().toString();
    const [pc] = await deps.db
      .delete(P)
      .where(and(eq(P.codeHash, sha256(normalise(code))), gt(P.expiresAt, now)))
      .returning();
    if (!pc) throw new WingmanError('UNAUTHENTICATED', 'the pairing code is wrong, expired or used');
    const deviceId = newId();
    await deps.db
      .insert(D)
      .values({ id: deviceId, tenantId: pc.tenantId, userRef: pc.userRef, name, publicKey, createdAt: now });
    await audit(pc.tenantId, `user:${pc.userRef}`, 'device.paired', { deviceId, name });
    return reply.code(201).send({ deviceId });
  });

  app.get('/runtime/v1/devices', async (req) => {
    const id = await deps.identity.resolve(req.headers);
    const rows = await deps.db
      .select()
      .from(D)
      .where(and(eq(D.tenantId, id.tenant.id), eq(D.userRef, id.user.ref), isNull(D.revokedAt)));
    return {
      devices: rows.map((d) => ({ id: d.id, name: d.name, createdAt: d.createdAt, connected: sockets.has(d.id) })),
    };
  });

  app.delete<{ Params: { id: string } }>('/runtime/v1/devices/:id', async (req, reply) => {
    const id = await deps.identity.resolve(req.headers);
    if (!UUID.test(req.params.id)) throw new WingmanError('NOT_FOUND', 'unknown device');
    const [d] = await deps.db
      .update(D)
      .set({ revokedAt: deps.clock.now().toString() })
      .where(
        and(eq(D.id, req.params.id), eq(D.tenantId, id.tenant.id), eq(D.userRef, id.user.ref), isNull(D.revokedAt)),
      )
      .returning({ id: D.id });
    if (!d) throw new WingmanError('NOT_FOUND', 'unknown device');
    sockets.get(d.id)?.close(4001, 'revoked');
    sockets.delete(d.id);
    await audit(id.tenant.id, `user:${id.user.ref}`, 'device.revoked', { deviceId: d.id });
    return reply.code(204).send();
  });

  app.get('/device/v1/channel', { websocket: true }, (socket) => {
    const nonce = randomBytes(32).toString('base64url');
    let deviceId: string | null = null;
    const close = (code: number, reason: string) => socket.close(code, reason);
    const timer = setTimeout(() => close(4000, 'no hello'), HELLO_TIMEOUT_MS);
    socket.send(JSON.stringify({ type: 'challenge', nonce } satisfies CoreMessage));
    socket.on('message', async (data: Buffer) => {
      let m: unknown;
      try {
        m = JSON.parse(data.toString('utf8'));
      } catch {
        return close(1008, 'not json');
      }
      if (data.length > MAX_FRAME_BYTES || !checkAgent(m)) return close(1008, 'invalid message');
      const msg = m as AgentMessage;
      if (deviceId === null) {
        if (msg.type !== 'hello' || !UUID.test(msg.deviceId)) return close(4001, 'hello first');
        const [d] = await deps.db
          .select()
          .from(D)
          .where(and(eq(D.id, msg.deviceId), isNull(D.revokedAt)))
          .limit(1);
        let ok = false;
        try {
          const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: d?.publicKey ?? '' }, format: 'jwk' });
          ok =
            !!d &&
            verify(null, Buffer.from(deviceProof(msg.deviceId, nonce)), key, Buffer.from(msg.signature, 'base64url'));
        } catch {
          ok = false;
        }
        if (!ok || !d) return close(4001, 'not authenticated');
        clearTimeout(timer);
        deviceId = d.id;
        sockets.get(d.id)?.close(4002, 'replaced');
        sockets.set(d.id, socket);
        await deps.db.update(D).set({ lastSeenAt: deps.clock.now().toString() }).where(eq(D.id, d.id));
        socket.send(JSON.stringify({ type: 'ready' } satisfies CoreMessage));
        return;
      }
      if (msg.type === 'hello') return close(1008, 'already authenticated');
      for (const l of listeners) l(deviceId, msg);
    });
    socket.on('close', () => {
      clearTimeout(timer);
      if (deviceId && sockets.get(deviceId) === socket) sockets.delete(deviceId);
    });
  });
}
