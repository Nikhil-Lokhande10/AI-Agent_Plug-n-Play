# Connections v1: OAuth connectors, token access for packs, egress (T4.03, T4.04)

Owner: Claude. Consumers: Antigravity's Microsoft 365 / Google packs (T4.05, T4.06) and the connections page.
Code: `packages/secrets` (vault), `apps/core/src/connections/{tokens,oauth,egress,handle}.ts`, `apps/core/src/routes/connections.ts`, migrations `0006_connector_tokens`, `0007_oauth_states`. Tests: `packages/secrets/test/vault.test.ts`, `apps/core/test/{token-vault,connections}.int.test.ts`.

## 1. Configuration

- `deploy/<env>/connections.yaml` (or `local/connections.yaml`): `connectors: [{ id, name, authorizeUrl, tokenUrl, revokeUrl|null, clientIdEnv, clientSecretEnv|null, scopes[] }]`. Client id and secret are read from the named environment variables, never from the file.
- Required when any connector exists: `WINGMAN_KEYRING_FILE` (vault keyring, outside the database: `{ "current": "k1", "keys": { "k1": "<32 bytes base64>" } }`) and `WINGMAN_PUBLIC_URL` (the redirect URI is `<public>/runtime/v1/connections/<id>/callback`; register exactly that at the provider). `WINGMAN_SOVEREIGN=true` refuses any connector.

## 2. Endpoints (bearer session, except the callback)

| Method | Path | Result |
|---|---|---|
| GET | `/runtime/v1/connections` | `{ connections: [{ id, name, scopes, connected }] }` for the caller |
| POST | `/runtime/v1/connections/:id/start` | `{ authorizeUrl }`: open it in a popup or new tab |
| GET | `/runtime/v1/connections/:id/callback?code&state` | the provider's redirect; a tiny HTML page "Connected. You can close this window." (CSP `default-src 'none'`). The app then re-reads the list |
| DELETE | `/runtime/v1/connections/:id` | 204; revoked at the provider (best effort) and the tokens deleted |

Flow guarantees: authorisation code + PKCE S256; state is 256 random bits, stored hashed, bound to the user, single use, 10 minutes; exact redirect URI; only the connector's configured scopes. Audit: `connection.connected` (scopes) and `connection.disconnected`, never tokens.

## 3. Packs: `ConnectorHandle` (pack-kit)

A pack declares `permissions.oauth: ["m365"]` and `permissions.egress: ["graph.microsoft.com"]` (hosts only, both or neither). Its tools then get `ctx.connector.request(connector, url, { method, body })` → `{ status, json }`. The core adds the user's token (refreshing it a minute before expiry), allows only the pack's own connectors and egress hosts over HTTPS, follows no redirects, and times out at 10 s. **Tokens never reach the pack, the model, logs or the browser.**

## 4. Vault

Per-secret random data key (AES-256-GCM) wrapped by the current key-encryption key; the owner `[tenant, user, connector]` is the authenticated data, so a row copied to another owner cannot be decrypted. Rotation: add a key, make it current, run `rewrapTokens` (only the wrapped data keys change), then remove the old key.

## 5. Not in this version

Confirmation of writes and the taint rule (T4.02, next), an outbound proxy process for pack egress, per-tenant connector settings, admin-side revoke of every user's connections.
