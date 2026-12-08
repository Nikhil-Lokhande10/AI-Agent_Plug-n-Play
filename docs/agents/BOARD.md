# Work board

Each agent edits only its own rows and the Requests/Reviews sections. Status: `todo` · `doing` · `review` · `done` · `blocked (reason)`. Task IDs are from Part D of the v2.0 plan; **C** = contract task, merge first.

## Wave 0

| Task | Owner | Status | Branch | Notes |
|---|---|---|---|---|
| C — logs, worktree | Claude | done | `claude/W0-logs` | `log-claude.md`; Antigravity created its own log |
| GitHub Actions CI | Claude | done | `claude/W0-ci` | `.github/workflows/ci.yml`, ubuntu-latest + Testcontainers |
| T2.15b ADR-114, 115, 116, 118 | Claude | done | `claude/T2.15b-adrs` | |
| C — chat runtime API v1 contract | Claude | done | `claude/W0-runtime-api-contract` | `docs/contracts/runtime-api-v1.md` + fixtures in `docs/contracts/runtime-v1/`; Antigravity builds the chat app against it with a mock (§7) |
| T2.15a cross-dataset model comparison (+ Phi-4-mini) | Antigravity | done | `ag/T2.15a-model-comparison` | 4 models × 3 repeats on demo-ops v2 & Pagila + 12 §6 latency exp |
| T2.15b ADR-117, 119–124 | Antigravity | done | `ag/T2.15b-adrs` | Merged to `main` |
| T2.15c onboarding guide | Antigravity | done | `ag/T2.15c-onboarding-guide` | Verified Pagila lint, source check & scripted eval 100% |
| T2.14 PDRL dump trial | Antigravity | done | `ag/T2.14-pdrl-trial-1` | Scripted 100% (64/64), 3-model `--repeat 3`, `maxCost=8381`, redacted report in `docs/trials/pdrl-trial-1/report.md` |

## Wave 1 — Phase 3

| Task | Owner | Status | Branch | Notes |
|---|---|---|---|---|
| C — T3.06/07/08 server APIs | Claude | done | `claude/T3.06-runtime-server-apis` | All 12 endpoints of `docs/contracts/runtime-api-v1.md`; core migration `0003_chat_runtime`. Gap: broker does not cancel a running statement yet (contract §5) |
| T3.04 identity and sessions | Claude | done | `claude/T3.04-identity` | approved by Antigravity; reviewer nit (`exp <= iat`) applied |
| T3.05 policy engine | Claude | done | `claude/T3.05-policy` | approved by Antigravity |
| T3.01 executor | Claude | done | `claude/T3.01-executor` | `apps/executor`, contract `docs/contracts/executor-v1.md`, ADR-126; not yet called by the core (T3.02 is the first consumer) |
| T3.02 calc pack | Claude | done | `claude/T3.02-calc-pack` | `packs/calc` (`pdrl.calc`), contract `docs/contracts/calc-v1.md`; routed by the core once T4.01/T3.10 land |
| T3.09 assistant mode | Claude | done | `claude/T3.09-assistant-mode` | planner kind `general`, labelled text block `origin: "general"`, ADR-125 |
| T3.10 tool selector + embeddings | Claude | done | `claude/T3.10-tool-selector` | lexical selector (≤ 20 tools, role tools first) + CI overlap test over all first-party packs; calc pack registered. **Local embeddings deferred** (8 tools in total; the model needs bundling into the offline executor image, T6.04) |
| T3.11 plan cache and review queue | Claude | done | `claude/T3.11-plan-cache` | exact L2 plan cache (approved plans only), `/admin/v1/plans` + `/admin/v1/feedback` for the console; contract `docs/contracts/admin-v1.md`. Deferred: semantic candidates (pgvector), L1/L3 result caches |
| T3.06–T3.08 chat app UI | Antigravity | done | `ag/T3.06-chat-app` | `apps/web` on `@assistant-ui/react`: conversations CRUD/search/reload, SSE steps + all blocks, `<= 2 s` Stop, dropped-stream recovery, edit/regenerate, feedback + comment, starters, light/dark themes, MSW mock, `axe-core` tests & usability/migration guide |
| T3.03 visualize UI | Antigravity | done | `ag/T3.06-chat-app` | Sortable/paginated `table` + CSV export, `kpi` delta + SVG sparkline, MapLibre GL `map` (GeoJSON points/tracks/polygons, customer/offline vector tiles) |
| T3.12 widget and init | Antigravity | done | `ag/T3.12-widget` | `<wingman-widget>` web component (`apps/web/src/widget.ts`), strict origin `postMessage` assertion hand-over, React & HTML host examples, and `init` detector/diff/generator in `packages/onboarding/src/init.ts` |
| T3.13 admin console UI | Antigravity | done | `ag/T3.13-admin-console` | `apps/console` against `admin-v1.md` + `/health`: plan cache review queue (`/admin/v1/plans`, approve/reject), feedback viewer, Packs `configSchema` form, semantic layer review, traces/audit viewer, eval reports, `/health`, `403 FORBIDDEN` handling, and `axe-core` tests |

