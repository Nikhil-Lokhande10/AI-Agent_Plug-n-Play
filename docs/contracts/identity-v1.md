# Identity v1: host assertions and runtime sessions (T3.04)

Owner: Claude. Consumers: the chat app and widget (Antigravity, T3.06–T3.12), and every customer's host application through the identity bridge.

Code: `packages/identity` (verification, session tokens), `apps/core/src/identity/index.ts` (session resolver, exchange, logout), `apps/core/src/routes/sessions.ts`, core migration `0004_sessions`. Reference bridge: `packages/identity/bridge/{node,python}`. Tests: `packages/identity/test/*.test.ts`, `apps/core/test/sessions.int.test.ts`.

## 1. Flow

```text
browser ──(signed in to the host app)──► host backend: identity bridge
   │                                        signs a 5-minute assertion (Ed25519 or P-256)
   │ ◄────────────── { assertion } ─────────┘
   │
   ├── POST /runtime/v1/sessions { assertion } ──► Wingman core: verify, single use, tenant bound
   │ ◄────────── 201 { token, expiresAt, idleTimeoutSeconds }
   │
   └── every runtime call: Authorization: Bearer <token>
```

Wingman never trusts identity fields from the browser. With production identity configured, the user, tenant and roles come **only** from the session, which comes only from a verified assertion. `X-Dev-Tenant` / `X-Dev-User` and any identity field in a body are ignored.

## 2. The assertion

A compact JWS (JWT) signed by the host backend.

| Part | Rule |
|---|---|
| Header `alg` | `EdDSA` (Ed25519) or `ES256` (P-256). Anything else, including `none` and HMAC, is refused |
| Header `kid` | Names a key in the configured key set |
| Header `typ` | Exactly `wingman-assertion+jwt`, so no other token the host signs can be used as one |
| `iss` | Equals `WINGMAN_ID_ISSUER` |
| `aud` | A single string equal to `WINGMAN_ID_AUDIENCE`, of the form `agent:{projectId}:{environment}` |
| `sub` | The host's user id: `[A-Za-z0-9._@-]{1,128}` |
| `tenant` | The tenant slug bound in `tenants.yaml`; unknown → `401 TENANT_UNKNOWN` |
| `roles` | Array of up to 32 distinct names `[a-z][a-z0-9_.:-]{0,63}` (may be empty). `docs/contracts/policy-v1.md` decides what they allow |
| `jti` | 16–128 chars `[A-Za-z0-9._-]`, unique. **Single use:** a second exchange is refused |
| `iat`, `exp` | Required. `exp − iat ≤ 300 s`; the assertion must be no older than 300 s. Clock tolerance 30 s |

Every failure answers `401 UNAUTHENTICATED` ("the identity assertion is not valid"). The reason (e.g. `ERR_JWT_EXPIRED`, `lifetime`, `roles`) is logged as a short code; the token and its claims are never logged or echoed.

## 3. Keys and configuration

| Variable | Meaning |
|---|---|
| `WINGMAN_ID_ISSUER` | The host's issuer string |
| `WINGMAN_ID_AUDIENCE` | `agent:{projectId}:{environment}` |
| `WINGMAN_ID_KEYS` | Path to a JSON Web Key Set file with the host's **public** keys (1–20) |

- All three or none. With none, only the dev resolver exists, and it still requires dev mode on a loopback address. With all three, the core may bind to any address.
- Keys must be Ed25519 (`kty: OKP`) or P-256 (`kty: EC`), each with a unique `kid`, `use` absent or `sig`. A key with private (`d`) or symmetric (`k`) material refuses to start (`CONFIG_INVALID`).
- The key set is a file, not a URL: the core makes no outbound call to fetch keys (offline and sovereign installs). Rotation: add the new public key, deploy the bridge with the new `kid`, then remove the old key.

## 4. Sessions

| Endpoint | Body | Result |
|---|---|---|
| `POST /runtime/v1/sessions` | `{ assertion }` (≤ 4000 chars) | `201 { token, expiresAt, idleTimeoutSeconds }` (`SessionResponseSchema`) |
| `DELETE /runtime/v1/sessions/current` | — (bearer token) | `204`; the session is revoked |

- The token is `wms_` + 43 base64url characters (256 random bits). Only its SHA-256 is stored.
- **Idle timeout 15 minutes:** each authenticated request moves the deadline. **Absolute limit 8 hours** after sign-in, however active (`expiresAt`).
- An expired, revoked or unknown token gives `401 UNAUTHENTICATED`; the client gets a fresh assertion from the host and exchanges it again.
- Audit: `session.created` (session id, assertion id, roles) and the assertion id on every `run.finished` entry.
- These routes exist only when production identity is configured.

## 5. Identity bridge (reference code for customers)

- Node: `packages/identity/bridge/node/bridge.mjs` — `signAssertion(...)`, `publicKeySet(...)`, and `node bridge.mjs jwks <key.pem> <kid>` to produce the file for `WINGMAN_ID_KEYS`.
- Python: `packages/identity/bridge/python/bridge.py` — `sign_assertion(...)` with PyJWT.
- Both are tested against the core's verifier (`packages/identity/test/bridge.test.ts`; CI installs PyJWT in a venv).
- Key setup: `openssl genpkey -algorithm ed25519 -out bridge-key.pem`; keep the private key in the host's secret store.
- The bridge endpoint must sit behind the host's own sign-in and take the user, tenant and roles from the host's server-side session, never from the request.

## 6. Not in this version

- How the assertion reaches the chat app or the widget (postMessage hand-over, origin checks): T3.12.
- Admin-side revocation of all of a user's sessions, and console sign-in (TOTP, OIDC): T3.13 / T7.05.
- A Java bridge (the plan mentions one): on request.
