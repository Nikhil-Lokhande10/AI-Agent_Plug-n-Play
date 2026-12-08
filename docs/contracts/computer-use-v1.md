# Computer use v1: actions, tiers and the device channel (Wave 3 C, T5.02)

Owner: Claude. Consumers: Antigravity's desktop agent (T5.03) and spikes (T5.01); Claude's planner loop (T5.04) and safety (T5.05).
Schemas: `packages/shared/src/computer-use.ts`. Server: `apps/core/src/routes/devices.ts`, migration `0009_devices`. Tests: `apps/core/test/devices.int.test.ts`.

## 1. Actions (the model proposes one at a time; code validates it)

`screenshot` · `move {x,y}` · `click {x,y,button,count≤2}` · `drag {x,y,toX,toY}` · `scroll {x,y,dx,dy ≤ ±50}` · `type {text ≤ 500}` · `key {keys: 1–4 of an allowlist + single [a-z0-9]}` · `wait {ms 100–5000}` · `open_app|focus_app|close_app {app}`. Coordinates are pixels of the **last screenshot**; `inBounds` refuses anything outside it. No shell, no file paths, no URLs.

## 2. Tiers per application (FR-CU-04)

`none` (hidden) < `view` (screenshot, wait, focus) < `click` (move, click, drag, scroll) < `full` (type, key, open, close). `tierAllows(tier, action)`; the agent enforces it again against the frontmost app (T5.05).

## 3. Pairing and channel (T5.02)

1. Signed-in user: `POST /runtime/v1/devices/pairing-codes` → `{ code: "ABCD-EF23", expiresAt }` (8 chars, no 0/O/1/I, ~40 bits, single use, 10 min, stored hashed).
2. Desktop agent generates its own **Ed25519** key pair (private key never leaves the device; use the OS key store) and calls `POST /device/v1/pair { code, name, publicKey }` (raw public key, base64url) → `{ deviceId }`.
3. Channel: WebSocket `GET /device/v1/channel` (wss in production). Server sends `{type:"challenge", nonce}`; agent replies within 10 s `{type:"hello", deviceId, signature}` where signature = Ed25519 over `wingman-device-v1|<deviceId>|<nonce>` (base64url). Then `{type:"ready"}`. A new connection replaces an older one for the same device.
4. Messages after `ready`: core → `action {id, sessionId, action}` and `stop {sessionId}`; agent → `result {id, ok, error, frontmostApp, screen: {width,height,sha256}|null}` and `stopped {sessionId, by: hotkey|button|takeover}`. Every frame is schema-checked (≤ 64 KiB); an invalid frame closes with 1008, a failed hello with 4001.
5. `GET /runtime/v1/devices`, `DELETE /runtime/v1/devices/:id` (revoke: the open channel closes with 4001 immediately; later hellos fail). Audit: `device.paired`, `device.revoked`.

Screenshots stay on the device by default; only their digest crosses the channel (FR-CU-08). How pixels reach a **local** vision model is decided by T5.01 and added here as a v1 addition.
