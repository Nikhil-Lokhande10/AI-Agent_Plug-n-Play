# Google Workspace Connector Setup Guide (`T4.06`)

Configures the `pdrl.google` pack (Gmail, Google Calendar, and Google Meet) with Wingman's OAuth 2.0 + PKCE service ([connections-v1.md](../contracts/connections-v1.md)).

---

## 1. Google Cloud OAuth Client (Testing Mode)

1. In Google Cloud Console → **APIs & Services → Enabled APIs**, enable:
   - **Gmail API** (`gmail.googleapis.com`)
   - **Google Calendar API** (`www.googleapis.com`)
   - **Google Meet REST API** (`meet.googleapis.com`)
2. Configure the **OAuth consent screen** in **Testing** mode and add your test accounts under **Test users**.
3. Create an **OAuth 2.0 Client ID** (Web application) and register the exact callback URI from [connections-v1.md](../contracts/connections-v1.md):
   ```text
   <WINGMAN_PUBLIC_URL>/runtime/v1/connections/google/callback
   ```
   *(For local dev on port 8443: `http://127.0.0.1:8443/runtime/v1/connections/google/callback`)*
4. Configured dev/test client ID: `257743522268-rjq7jjk97vlp0hujg964gec83gsuskj7.apps.googleusercontent.com`.

---

## 2. Deployment Configuration (`connections.yaml` & `.env`)

Never commit secrets into `connections.yaml`. Store the client ID and client secret in `.env` (or your host secret manager):

```env
WINGMAN_GOOGLE_CLIENT_ID=257743522268-rjq7jjk97vlp0hujg964gec83gsuskj7.apps.googleusercontent.com
WINGMAN_GOOGLE_CLIENT_SECRET=<your-google-client-secret>
WINGMAN_PUBLIC_URL=http://127.0.0.1:8443
WINGMAN_KEYRING_FILE=deploy/dev/local/keyring.json
```

And define `google` in `deploy/<env>/local/connections.yaml`:

```yaml
connectors:
  - id: google
    name: Google Workspace
    authorizeUrl: https://accounts.google.com/o/oauth2/v2/auth
    tokenUrl: https://oauth2.googleapis.com/token
    revokeUrl: https://oauth2.googleapis.com/revoke
    clientIdEnv: WINGMAN_GOOGLE_CLIENT_ID
    clientSecretEnv: WINGMAN_GOOGLE_CLIENT_SECRET
    scopes:
      - https://www.googleapis.com/auth/gmail.readonly
      - https://www.googleapis.com/auth/gmail.compose
      - https://www.googleapis.com/auth/gmail.send
      - https://www.googleapis.com/auth/calendar.events
      - https://www.googleapis.com/auth/meetings.space.created
```

---

## 3. Security & Confirmation Rules

- **Minimal permissions:** `pdrl.google` requests `permissions.oauth: ["google"]` and `permissions.egress: ["gmail.googleapis.com", "www.googleapis.com", "meet.googleapis.com"]`.
- **Taint & write confirmations (`T4.02`):** `gmail_search`, `gmail_read`, and `calendar_list` carry `untrustedOutput: true`. Any subsequent write (`gmail_draft`, `gmail_send`, `calendar_create_event`, `calendar_update_event`, `meet_create_space`) in the same turn requires explicit user confirmation bound to the exact arguments digest (`POST /runtime/v1/confirmations/:id/approve`).
- **Token isolation:** OAuth tokens remain encrypted in the core vault (`T4.03`); `pdrl.google` receives only `ctx.connector.request('google', ...)` and never sees raw tokens.
