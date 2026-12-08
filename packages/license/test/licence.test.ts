import { generateKeyPairSync, sign } from 'node:crypto';
import { fixedClock } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptRenewal,
  type Licence,
  licenceState,
  mayRun,
  renewalRequest,
  signedBytes,
  unlicensedPacks,
} from '../src/index.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const PUB = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const other = generateKeyPairSync('ed25519');
const INSTALL = 'install-0001';
const base: Licence = {
  id: 'LIC-1001',
  customer: 'Example Ltd',
  edition: 'data-assistant',
  packs: ['sql', 'charts'],
  contract: 'enterprise',
  notBefore: '2026-01-01',
  notAfter: '2026-12-31',
  installId: INSTALL,
};
const file = (l: Licence, key = privateKey) => ({
  licence: l,
  signature: sign(null, signedBytes(l), key).toString('base64'),
});
const on = (d: string) => fixedClock(`${d}T12:00:00Z`);

describe('licensing (T6.05)', () => {
  it('verifies offline: valid, grace for 30 days, then restricted', () => {
    expect(licenceState(file(base), PUB, on('2026-12-08'), INSTALL)).toMatchObject({ status: 'valid', daysLeft: 23 });
    expect(licenceState(file(base), PUB, on('2027-01-15'), INSTALL)).toMatchObject({ status: 'grace', daysLeft: -15 });
    expect(licenceState(file(base), PUB, on('2027-02-01'), INSTALL)).toMatchObject({
      status: 'restricted',
      reason: 'the licence has expired',
    });
    expect(licenceState(file(base), PUB, on('2025-12-31'), INSTALL)).toMatchObject({
      reason: 'the licence is not valid yet',
    });
  });

  it('refuses tampering, other keys, other installs and malformed files', () => {
    const f = file(base);
    expect(
      licenceState({ ...f, licence: { ...base, packs: ['sql', 'charts', 'calc'] } }, PUB, on('2026-06-01'), INSTALL),
    ).toMatchObject({
      status: 'restricted',
      reason: 'the licence signature is not valid',
    });
    expect(licenceState(file(base, other.privateKey), PUB, on('2026-06-01'), INSTALL).status).toBe('restricted');
    expect(licenceState(f, PUB, on('2026-06-01'), 'install-9999')).toMatchObject({
      reason: 'the licence is for another install',
    });
    expect(licenceState({ licence: base }, PUB, on('2026-06-01'), INSTALL)).toMatchObject({
      reason: 'the licence file is malformed',
    });
    expect(licenceState(f, 'not a key', on('2026-06-01'), INSTALL).status).toBe('restricted');
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .publicKey.export({ type: 'spki', format: 'pem' })
      .toString();
    expect(licenceState(f, rsa, on('2026-06-01'), INSTALL).status).toBe('restricted');
    expect(licenceState(file({ ...base, installId: null }), PUB, on('2026-06-01'), 'any-install-1').status).toBe(
      'valid',
    );
  });

  it('entitlements and restricted-mode rules per contract', () => {
    const s = licenceState(file(base), PUB, on('2026-06-01'), INSTALL);
    expect(unlicensedPacks(s, ['sql', 'charts', 'calc'])).toEqual(['calc']);
    expect(mayRun(s)).toBe(true);
    expect(mayRun(licenceState(file(base), PUB, on('2027-03-01'), INSTALL))).toBe(false);
    expect(mayRun(licenceState(file({ ...base, contract: 'sovereign' }), PUB, on('2027-03-01'), INSTALL))).toBe(true);
    expect(mayRun(licenceState({}, PUB, on('2026-06-01'), INSTALL))).toBe(false);
    expect(unlicensedPacks(licenceState({}, PUB, on('2026-06-01'), INSTALL), ['sql'])).toEqual(['sql']);
  });

  it('offline renewal: request file without secrets, response verified before install', () => {
    const s = licenceState(file(base), PUB, on('2027-01-10'), INSTALL);
    const req = renewalRequest(s, INSTALL, on('2027-01-10'));
    expect(req).toMatchObject({ kind: 'wingman-licence-renewal-request', installId: INSTALL, licenceId: 'LIC-1001' });
    const renewed = { ...base, notBefore: '2027-01-01', notAfter: '2027-12-31' };
    expect(acceptRenewal(file(renewed), PUB, on('2027-01-10'), INSTALL).notAfter).toBe('2027-12-31');
    expect(() => acceptRenewal(file(renewed), PUB, on('2027-01-10'), 'install-9999')).toThrow(/another install/);
    expect(() => acceptRenewal(file(base), PUB, on('2027-01-10'), INSTALL)).toThrow(/grace/);
  });
});
