# Connections v1: OAuth connectors, token access for packs, egress (T4.03, T4.04)

Owner: Claude. Consumers: Antigravity's Microsoft 365 / Google packs (T4.05, T4.06) and the connections page.
Code: `packages/secrets` (vault), `apps/core/src/connections/{tokens,oauth,egress,handle}.ts`, `apps/core/src/routes/connections.ts`, migrations `0006_connector_tokens`, `0007_oauth_states`. Tests: `packages/secrets/test/vault.test.ts`, `apps/core/test/{token-vault,connections}.int.test.ts`.

## 1. Configuration

- `deploy/<env>/connections.yaml` (or `local/connections.yaml`): `connectors: [{ id, name, authorizeUrl, tokenUrl, revokeUrl|null, clientIdEnv, clientSecretEnv|null, scopes[] }]`. Client id and secret are read from the named environment variables, never from the file.
- Required when any connector exists: `WINGMAN_KEYRING_FILE` (vault keyring, outside the database: `{ "current": "k1", "keys": { "k1": "<32 bytes base64>" } }`) and `WINGMAN_PUBLIC_URL` (the redirect URI is `<public>/runtime/v1/connections/<id>/callback`; register exactly that at the provider). `WINGMAN_SOVEREIGN=true` refuses any connector.

### Google (T4.06) setup

1. Google Cloud console: OAuth consent screen in *Testing* mode with your test users; an OAuth client of type **Web application** with the authorised redirect URI `<WINGMAN_PUBLIC_URL>/runtime/v1/connections/google/callback` (dev: `http://127.0.0.1:8443/runtime/v1/connections/google/callback`); enable the Gmail and Google Calendar APIs.
2. `.env` (git-ignored): `WINGMAN_GOOGLE_CLIENT_ID=…`, `WINGMAN_GOOGLE_CLIENT_SECRET=…` (a Web client needs the secret even with PKCE), `WINGMAN_KEYRING_FILE=.wingman/keyring.json`, `WINGMAN_PUBLIC_URL=http://127.0.0.1:8443`.
3. `pnpm wingman keyring init .wingman/keyring.json`, then copy `deploy/dev/connections.example.yaml` to `deploy/dev/local/connections.yaml`.
4. Optional per connector: `authorizeParams` (allowlisted: `access_type`, `prompt`, `include_granted_scopes`). Google returns a refresh token only with `access_type: offline` (and `prompt: consent` on re-consent).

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

## 5. Writes: confirmations and taint (T4.02)

- A tool with `risk: write | destructive` never runs from the model's plan alone: the turn ends with a `confirmation` block showing the exact arguments; `POST /runtime/v1/confirmations/:id/approve` runs it once (same user, ≤ 10 min, policy re-checked, argument digest re-checked). Table `confirmations` (migration `0008`).
- A role may pre-approve a write in `policy.yaml` (`preapproved: [pack/tool]`); it then runs without a card, **unless** a tool with `untrustedOutput: true` (mail, chat, documents) already ran in the turn (taint): then the card is required again.
- Audit: `run.finished` carries `confirmation` (`required`, `required_tainted`, `preapproved`) and `tainted`; `confirmation.approved` / `confirmation.denied` carry the argument digest, never the arguments.

## 6. Not in this version

An outbound proxy process for pack egress, per-tenant connector settings, admin-side revoke of every user's connections.
