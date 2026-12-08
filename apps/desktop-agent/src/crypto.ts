import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface DeviceKeyPair {
  /** Base64url raw 32-byte Ed25519 public key (`x` JWK parameter). */
  publicKey: string;
  /** PKCS8 PEM private key (kept in owner-only storage, never leaves the device). */
  privateKeyPem: string;
}

export function generateDeviceKeys(): DeviceKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const jwk = publicKey.export({ format: 'jwk' }) as { x?: string };
  if (!jwk.x) throw new Error('Ed25519 public key export missing x');
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { publicKey: jwk.x, privateKeyPem };
}

export function saveDeviceKeys(filePath: string, keys: DeviceKeyPair): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  writeFileSync(filePath, JSON.stringify(keys, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Windows ACLs ignore POSIX chmod; owner-only file creation above applies.
  }
}

export function loadDeviceKeys(filePath: string): DeviceKeyPair {
  return JSON.parse(readFileSync(filePath, 'utf8')) as DeviceKeyPair;
}

/** Signs `wingman-device-v1|<deviceId>|<nonce>` with the device's Ed25519 private key (base64url). */
export function signDeviceChallenge(privateKeyPem: string, deviceId: string, nonce: string): string {
  const proof = `wingman-device-v1|${deviceId}|${nonce}`;
  const key = createPrivateKey(privateKeyPem);
  return sign(null, Buffer.from(proof, 'utf8'), key).toString('base64url');
}