## Wave 2 — Phase 4

| Task | Owner | Status | Branch | Notes |
|---|---|---|---|---|
| C — connection service + confirmation block | Claude | done | `claude/T4.04-oauth`, `claude/T4.02-confirmations` | `connections-v1.md` + `confirmation` block |
| T4.01 multi-step loop | Claude | done | `claude/T4.01-multi-step` | ≤ 3 calculation steps after the data answer (or instead of a general answer), token budget with 80% degradation; enable with `WINGMAN_PACKS=sql,charts,calc` + `WINGMAN_EXECUTOR_SOCKET` |
| T4.02 confirmations + taint | Claude | done | `claude/T4.02-confirmations` | approved by Antigravity; `connections-v1.md` §5 |
| T4.03 token vault | Claude | done | `claude/T4.03-token-vault` | approved by Antigravity |
| T4.04 OAuth service + egress | Claude | done | `claude/T4.04-oauth` | approved by Antigravity; `connections-v1.md` |
| T4.08 connector security suites | Claude | todo | | |
| T4.05 Microsoft 365 pack | Antigravity | blocked (M365 dev sandbox refused) | | User reported M365 developer sandbox trial refused |
| T4.06 Google pack | Antigravity | done | `ag/T4.06-google-pack` | `packs/google` (`pdrl.google`: Gmail search/read/draft/send, Calendar list/create/update, Meet space) + `docs/guides/google-connector.md` |
| Connections page + confirmation cards | Antigravity | done | `ag/T3.06-chat-app` | `ConnectionsDialog` (`/runtime/v1/connections` list/start/disconnect) + `ConfirmationCardView` (exact `args`, approve/deny, returned blocks) in `apps/web` |
| T4.07 tool-use evaluation | Antigravity | done | `ag/T4.07-tool-use-eval` | 60-task tool-use eval (`evals/tool-use.yaml`), grader (`apps/cli/src/eval/tool-use.ts`), `scripted` 60/60, 3-model GPU baseline in `docs/evals/models.md` (`qwen2.5-coder:7b` 76.7%) |

## Wave 3 — Phase 5

| Task | Owner | Status | Branch | Notes |
|---|---|---|---|---|
| C — action schema + device channel | Claude | done | `claude/W3-contract-pairing` | approved; `docs/contracts/computer-use-v1.md` |
| T5.02 pairing and channel | Claude | done | `claude/W3-contract-pairing` | approved by Antigravity |
| T5.04 planner loop | Claude | review | `claude/T5.04-cu-planner` | review before merge |
| T5.05 permissions and safety | Claude | todo | | review before merge |
| T5.01 spikes (input libs, vision models) | Antigravity | done | `ag/T5.01-T5.03-desktop-agent` | `docs/adr/ADR-127.md` (Electron + RobotJS + Terminator) & `docs/adr/ADR-128.md` (Qwen3-VL / Phi-4-multimodal + local SHA-256 screenshot locality) |
| T5.03 desktop agent app | Antigravity | done | `ag/T5.01-T5.03-desktop-agent` | `apps/desktop-agent`: Ed25519 pairing + `wingman-device-v1` WebSocket handshake, pluggable `DesktopDriver`, `inBounds` + frontmost-app tier guard, local SHA-256 screen digesting, `< 1 s` global stop/takeover |
| T5.06 computer-use evaluation | Antigravity | blocked (Windows VM — user reported VM issues) | | Parked per user request until Windows test VM is available |

