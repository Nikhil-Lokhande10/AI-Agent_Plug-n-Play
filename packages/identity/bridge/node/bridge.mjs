// Wingman identity bridge — reference code for the HOST application's backend (Node.js 20+).
// docs/contracts/identity-v1.md. Needs one dependency: jose (MIT).
//
// Your backend has already signed the user in. It calls signAssertion() and returns the result to
// your page, which hands it to Wingman. Never accept the user, tenant or roles from the browser:
// take them from your own server-side session.
import { createPrivateKey, createPublicKey, randomUUID } from 'node:crypto';
import { exportJWK, SignJWT } from 'jose';

export const ASSERTION_TYPE = 'wingman-assertion+jwt';

/**
 * Sign a 5-minute, single-use identity assertion.
 * @param {object} o
 * @param {string} o.privateKeyPem  Ed25519 private key (PKCS#8 PEM), kept in your secret store.
 * @param {string} o.kid            The key id published in the key set you gave Wingman.
 * @param {string} o.issuer         Your issuer string, exactly as configured in WINGMAN_ID_ISSUER.
 * @param {string} o.audience       agent:{projectId}:{environment}, as in WINGMAN_ID_AUDIENCE.
 * @param {string} o.user           Your stable user id (letters, digits, . _ @ -; ≤ 128 chars).
 * @param {string} o.tenant         The tenant slug Wingman knows the user's organisation by.
 * @param {string[]} o.roles        Role names, lower case (≤ 32).
 * @param {number} [o.nowSeconds]   For tests; defaults to the current time.
 */
export async function signAssertion(o) {
  const iat = o.nowSeconds ?? Math.floor(Date.now() / 1000);
  return new SignJWT({ tenant: o.tenant, roles: o.roles })
    .setProtectedHeader({ alg: 'EdDSA', kid: o.kid, typ: ASSERTION_TYPE })
    .setIssuer(o.issuer)
    .setAudience(o.audience)
    .setSubject(o.user)
    .setJti(randomUUID())
    .setIssuedAt(iat)
    .setExpirationTime(iat + 300)
    .sign(createPrivateKey(o.privateKeyPem));
}

/** The public key set to give Wingman (WINGMAN_ID_KEYS). Contains no private material. */
export async function publicKeySet(privateKeyPem, kid) {
  const jwk = await exportJWK(createPublicKey(createPrivateKey(privateKeyPem)));
  return { keys: [{ kty: jwk.kty, crv: jwk.crv, x: jwk.x, kid, use: 'sig' }] };
}

// Example HTTP handler (any framework): GET /wingman/assertion, behind your own sign-in.
//
//   app.get('/wingman/assertion', requireLogin, async (req, res) => {
//     const assertion = await signAssertion({
//       privateKeyPem: process.env.WINGMAN_BRIDGE_KEY, kid: 'host-2026-12',
//       issuer: 'https://app.example.com', audience: 'agent:my-project:prod',
//       user: req.session.userId, tenant: req.session.tenantSlug, roles: req.session.roles,
//     });
//     res.set('cache-control', 'no-store').json({ assertion });
//   });
//
// Key setup, once:
//   openssl genpkey -algorithm ed25519 -out bridge-key.pem
//   node bridge.mjs jwks bridge-key.pem host-2026-12 > wingman-keys.json   # give this file to Wingman

if (process.argv[2] === 'jwks' && process.argv[3] && process.argv[4]) {
  const { readFileSync } = await import('node:fs');
  console.log(JSON.stringify(await publicKeySet(readFileSync(process.argv[3], 'utf8'), process.argv[4]), null, 2));
}
