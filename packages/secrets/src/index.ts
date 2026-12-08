import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { WingmanError } from '@wingman/shared';

// T4.03 envelope encryption (NFR-10, SEC-05): each secret gets its own random data key (DEK, AES-256-GCM);
// the DEK is stored wrapped by a key-encryption key (KEK) that lives outside the database (a file the core
// reads at boot). Additional authenticated data binds a ciphertext to its owner, so rows cannot be swapped.

const ALG = 'aes-256-gcm';
const KID = /^[A-Za-z0-9._-]{1,32}$/;

export interface Keyring {
  /** The key new secrets are wrapped with. */
  current: string;
  keys: Map<string, Buffer>;
}

const bad = (detail: string) => new WingmanError('CONFIG_INVALID', detail);

/**
 * Keyring file: `{ "current": "k2", "keys": { "k1": "<base64 32 bytes>", "k2": "…" } }`. Old keys stay until
 * every secret has been rewrapped with the current one (`rewrap`).
 */
export function parseKeyring(raw: unknown): Keyring {
  const r = raw as { current?: unknown; keys?: Record<string, unknown> } | null;
  if (!r || typeof r.current !== 'string' || !r.keys || typeof r.keys !== 'object')
    throw bad('keyring needs current and keys');
  const keys = new Map<string, Buffer>();
  for (const [kid, v] of Object.entries(r.keys)) {
    if (!KID.test(kid)) throw bad(`keyring key id "${kid}" is invalid`);
    const k = typeof v === 'string' ? Buffer.from(v, 'base64') : Buffer.alloc(0);
    if (k.length !== 32) throw bad(`keyring key "${kid}" must be 32 bytes, base64`);
    keys.set(kid, k);
  }
  if (!keys.has(r.current)) throw bad('the current key is not in the keyring');
  return { current: r.current, keys };
}

export function loadKeyring(path: string): Keyring {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw bad('the keyring file is missing or not JSON');
  }
  return parseKeyring(raw);
}

function seal(key: Buffer, plain: Buffer, aad: Buffer): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv(ALG, key, iv);
  c.setAAD(aad);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}

function open(key: Buffer, sealed: Buffer, aad: Buffer): Buffer {
  const d = createDecipheriv(ALG, key, sealed.subarray(0, 12));
  d.setAAD(aad);
  d.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([d.update(sealed.subarray(28)), d.final()]);
}

const sealedError = () => new WingmanError('INTERNAL', 'a stored secret could not be decrypted');

/** Encrypt a secret for one owner (`aad`, e.g. "tenant|user|connector"). Result: `v1.<kid>.<wrapped DEK>.<data>`. */
export function encryptSecret(ring: Keyring, plaintext: string, aad: string): string {
  const dek = randomBytes(32);
  const kek = ring.keys.get(ring.current) as Buffer;
  const wrapped = seal(kek, dek, Buffer.from(`dek|${ring.current}|${aad}`));
  const data = seal(dek, Buffer.from(plaintext, 'utf8'), Buffer.from(aad));
  dek.fill(0);
  return `v1.${ring.current}.${wrapped.toString('base64url')}.${data.toString('base64url')}`;
}

function parts(blob: string) {
  const [v, kid, wrapped, data] = blob.split('.');
  if (v !== 'v1' || !kid || !wrapped || !data) throw sealedError();
  return { kid, wrapped: Buffer.from(wrapped, 'base64url'), data: Buffer.from(data, 'base64url') };
}

function unwrap(ring: Keyring, kid: string, wrapped: Buffer, aad: string): Buffer {
  const kek = ring.keys.get(kid);
  if (!kek) throw sealedError();
  try {
    return open(kek, wrapped, Buffer.from(`dek|${kid}|${aad}`));
  } catch {
    throw sealedError();
  }
}

export function decryptSecret(ring: Keyring, blob: string, aad: string): string {
  const p = parts(blob);
  const dek = unwrap(ring, p.kid, p.wrapped, aad);
  try {
    return open(dek, p.data, Buffer.from(aad)).toString('utf8');
  } catch {
    throw sealedError();
  } finally {
    dek.fill(0);
  }
}

/** Key rotation: rewrap the DEK with the current KEK; the encrypted data itself is untouched. */
export function rewrapSecret(ring: Keyring, blob: string, aad: string): string {
  const p = parts(blob);
  if (p.kid === ring.current) return blob;
  const dek = unwrap(ring, p.kid, p.wrapped, aad);
  const wrapped = seal(ring.keys.get(ring.current) as Buffer, dek, Buffer.from(`dek|${ring.current}|${aad}`));
  dek.fill(0);
  return `v1.${ring.current}.${wrapped.toString('base64url')}.${p.data.toString('base64url')}`;
}

/** The key id a blob is wrapped with (for rotation progress). */
export const secretKeyId = (blob: string) => parts(blob).kid;