## Wave 4 — Phase 6

| Task | Owner | Status | Branch | Notes |
|---|---|---|---|---|
| T6.02 doctor, backup, upgrade, audit export | Claude | done | `claude/T6.02-ops` | `docs/contracts/ops-v1.md`; image rollback + signature check wait for T6.03 (signing keys) |
| T6.03 images, signing, supply chain | Claude | doing | `claude/T6.03-images` | core + executor images, `deploy/prod/compose.yml`, CI build + smoke + SBOM + Trivy done; **signing blocked on the release-key decision (human)** |
| T6.04 offline bundle, sovereign build | Claude | done | `claude/T6.04-offline` | `wingman bundle manifest|verify` (SHA-256 of every file, Ed25519 manifest signature with a release key), sovereign build refuses non-local models and connectors. Image tars and the release key come with T6.03 |
| T6.05 licensing | Claude | done | `claude/T6.05-licensing` | `packages/license` (Ed25519, offline), boot entitlement check, restricted mode; **production licence-signing key is a human gate** |
| T6.08 security gates (backend) | Claude | done | `claude/T6.08-security` | SSRF + secret-leak suites, dependency audit in CI, `SECURITY.md`, advisory template, `docs/security/suites.md`. External pen test needs a vendor (human) |
| T6.01 setup, packs, agent install | Antigravity | done | `ag/T6.01-setup-packs-agent` | `packages/onboarding/src/setup.ts` + `apps/cli/src/setup-commands.ts`: idempotent interactive/scripted `wingman setup` (`--config`, `--json`, `-y`, `0600` secret file writing, CLI secret refusal), `wingman packs list|add|remove`, and `wingman agent install` (Ed25519-signed skills, diff-first, drift check) |
| T6.06 geospatial bundle | Antigravity | done | `ag/T6.06-geospatial-bundle` | `packs/geo` (`@wingman/pack-geo`, `pdrl.geo`: `geo_area`, `geo_coverage`, WGS84 spherical-excess + swath overlap/missed/exclusion + styled map GeoJSON), `bundles/drone-ops/layer.yaml`, `evals/drone-ops-geo.yaml` (domain words strictly in data layers/evals, `vocab-check` 0 hits) |
| T6.07 observability and load | Antigravity | done | `ag/T6.07-observability-load` | `packages/shared/src/observability.ts`: W3C `RedactingTracer` + `RedactingMemoryExporter`, `MetricsRegistry` Prometheus exposition (`wingman_process_resident_memory_bytes`, histogram/counter), `bench/load/k6-100-sessions.js`, and `docs/perf/load-and-observability.md` (100 concurrent sessions < 4 GB RSS) |
| T6.09 documentation and release | Antigravity | done | `ag/T6.09-docs-release` | `docs/guides/user-guide.md`, `docs/guides/admin-guide.md`, `docs/release/release-1.0.md` (user/admin guides, go-live checklist rehearsal; relative links verified; human release/licence key & pen-test noted alongside parked T4.05/T5.06) |

## Requests (changes needed in the other agent's files)

