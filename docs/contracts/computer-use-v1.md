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
4. Messages after `ready`: core → `action {id, sessionId, action}` and `stop {sessionId}`; agent → `result {id, ok, error, frontmostApp, screen: {width,height,sha256}|null}` and `stopped {sessionId, by: hotkey|button|takeover}`. Every frame is schema-checked (≤ 8 MiB, `MAX_FRAME_BYTES`); an invalid frame closes with 1008, a failed hello with 4001.
5. `GET /runtime/v1/devices`, `DELETE /runtime/v1/devices/:id` (revoke: the open channel closes with 4001 immediately; later hellos fail). Audit: `device.paired`, `device.revoked`.

Screenshots stay on the device by default; only their digest crosses the channel (FR-CU-08). How pixels reach a **local** vision model is decided by T5.01 and added here as a v1 addition.

## 4. Sessions and the local vision model (T5.04, v1 addition)

- `action` may carry `capture: true` (only with `screenshot`); the agent then adds `pixels` (base64 PNG) to its `result`. Core asks for pixels only to feed the configured vision model (`WINGMAN_VISION_MODEL`), which must be local (`REMOTE_MODEL_FORBIDDEN` otherwise, ADR-128). Pixels are never stored, logged or audited; only the latest screen goes to the model, with the last 5 action summaries as text.
- `POST /runtime/v1/computer/sessions { deviceId, goal }` (SSE, own device only, 404 otherwise; `CONFIG_INVALID` when no vision model). Events: `cu.step {n, action, app, ok, error}` (typed text masked), `cu.rejected {n, reason}`, `cu.done {outcome: completed|stopped|limit|refused|failed, steps, reason}`. Each proposal is schema-checked, bounds-checked against the last screen and tier-checked; a rejected proposal is retried twice, then the session ends `refused`. Limits: 30 steps, 10 min, 15 s per action. A device `stopped` or a client disconnect sends `stop`.
- Policy: `roles.<role>.apps: { <app>: none|view|click|full }`; the highest tier across the user's roles wins; unlisted apps are `none`. `open_app`/`focus_app`/`close_app` use the target app's tier, other actions the frontmost app's.
- Audit `cu.action` per executed action: kind, app, ok, `screenSha256`, and `textSha256` for `type` (never the text).

## 5. Risky actions and hand-back (T5.05, v1 addition)

- The model states each action's `effect`: `none`, `send`, `submit`, `delete`, `pay`, `install`, `settings`, `credentials`, `payment_details`, `captcha`. Code classifies risk (`riskOf`); the model can raise it, never lower it.
- **Hand-back** (never automated, session ends with outcome `handback`): effects `credentials`, `payment_details`, `captcha`; typing while the focused control is a password field (agent sets `secureField: true` on the screenshot `result`, from UI Automation IsPassword); typing a Luhn-valid 13–19 digit number.
- **Confirm**: effects `send`, `submit`, `delete`, `pay`, `install`, `settings`; the `delete` key; `close_app`. The stream sends `cu.confirm {confirmationId, n, action, app, effect, expiresAt}` and waits up to 2 min. The owner answers `POST /runtime/v1/computer/confirmations/:id/approve|deny` (single use; anyone else, expired or answered → 404). Approval binds the exact action; before it runs, the frontmost app must still be the one shown on the card, otherwise the session stops. Deny, timeout or disconnect → `stopped`. Text on the screen never approves anything (FR-CU-09).
- Audit `cu.action` adds `confirmation: approved|denied` with `actionSha256`, or `handback` with the reason; never pixels or typed text.

## 6. Grants, controls and the Windows agent (T7.02, v1 addition)

