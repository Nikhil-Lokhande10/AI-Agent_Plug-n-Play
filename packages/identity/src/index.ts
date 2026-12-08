import { randomBytes } from 'node:crypto';
import { type Clock, clockDate, sha256, WingmanError } from '@wingman/shared';
import { createLocalJWKSet, type JSONWebKeySet, jwtVerify } from 'jose';

// Host identity assertions and runtime session tokens (docs/contracts/identity-v1.md).

/** The JWS `typ` every assertion carries, so no other token the host signs can be replayed as one. */
export const ASSERTION_TYPE = 'wingman-assertion+jwt';
/** Longest assertion lifetime (`exp − iat`) and largest age accepted, in seconds. */
export const MAX_ASSERTION_SECONDS = 300;
const CLOCK_TOLERANCE_SECONDS = 30;
const ALGORITHMS = ['EdDSA', 'Ed25519', 'ES256'];

const AUDIENCE = /^agent:[a-z0-9-]{1,64}:[a-z0-9-]{1,32}$/;
const SUBJECT = /^[A-Za-z0-9._@-]{1,128}$/;
const TENANT = /^[a-z][a-z0-9-]{0,62}$/;
const ROLE = /^[a-z][a-z0-9_.:-]{0,63}$/;
const JTI = /^[A-Za-z0-9._-]{16,128}$/;
const MAX_ROLES = 32;

export interface VerifierConfig {
  issuer: string;
  /** `agent:{projectId}:{environment}` */
  audience: string;
  keys: JSONWebKeySet;
}

export interface Assertion {
  assertionId: string;
  issuer: string;
  user: string;
  tenant: string;
  roles: string[];
  /** Epoch seconds; the replay store keeps the ID at least this long. */
  expiresAt: number;
}

/** A rejected assertion. `reason` is a short code for logs; the caller only ever sees UNAUTHENTICATED. */
export class AssertionRejected extends WingmanError {
  constructor(readonly reason: string) {
    super('UNAUTHENTICATED', 'the identity assertion is not valid');
    this.name = 'AssertionRejected';
  }
}

const configError = (detail: string) => new WingmanError('CONFIG_INVALID', detail);

/** Check the verifier settings and the host's public key set; refuse private keys and other key types. */
export function verifierConfig(issuer: string, audience: string, keySet: unknown): VerifierConfig {
  if (issuer.length < 1 || issuer.length > 200) throw configError('identity issuer must be 1–200 characters');
  if (!AUDIENCE.test(audience)) throw configError('identity audience must be agent:{projectId}:{environment}');
  const keys = (keySet as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > 20)
    throw configError('the identity key set must hold 1–20 keys');
  const kids = new Set<string>();
  for (const k of keys as Record<string, unknown>[]) {
    if (typeof k.kid !== 'string' || k.kid.length < 1 || kids.has(k.kid))
      throw configError('every identity key needs a unique kid');
    kids.add(k.kid);
    if ('d' in k || 'p' in k || 'k' in k) throw configError(`identity key "${k.kid}" is private or symmetric`);
    const okp = k.kty === 'OKP' && k.crv === 'Ed25519';
    const ec = k.kty === 'EC' && k.crv === 'P-256';
    if (!okp && !ec) throw configError(`identity key "${k.kid}" must be Ed25519 (OKP) or P-256 (EC)`);
    if (k.use !== undefined && k.use !== 'sig') throw configError(`identity key "${k.kid}" is not a signing key`);
  }
  return { issuer, audience, keys: { keys } as JSONWebKeySet };
}

/** A verifier for one host: signature, `typ`, issuer, audience, lifetime ≤ 300 s, and the identity claims. */
export function assertionVerifier(config: VerifierConfig, clock: Clock) {
  const keySet = createLocalJWKSet(config.keys);
  return async function verify(token: string): Promise<Assertion> {
    if (typeof token !== 'string' || token.length > 4000) throw new AssertionRejected('malformed');
    let payload: Record<string, unknown>;
    try {
      ({ payload } = await jwtVerify(token, keySet, {
        algorithms: ALGORITHMS,
        typ: ASSERTION_TYPE,
        issuer: config.issuer,
        audience: config.audience,
        currentDate: clockDate(clock),
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        maxTokenAge: MAX_ASSERTION_SECONDS,
        requiredClaims: ['exp', 'iat', 'jti', 'sub', 'tenant', 'roles'],
      }));
    } catch (e) {
      throw new AssertionRejected((e as { code?: string }).code ?? 'invalid');
    }
    const { jti, sub, tenant, roles, iat, exp, aud } = payload;
    if (Array.isArray(aud)) throw new AssertionRejected('audience_list');
    if (typeof iat !== 'number' || typeof exp !== 'number' || exp <= iat || exp - iat > MAX_ASSERTION_SECONDS)
      throw new AssertionRejected('lifetime');
    if (typeof jti !== 'string' || !JTI.test(jti)) throw new AssertionRejected('jti');
    if (typeof sub !== 'string' || !SUBJECT.test(sub)) throw new AssertionRejected('sub');
    if (typeof tenant !== 'string' || !TENANT.test(tenant)) throw new AssertionRejected('tenant');
    if (
      !Array.isArray(roles) ||
      roles.length > MAX_ROLES ||
      !roles.every((r) => typeof r === 'string' && ROLE.test(r)) ||
      new Set(roles).size !== roles.length
    )
      throw new AssertionRejected('roles');
    return { assertionId: jti, issuer: config.issuer, user: sub, tenant, roles: roles as string[], expiresAt: exp };
  };
}

const TOKEN = /^wms_[A-Za-z0-9_-]{43}$/;

/** A new opaque session token. Only its hash is stored. */
export function newSessionToken(): { token: string; hash: string } {
  const token = `wms_${randomBytes(32).toString('base64url')}`;
  return { token, hash: sha256(token) };
}

/** The stored hash of a bearer token, or null if it does not look like a session token. */
export function sessionTokenHash(token: string): string | null {
  return TOKEN.test(token) ? sha256(token) : null;
}
