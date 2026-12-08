import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, parseKeyring, rewrapSecret, secretKeyId } from '../src/index.js';

const k = () => randomBytes(32).toString('base64');
const K1 = k();
const K2 = k();
const ring1 = parseKeyring({ current: 'k1', keys: { k1: K1 } });
const ring2 = parseKeyring({ current: 'k2', keys: { k1: K1, k2: K2 } });
const AAD = 'tenant-a|user-1|m365';
const TOKEN = 'refresh-token-SENTINEL-0123456789';

describe('token vault envelope encryption (T4.03)', () => {
  it('round-trips, with a fresh data key and IV every time, and no plaintext in the blob', () => {
    const a = encryptSecret(ring1, TOKEN, AAD);
    const b = encryptSecret(ring1, TOKEN, AAD);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^v1\.k1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(a).not.toContain('SENTINEL');
    expect(Buffer.from(a.split('.')[3] as string, 'base64url').toString('latin1')).not.toContain('SENTINEL');
    expect(decryptSecret(ring1, a, AAD)).toBe(TOKEN);
  });

  it('a blob is bound to its owner and cannot be tampered with', () => {
    const a = encryptSecret(ring1, TOKEN, AAD);
    expect(() => decryptSecret(ring1, a, 'tenant-b|user-1|m365')).toThrow(/could not be decrypted/);
    const [v, kid, w, d] = a.split('.') as [string, string, string, string];
    const flipped = Buffer.from(d, 'base64url');
    flipped[flipped.length - 1] = (flipped[flipped.length - 1] as number) ^ 1;
    expect(() => decryptSecret(ring1, `${v}.${kid}.${w}.${flipped.toString('base64url')}`, AAD)).toThrow();
    expect(() => decryptSecret(ring1, 'garbage', AAD)).toThrow(/could not be decrypted/);
    const wrongKek = parseKeyring({ current: 'k1', keys: { k1: k() } });
    expect(() => decryptSecret(wrongKek, a, AAD)).toThrow(/could not be decrypted/);
  });

  it('rotation rewraps the data key only; old blobs still read until rewrapped', () => {
    const old = encryptSecret(ring1, TOKEN, AAD);
    expect(decryptSecret(ring2, old, AAD)).toBe(TOKEN);
    const fresh = rewrapSecret(ring2, old, AAD);
    expect(secretKeyId(fresh)).toBe('k2');
    expect(fresh.split('.')[3]).toBe(old.split('.')[3]); // data untouched
    expect(decryptSecret(parseKeyring({ current: 'k2', keys: { k2: K2 } }), fresh, AAD)).toBe(TOKEN);
    expect(rewrapSecret(ring2, fresh, AAD)).toBe(fresh);
    expect(secretKeyId(encryptSecret(ring2, TOKEN, AAD))).toBe('k2');
  });

  it('refuses a bad keyring', () => {
    expect(() => parseKeyring({ current: 'k1', keys: { k1: 'c2hvcnQ=' } })).toThrow(/32 bytes/);
    expect(() => parseKeyring({ current: 'k9', keys: { k1: K1 } })).toThrow(/current key/);
    expect(() => parseKeyring({ current: 'k 1', keys: { 'k 1': K1 } })).toThrow(/invalid/);
    expect(() => parseKeyring(null)).toThrow(/current and keys/);
  });
});