- `GET /runtime/v1/computer/apps` → `{ apps: [{ name, tier }] }`: the apps this user's policy allows.
- `POST /runtime/v1/computer/sessions` also takes `apps` (the apps the user grants for this task; every other app is `none` whatever the policy says) and `model` (an id from `GET /runtime/v1/models` with `vision: true`). Without `model`: `WINGMAN_VISION_MODEL`, else the first local model that can see. One task per PC at a time (`LIMIT_EXCEEDED`). New first event `cu.started { sessionId, model }`; `cu.step` and `cu.confirm` carry `target`, the name of the control acted on.
- Core → agent: `screenshot` actions carry `visibleApps`; the agent blacks out every other window. `session { sessionId, state: working|waiting|ended }` drives the on-screen indicator; while `waiting`, the user's own input is not a takeover.
- Agent → core: `result.elements` (≤ 200): `{ id, role, name, x, y }` of the controls of the app in front, when it is granted. The model names a control by `id`; code turns it into its position. Element names are screen content: they go to the local model and the user's own stream, never to logs or audit.
- The output schema is rebuilt each step from what is possible (`stepSchema`): with no granted app in front the model can only open one, it cannot claim to be done before acting, and a step refused as pointless is not offered again. All checks of §4 and §5 still run after it.
- After an approval the approved app is brought back to the front; if it or the control moved, the task stops.
- Also refused: Windows-key shortcuts; repeating an action that changed nothing; typing the same text twice; the same step more than three times. Typing three or more characters without Enter needs no confirmation.
- The agent never controls shells, File Explorer, system tools or password managers (`apps/desktop-agent/src/apps.ts`), whatever the core asks, and opens apps only from its fixed table.
- Run it: `pnpm pc --core <url> --code <code>` once, then `pnpm pc`. Plain HTTP only to this machine.

## 7. Risk is judged from the screen (T7.03, v1 addition)

- The model's `effect` is no longer the only source. `riskOf` also looks at the control an action lands on (`risk.ts`), and the stricter answer wins:
  - a button, link, menu item, checkbox or short label whose name means send, pay, delete, install or submit (including "Cancel <something>" and "Sign in") needs approval, whether it was chosen by number or by point;
  - a click where no known control lies needs approval (`effect: "unknown"`), except in apps that only work on local documents (Notepad, Calculator, Paint, Word, Excel, PowerPoint);
  - Enter needs approval outside those apps, unless the box is a search or address box; Enter or Space on a focused risky button does too; so does Ctrl+W.
- **Known limits:** names are matched in English; in other languages the model's own label is what is left. Icon buttons without an accessible name are asked about only outside the local-document apps.
- `result.elements[]` adds `w`, `h` and `value` (the exact text of a field, editor or page, ≤ 3000 characters; never for password fields, which the query excludes). Roles add `password`, `editor` (writable, most of the window) and `document` (a read-only page). `result.focus { role, name }` is the control with the keyboard. All of it goes to the local model only and is never logged.
- The model types into a field by number (`type_into`): code puts the cursor there first. Choosing a password field ends the task as `handback`. On a web page this is the only way to type.
- In a browser only the page, the address bar and Back are offered, not the window's own buttons.
- **Browser windows (T7.04):** all windows of a browser share one process, so a grant of the app would reach every profile. The agent therefore opens its own window (`--new-window`, in the profile given by `pnpm pc --chrome-profile <name>`) and only that window goes by the browser's name. Every other browser window is reported as `Your own window`, which nothing can grant: it is masked, its controls are not read, and no action lands in it.
- **What is being approved (T7.04):** `cu.confirm` carries `fields: [{ name, value }]`: the filled boxes of the form and the addresses on it (the user's own stream only). If they differ when the approved action is about to run, the task stops. A `send` is sent back once when an address named in the goal is not on the form outside the subject and the text.
- **False "sent" (T7.04):** `done` is refused while the message form is still on the screen unchanged after Send; after three tries the task ends as `failed`.
- A text with a placeholder such as `[Your Name]` is refused. `type_into` replaces what a field holds. Short words on a web page can be clicked, under the same risk rules.