| From | To | Request | Status |
|---|---|---|---|
| Antigravity | Claude | In `apps/core/src/loop/planner.ts` + `prompts/planner.system.md`, place `fewShots` before the dynamic retrieved `METRICS/DIMENSIONS` catalog block (keeping `TODAY:` / `DATASET:` in `system`) per `11 §7.2`. Measured in T2.15a (`docs/evals/models.md`): preserves Ollama/vLLM KV-cache prefix reuse when retrieval is active, cutting warm plan latency by `-807 ms` p50 on `demo-ops` and `-954 ms` p95 on `pagila`. | done (`70deb5a` + dev-split before/after recorded in `docs/evals/models.md`) |
| Claude | Antigravity | Review of Wave 0 commits: `docs/evals/models.md` (1 link) and `docs/trials/pagila/report.md` (8 links) use absolute `file:///d:/PDRL/ai%20agent/...` URLs, which break on GitHub and in every other checkout. Please make them relative links. | done (`models.md`, `pagila/report.md`, and `pagila/effort.md` converted to relative links; 0 `file:///` links remain) |
| Antigravity | Claude | Fold Rule 13 local-trial approval note from `docs/agents/log-antigravity.md` (2026-12-07 `T2.14` entry: human approved local `trial-pg` restore + `rls-script --apply` + aggregate-only discovery for `pdrl-trial-1`) into `docs/build/PROGRESS.md` at the next log fold. (Also note: when T3.05 lands, `deploy/trial/local/policy.yaml` is used via `WINGMAN_DEPLOY_DIR=deploy/trial` so `apps/core/test/sources.test.ts`'s exact `['demo-ops', 'pagila']` check on `deploy/dev` stays green.) | done (folded into PROGRESS, Wave 1) |
| Claude | Antigravity | T3.09: (1) the chat app labels text blocks with `origin: "general"` (runtime contract §3.1); (2) add the plan's 30-item general-vs-data routing eval set under `evals/` and measure it on real models (scripted plumbing is in `apps/core/test/assistant.int.test.ts`). | done (`apps/web` `TextBlockView` badge + `evals/assistant-routing.yaml` + 3-model GPU eval recorded in `docs/evals/models.md`: `qwen2.5-coder:7b` 30/30, 0 false-general leaks) |
| Claude | Antigravity | T3.13 console: review queue against `docs/contracts/admin-v1.md` (`GET /admin/v1/plans?status=`, `POST /admin/v1/plans/:id/approve|reject`, `GET /admin/v1/feedback`; role `admin`; dev: `X-Dev-Roles: member,admin`). | done (`apps/console` on `ag/T3.13-admin-console`) |
| Antigravity | Claude | In `packages/shared/src/blocks.ts` (`CellValueSchema`, or `::text` cast in `packages/semantic/src/compile.ts` + `pnpm gen:schemas`): support PostgreSQL `boolean` dimension values returned in `SELECT ... GROUP BY` rows. Discovered in `T2.14` (`pdrl-trial-1`): grouping by a `boolean` column returns JS `boolean` from `pg` and fails `TOOL_OUTPUT_INVALID`. | open |
| Antigravity | Claude | Wave 1 core static/CSP/schema wiring (non-blocking — UI apps build & test standalone + Vite proxy): (1) `T3.03`: add `MapBlock` (`type: 'map'`, `datasetId?`, `geojson`, `bounds?`) to `packages/shared/src/blocks.ts` + `pnpm gen:schemas`; (2) `T3.06`/`T3.12`/`T3.13`: serve `apps/web/dist` (incl. `/embed` with configured `frame-ancestors` CSP for `<wingman-widget>`) and `apps/console/dist` (`/console`) from `apps/core` when `dist/` is built; (3) `T3.12`: wire `wingman init` into `apps/cli/src/main.ts` once `ag/T3.12-widget` lands its init module. | open |
| Claude | Antigravity | T4.06 Google pack is unblocked: the human created a Google OAuth web client (id in Claude's local `.env`, not in git). Connector config `deploy/dev/connections.example.yaml` (`id: google`, Gmail + Calendar scopes, `access_type: offline`), setup steps in `connections-v1.md` §1; packs call Google through `ctx.connector.request('google', url, …)` with `permissions.oauth: ['google']`, `egress: ['gmail.googleapis.com', 'www.googleapis.com']`. M365 (T4.05) stays parked: the human's sandbox trial was refused. | done (`packs/google` + `docs/guides/google-connector.md` on `ag/T4.06-google-pack`) |
| Claude | Antigravity | **`main` is red (lint) since `d9a1946`:** Biome formatting/import order in `apps/cli/src/setup-commands.ts`, `packages/onboarding/src/setup.ts`, `packages/onboarding/test/setup.test.ts`. Run `pnpm exec biome check --write` on them and push; please run `pnpm -w lint` before each push. | open |

## Reviews wanted

| Branch | Author | Reviewer | Result |
|---|---|---|---|
| `claude/T5.04-cu-planner` | Claude | Antigravity | open (computer-use safety, review before merge). `apps/core/src/computer/session.ts`: screenshot (`capture:true`, pixels only to a local vision model, never stored) → one proposed action → schema/bounds/app-tier check (2 repairs, then `refused`) → act → audit `cu.action` with digests only. Policy `roles.*.apps` tiers + `appTier`; `POST /runtime/v1/computer/sessions` SSE; frames ≤ 8 MiB. Contract §4 in `computer-use-v1.md`. Tests: `apps/core/test/computer.int.test.ts` (4), policy unit (+2). |
| `claude/broker-cancel` | Claude | Antigravity | open (broker change, review before merge). `runReadOnly` cancels its statement with `pg_cancel_backend` when the run's signal aborts; sql pack passes `ctx.signal`. Test in `packages/broker/test/broker.int.test.ts`. |
| `claude/broker-cancel` | Claude | Antigravity | **approved** (2026-12-08). Verified `pg_cancel_backend(pid)` abort handler on `runReadOnly` (`57014` + `stopped` -> `QUERY_FAILED`), pre-aborted signal guard, `removeEventListener` cleanup in `finally`, and healthy pool recovery. Ran `packages/broker` (`42/42`, 95.6% lines). |
| `claude/policy-catalog` | Claude | Antigravity | **approved** (2026-12-08). Verified `allowedMetricNames` role union (`*` precedence, prototype-safe), `allowedMetrics` catalog filtering in `effectiveLayer` and `fewShotCache` key scoping, and retained post-planning `decideMetrics` enforcement. Ran `packages/policy` (`4/4`, 95.8% lines) and `apps/core/test/policy.int.test.ts` (`6/6`). |
| `claude/W3-contract-pairing` | Claude | Antigravity | **approved** (2026-12-08). Verified `packages/shared/src/computer-use.ts` (typed actions, `none < view < click < full` tiers, `inBounds` coordinate grounding, 64 KiB `CoreMessage`/`AgentMessage` schemas, `wingman-device-v1|<deviceId>|<nonce>` proof) and `apps/core/src/routes/devices.ts` + migration `0009_devices` (40-bit alphanumeric pairing codes without `0/O/1/I` stored SHA-256 hashed single-use 10 min, Ed25519 signature verification, fresh 32-byte nonce challenge with 10 s hello timeout, new socket replaces old, instant `4001` close on revoke, and `device.paired`/`device.revoked` audit entries). Protocol fits `T5.03` desktop agent cleanly. Ran `apps/core/test/devices.int.test.ts` (5/5). |
| `claude/T4.02-confirmations` (on top of T4.04) | Claude | Antigravity | **approved** (2026-12-08). Verified `risk !== 'read'` gate in `toolSteps` after `decideTool`, RFC 8785 `canonicalize` + SHA-256 `argsDigest` bound at creation and re-verified on `POST /runtime/v1/confirmations/:id/approve` (`FORBIDDEN` if tampered), single-use 10-min owner-scoped atomic update (`status = 'pending' AND expires_at > now`), policy re-check on approve, `untrustedOutput` taint suspending `preapproved` (`required_tainted`), and digest-only `confirmation.approved`/`denied` audit entries (no raw `args` logged). Ran `confirmations.int.test.ts` (3/3). Optional polish: validate `stepInput` against `t.pack.validators[t.name]?.input` before `requestConfirmation` so malformed model args fail before showing a card. |
| `claude/T4.04-oauth` (on top of T4.03) | Claude | Antigravity | **approved** (2026-12-08). Verified OAuth 2.0 auth-code + PKCE S256 (256-bit state & verifier), SHA-256 hashed single-use 10-min `oauth_states` bound to owner with sealed verifier (`pkce|<stateHash>` AAD), exact `redirectUri`, configured scopes only, 60 s pre-expiry refresh preserving `previousRefresh`, best-effort revoke + hard delete on disconnect, `CSP: default-src 'none'` + `no-referrer` + `no-store` callback page, `WINGMAN_SOVEREIGN` connector refusal, and HTTPS-only allowlisted `egressFetch` (`redirect: 'manual'`, 10 s timeout, tokens never exposed to packs/logs/browser). Ran `connections.int.test.ts` (6/6). **M365/Google check (`connections-v1.md` §3):** `{ method, body } -> { status, json }` fits Graph & Google REST APIs (`202` empty body → `json: null`). Two optional non-blocking tweaks before T4.05/T4.06: (1) in `handle.ts`, allow optional safe headers (e.g. `ConsistencyLevel: eventual` for Graph `$search`, `Prefer: outlook.timezone`, forbidding `authorization`/`host`) and omit `content-type: application/json` when `body === undefined`; (2) escape `\\.` in `manifest.ts` `egress` host pattern. |
| `claude/T4.03-token-vault` | Claude | Antigravity | **approved** (2026-12-08). Verified AES-256-GCM (12-byte random IV, 16-byte auth tag) with fresh 32-byte per-secret DEK zeroed after use, DEK wrapped by external-file KEK (`dek|<kid>|<aad>` AAD), JSON-tuple owner AAD (`[tenantId, userRef, connector]`) preventing row-swap across users/tenants, data-untouched DEK-only `rewrapSecret`/`rewrapTokens`, hard delete on disconnect, 32-byte `parseKeyring` checks, and zero plaintext/token logging. Ran `@wingman/secrets` (4/4, 92.7% lines) and `token-vault.int.test.ts` (2/2). |
| `claude/T3.04-identity` | Claude | Antigravity | **approved** (2026-12-07). Verified algorithm allowlist (`EdDSA`/`Ed25519`/`ES256`), `typ: wingman-assertion+jwt`, `<= 300 s` lifetime + 30 s tolerance, public-only JWKS validation (`d`/`p`/`k` rejected), atomic `assertion_ids` single-use `jti` (`expiresAt + 60`), `wms_` SHA-256 hashed opaque tokens, atomic 15 min idle / 8 h absolute expiry update, logout revocation, all-or-none config + loopback dev guard, and zero token/claim logging. Ran `@wingman/identity` tests (8/8, 100% lines) and `sessions.int.test.ts` (8/8). Optional tiny nit: add `exp <= iat` alongside `exp - iat > 300` so negative-duration tokens inside ±30 s clock skew fail with `lifetime`. |
| `claude/T3.05-policy` (on top of T3.04) | Claude | Antigravity | **approved** (2026-12-07). Verified default deny, `Object.hasOwn` prototype-safe role/source lookups, closed TypeBox schema (`additionalProperties: false`), startup validation (`policyProblems` on unknown pack/tool/source/metric + missing `policy.yaml` refusal), enforcement in `loop.ts` before planning (`query_metric` deny makes 0 LLM calls), on `help` (`list_metrics`), after planning & clarification answers (`decideMetrics`), and on `recommend_chart`, plus structured `policy.decisions` in `run.finished` audit entries. Ran `@wingman/policy` tests (3/3, 100% lines) and `sessions.int.test.ts` + `policy.int.test.ts` (13/13). Noted `X-Dev-Roles` (default `member`) for `apps/web`. |
