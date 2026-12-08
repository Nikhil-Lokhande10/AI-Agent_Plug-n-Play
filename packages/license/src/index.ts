import { createPublicKey, verify } from 'node:crypto';
import { type Clock, createAjv, sha256, Temporal, WingmanError } from '@wingman/shared';
import canonicalize from 'canonicalize';
import Type, { type Static } from 'typebox';

// T6.05 licensing (FR-LIC-01..03): a licence is a JSON document signed with Ed25519 by PDRL's licence key and
// verified offline with the public key shipped in the install. No call home, ever.

export const LicenceSchema = Type.Object(
  {
    id: Type.String({ pattern: '^[A-Za-z0-9-]{4,64}$' }),
    customer: Type.String({ minLength: 1, maxLength: 200 }),
    edition: Type.Union([Type.Literal('data-assistant'), Type.Literal('assistant'), Type.Literal('platform')]),
    /** Pack names the install may enable (WINGMAN_PACKS). */
    packs: Type.Array(Type.String({ pattern: '^[a-z][a-z0-9-]{1,31}$' }), { minItems: 1, uniqueItems: true }),
    /** sovereign: keeps answering after expiry (critical installs); enterprise: stops new runs after the grace period. */
    contract: Type.Union([Type.Literal('enterprise'), Type.Literal('sovereign')]),
    notBefore: Type.String({ format: 'date' }),
    notAfter: Type.String({ format: 'date' }),
    /** Bound to one install when set (offline renewal carries it). */
    installId: Type.Union([Type.String({ pattern: '^[A-Za-z0-9-]{8,64}$' }), Type.Null()]),
  },
  { additionalProperties: false },
);
export type Licence = Static<typeof LicenceSchema>;
const LicenceFileSchema = Type.Object(
  { licence: LicenceSchema, signature: Type.String({ pattern: '^[A-Za-z0-9+/]+={0,2}$' }) },
  { additionalProperties: false },
);
const checkFile = createAjv().compile(LicenceFileSchema);

export const GRACE_DAYS = 30;
export type LicenceState =
  | { status: 'valid' | 'grace'; licence: Licence; daysLeft: number }
  | { status: 'restricted'; licence: Licence | null; reason: string };

/** The bytes that are signed: the licence as RFC 8785 canonical JSON. */
export const signedBytes = (l: Licence) => Buffer.from(canonicalize(l) as string, 'utf8');

/** Verify a licence file against the public key (PEM), the install id and today's date. Never throws on a bad file. */
export function licenceState(raw: unknown, publicKeyPem: string, clock: Clock, installId: string): LicenceState {
  if (!checkFile(raw)) return { status: 'restricted', licence: null, reason: 'the licence file is malformed' };
  const { licence, signature } = raw as { licence: Licence; signature: string };
  let ok = false;
  try {
    const key = createPublicKey(publicKeyPem);
    ok =
      key.asymmetricKeyType === 'ed25519' && verify(null, signedBytes(licence), key, Buffer.from(signature, 'base64'));
  } catch {
    ok = false;
  }
  if (!ok) return { status: 'restricted', licence: null, reason: 'the licence signature is not valid' };
  if (licence.installId !== null && licence.installId !== installId)
    return { status: 'restricted', licence, reason: 'the licence is for another install' };
  const today = clock.now().toZonedDateTimeISO('UTC').toPlainDate();
  if (Temporal.PlainDate.compare(today, Temporal.PlainDate.from(licence.notBefore)) < 0)
    return { status: 'restricted', licence, reason: 'the licence is not valid yet' };
  const daysLeft = today.until(Temporal.PlainDate.from(licence.notAfter), { largestUnit: 'day' }).days;
  if (daysLeft >= 0) return { status: 'valid', licence, daysLeft };
  if (daysLeft >= -GRACE_DAYS) return { status: 'grace', licence, daysLeft };
  return { status: 'restricted', licence, reason: 'the licence has expired' };
}

/** Enable-time entitlement check: every enabled pack must be licensed. */
export function unlicensedPacks(state: LicenceState, packs: string[]): string[] {
  return state.licence ? packs.filter((p) => !state.licence?.packs.includes(p)) : packs;
}

/**
 * Restricted mode (FR-LIC-03): may new questions run? Sovereign contracts keep answering (with a warning) so a
 * critical install never stops; enterprise installs stop new runs. Valid and grace licences always may.
 */
export function mayRun(state: LicenceState): boolean {
  return state.status !== 'restricted' || state.licence?.contract === 'sovereign';
}

/** Offline renewal: the request file an admin sends to PDRL (no secrets, no customer data). */
export function renewalRequest(state: LicenceState, installId: string, clock: Clock) {
  return {
    kind: 'wingman-licence-renewal-request',
    installId,
    licenceId: state.licence?.id ?? null,
    customer: state.licence?.customer ?? null,
    createdAt: clock.now().toString(),
    digest: state.licence ? sha256(signedBytes(state.licence).toString('utf8')) : null,
  };
}

/** Install a renewal response: verified exactly like a licence and refused unless it is valid for this install. */
export function acceptRenewal(raw: unknown, publicKeyPem: string, clock: Clock, installId: string): Licence {
  const s = licenceState(raw, publicKeyPem, clock, installId);
  if (s.status !== 'valid')
    throw new WingmanError('INPUT_INVALID', `the renewal cannot be installed: ${'reason' in s ? s.reason : s.status}`);
  return s.licence;
}
