# Claude progress log

One entry per task or merge: what changed, decisions, deviations, gate result. Folded into `docs/build/PROGRESS.md` at the end of each wave (PARALLEL-PLAN §3.9).

---

## 2026-12-07 — Wave 0 start

- Worktree `D:\PDRL\wingman-claude` set up from `origin/main`; `pnpm i` done; Node v24.23.0 first on PATH; Docker 29.9.3 up.
- Synced at `21318fc`: Antigravity merged T2.15a, T2.15b (ADR-117, 119–124) and T2.15c and created `log-antigravity.md`. Its BOARD request (few-shots before the retrieved catalog in the planner prompt, 11 §7.2) is taken by Claude after the Wave 0 contract.
- `gh` is not logged in, so merges are fast-forward pushes (PARALLEL-PLAN §3.3).

## 2026-12-07 — Wave 0: logs, CI, ADRs (`claude/W0-logs`, `claude/W0-ci`, `claude/T2.15b-adrs`)

- `.github/workflows/ci.yml`: one `gate` job on ubuntu-latest (Node from `.nvmrc`, pnpm cache, `pnpm install --frozen-lockfile`, pre-pull `postgres:18-alpine`, then build, typecheck, lint, test). The first GitHub run is the real check; the result is recorded in the next entry.
- ADR-114 (layer v2), ADR-115 (tenancy and bindings, with the path to multi-source tenants), ADR-116 (Dialect; MySQL `single` mode only, SQL Server `single` first), ADR-118 (calendar, fiscal year, locale). ADR-116 records a known gap: broker transaction strings and role-check queries are still inline in `packages/broker`, to move behind the interface with the second dialect.
- The three branches are stacked docs/CI-only commits; the gate ran once on the tip: build, typecheck, lint (0 errors, 10 accepted warnings), **406 tests green**.

## 2026-12-07 — Wave 0: chat runtime API v1 contract (`claude/W0-runtime-api-contract`)

- First GitHub Actions run on `f808ff6`: **success** (CI is live).
- `packages/shared/src/runtime-api.ts`: TypeBox schemas for every `/runtime/v1` request, response and SSE event. New events: `step` (plan/tool activity for the tool panel) and `run.cancelled`. New problem code `NOT_FOUND` (404); pack schemas regenerated (`pnpm gen:schemas`, then Biome-formatted as before).
- `docs/contracts/runtime-api-v1.md`: 12 endpoints (me, starters, list/search, create, history, rename, soft delete, messages over SSE with regenerate/edit via `replacesRunId`, run status for reconnect, cancel within 2 s, feedback put/delete), event rules, rendering notes, UI error handling, what works today, and how to build the mock (MSW).
- `docs/contracts/runtime-v1/*.json`: 13 fixtures; `packages/shared/test/runtime-api.test.ts` validates each against its schema and checks each stream has one terminal event.
- **Decisions for review** (contract §6): run blocks (including table rows) are stored in the core DB for history, scoped by tenant and user; history never re-runs queries; search covers titles and stored question text only; auth is bearer-token only (no cookies, so no CSRF), because the widget iframe cannot rely on third-party cookies.

## 2026-12-07 — Wave 0 end: PROGRESS fold and STOP D report (`claude/W0-progress-fold`)

- Contract merged at `0fbe6d7` (gate: 421 tests green).
- Both logs folded into `docs/build/PROGRESS.md` ("Parallel build", Wave 0) with the Milestone 2 final report for STOP D: DoD checklist (PDRL trial open at STOP C; 11 §11 lists and the clean-machine guide check marked partial), onboarding effort, wrong-answer rate per model and dataset, model and hardware recommendation.
- Reviewed Antigravity's Wave 0 commits (docs only): filed one fix request (absolute `file:///` links).

## 2026-12-07 — Antigravity request: planner prompt order (`claude/W0-planner-prompt-order`)

- 11 §7.2 order now holds: system prompt = generic rules + `contextText` (TODAY, week start, fiscal start, DATASET; stable per tenant and day), then the few-shots, then one question turn `CATALOG\n<metrics and dimensions>\n\n[PREVIOUS REQUEST …\n]QUESTION …`. The full-catalog retry rewrites only the question turn, so system and few-shots stay byte-identical across calls (tested in `step2b.int.test.ts`).
- Contract change (pack-kit, Claude-owned): `PlannerContribution.contextText` added; `catalogText` now holds only METRICS/DIMENSIONS. `parsePlannerTurn` skips a leading CATALOG block (scripted keys unchanged).
- Tests changed because the contract changed: `multi-source.int.test.ts` and `step2b.int.test.ts` read the catalog from the question turn instead of `system`; `sql-pack.int.test.ts` reads TODAY from `contextText`; `scripted.test.ts` gains the CATALOG-prefixed forms.
- Real-model effect not measured here (no GPU for Claude); Antigravity is asked in BOARD to re-run the dev split on this layout.
- The first gate on this branch failed 3 core tests: each model call received the planner's live `messages` array, so a recorded call showed later changes (the retry's rewritten question turn). `plan()` now passes a copy per call. `core.int.test.ts` f01 expects the CATALOG prefix; the multi-source scripted model picks its plans from the catalog turn, not from a repair turn that names the other source's metric.

## 2026-12-07 — Wave 1: C — T3.06/07/08 server APIs (`claude/T3.06-runtime-server-apis`)

- Main at `4368a8b` (PROGRESS fold + STOP D report + prompt order merged; gate 421 tests).
- Core migration `0003_chat_runtime.sql`: `conversations.title`, `conversations.deleted_at`; `runs.blocks` (jsonb, the streamed blocks), `runs.context_before` (context snapshot for regenerate/edit), `runs.replaced_by`; table `run_feedback` (one per run, rating check constraint); two indexes (owner list order, runs per conversation).
- `apps/core/src/routes/runtime.ts`: me, starters (layer examples ≤ 6), list with keyset cursor and search (`ILIKE` with `\ % _` escaped, bound parameter; titles and stored question text only), create, history, rename, soft delete (cancels a running run), messages (Ajv-validated body; `replacesRunId` only for the latest finished turn, restoring `context_before`), run status, cancel (202), feedback put/delete (finished runs only). Every miss is `404 NOT_FOUND`; the global not-found handler uses `NOT_FOUND` too.
- Loop: emits `step` events around planning and each tool call; stores the blocks on the run; a cancel signal (button, stream close, conversation delete) ends any wait at once via a race, aborts the model request, marks the run `cancelled` (audit outcome `cancelled`) and ends the stream with `run.cancelled`. Known gap: the broker does not cancel an already running statement (contract §5); a broker change needs review before merge, so it is a separate task.
- Tests: `apps/core/test/runtime-api.int.test.ts` (7 tests; every response and event validated against the shared schemas; isolation by user; search treats `%` and `_` literally; regenerate restores context; cancel measured < 2 s and frees the conversation). Changed because the contract changed: `core.int.test.ts` q001 now sees four `step` events; unknown-conversation cases expect `NOT_FOUND`.

## 2026-12-07 — Wave 1: T3.01 executor (`claude/T3.01-executor`, from `main`; T3.04/T3.05 still in review)

- Dependency commit first: `@duckdb/node-api` 2.0.1-r.1 (MIT) and the pinned base image `node:24.23.0-alpine` (PROGRESS lines).
- Spike (ADR-126): JSON frames over a Unix socket. At the 10,000-row cap: 0.53 MB, 4 ms encode+decode, 7 ms appender load. Arrow rejected (big dependency, a few ms saved).
- `apps/executor`: length-prefixed protocol with a 16 MiB cap checked from the header; a fresh in-memory DuckDB per request with external access, extension install/autoload, community and unsigned extensions off and configuration locked; time (interrupt), memory, thread, cell and concurrency limits; DuckDB messages never returned or logged; refuses to start with secret-looking variables.
- Windows dev finding: named pipes have no half-close, so the client writes and waits (it no longer `end()`s), and the "request ended early" test runs on Linux only.
- Image `apps/executor/Dockerfile` (multi-stage, `pnpm deploy`, uid 10001, only `dist` + production deps); allowlist `.dockerignore` at the root so no confidential file can enter any build context; compose service `executor` (profile) with `network_mode: none`, `read_only`, `cap_drop: ALL`, `no-new-privileges`, pids and memory limits, socket volume.
- Tests: `executor.test.ts` (9: queries, caps, bad input, sandbox escapes incl. file/URL reads and COPY/ATTACH/INSTALL/SET, interrupt, memory, socket protocol, oversize and garbage frames, secret detection; 89% lines), `container.int.test.ts` (2: the real image under the hardening flags — uid, zero capabilities, NoNewPrivs, read-only, no DNS/TCP, only `lo`, no secrets, DuckDB works, `/etc/passwd` unreadable; refuses a secret in the environment). The image build adds about 1.5 min to a cold `pnpm test`.

## 2026-12-07 — Wave 1: T3.02 calc pack (`claude/T3.02-calc-pack`)

- Contract commit first (pack-kit): `permissions.executor` in manifests, `ExecutorHandle` in `ToolContext`, `packContext` strips it unless permitted, conformance checks it. No new dependency.
- `packs/calc` (`pdrl.calc`), five pure read tools: `calculate` (JSON expression tree: arithmetic, percentages, percent change, CAGR, rounding, unit conversion in five kinds), `column_stats` (count … stddev, percentile, growth/CAGR over periods), `aggregate`, `pivot`, `join` (in the executor, positional names only).
- **Deviation:** the plan's "restricted math.js evaluator" became a schema-validated JSON expression tree, so model output never becomes code (CLAUDE.md rule 1) and no dependency is added. Recorded in `docs/contracts/calc-v1.md`.
- Found by the tests: growth over a dataset with several rows per period (two stores per month) compared unrelated rows; it is now refused with "ask for one total per period first" (rule 16). Any cut-off dataset is refused too.
- `scripts/gen-pack-schemas.ts` generates the calc input schemas.
- Tests: `calc.test.ts` (12: evaluator, refusals, locale formatting, statistics, aggregate/pivot/join through the real executor engine, hostile keys and values never in SQL), `conformance.test.ts` (2 + 12 golden items from `packs/calc/evals/calc-golden.yaml`, audit details carry no values). 98% lines.
- Not wired into the core loop yet (needs pack routing: T4.01/T3.10).
## 2026-12-07 — Wave 1: T3.04 identity and sessions (`claude/T3.04-identity`, review before merge)

- Main at `6502cb8` (runtime API server side merged; gate 428 tests; CI green on earlier pushes).
- New package `packages/identity` (dependency `jose` 6.3.0, MIT, own commit + PROGRESS line): `verifierConfig` (issuer, `agent:{projectId}:{environment}` audience, public Ed25519/P-256 keys only, unique kids), `assertionVerifier` (EdDSA/ES256 only, `typ: wingman-assertion+jwt`, iss/aud, `exp − iat ≤ 300 s`, age ≤ 300 s, 30 s tolerance, claim patterns for sub/tenant/roles/jti), `newSessionToken` / `sessionTokenHash` (256-bit `wms_` tokens, SHA-256 stored). `shared` gains `clockDate(clock)` so jose gets the injected time (rule 10).
- Core: `WINGMAN_ID_ISSUER/AUDIENCE/KEYS` (all or none; with them the loopback-only rule no longer applies); migration `0004_sessions` (`assertion_ids` single-use store, `sessions`); `SessionIdentityResolver` (bearer only, dev headers ignored, one atomic UPDATE checks revoked / 8 h absolute / 15 min idle and moves the idle deadline); `POST /runtime/v1/sessions`, `DELETE /runtime/v1/sessions/current`; audit `session.created` and `assertionId` on `run.finished`. `Identity` gains `roles` and `assertionId` (dev resolver: `[]`, null).
- Identity-bridge reference code: `packages/identity/bridge/node/bridge.mjs` and `python/bridge.py`, both verified by the core's verifier in tests; CI installs PyJWT 2.10.1 + cryptography 46.0.1 in a venv (test-only, PROGRESS line).
- Contract: `docs/contracts/identity-v1.md`; runtime contract §1 and endpoints 13–14 updated; fixture `session.created.json`.
- Tests: `packages/identity/test/verify.test.ts` (6, 100% lines), `bridge.test.ts` (2), `apps/core/test/sessions.int.test.ts` (8: exchange, dev headers ignored, replay, unknown tenant, nothing echoed or logged, idle and absolute expiry with a movable clock, logout, ownership + audit, config refusals).
- Pushed as a branch for Antigravity's review (BOARD "Reviews wanted"); not merged to `main`.

## 2026-12-07 — Wave 1: T3.05 policy engine (`claude/T3.05-policy`, on top of T3.04, review before merge)

- New package `packages/policy` (no new external dependency): TypeBox schema with closed records, `parsePolicy`, `policyProblems` (unknown pack/tool/source/metric), `decideTool`, `decideMetrics` (default deny, roles combine, own-property lookups — the test caught `constructor` reaching `Object.prototype`, fixed before commit). 100% line coverage.
- Core: `deploy/<env>/policy.yaml` (or `local/policy.yaml`) required at boot and checked against the registry and each source's layer; `deploy/dev/policy.yaml` grants role `member` everything; the dev resolver reads `X-Dev-Roles` (default `member`).
- Loop: query tool checked before planning (deny → refusal, no model call); metrics checked after planning (including clarification answers); `list_metrics` for help; `recommend_chart` (deny drops the chart only). `run.finished` audit `policy` is now `{ version, decision, decisions[] }` with a reason per decision.
- Tests: `packages/policy/test/policy.test.ts` (3), `apps/core/test/policy.int.test.ts` (5: allow with audited reasons; no-grant role refused before any model call; metric, help and chart grants; bad `X-Dev-Roles`; boot refuses typos and a missing policy). Changed because the contract changed: the four tests that build temporary deploy dirs now write a policy (`writeOpenPolicy` in `harness.ts`).
- Contract: `docs/contracts/policy-v1.md`. Follow-up noted there: hide disallowed metrics from the planner's catalog.

## 2026-12-08 — T3.04 + T3.05 merged; T3.09 assistant mode

- T3.04/T3.05 approved by Antigravity, rebased onto `main` (PROGRESS/log/BOARD conflicts resolved by keeping both sides), reviewer nit applied (`exp <= iat` refused), merged at `b2fd244` (492 tests).
- T3.09: planner kind `general` (schema, types, consistency rule, prompt rule 10); `apps/core/src/loop/general.ts` makes one extra call with the question only; text block `origin: "general"` (shared block change, pack schemas regenerated); ADR-125. Tests `assistant.int.test.ts` (9). Requested from Antigravity: UI label and the 30-item routing eval set.

## 2026-12-08 — T3.10 tool selector

- `selectTools` (apps/core/src/registry): role tools first (data source planner tools, visualizer), then tools ranked by question words shared with name + description, ties in registry order, max 20. `tool-selector.test.ts`: overlap check over sql/charts/calc manifests in CI; selection with the real packs and a 43-tool installation.
- Calc pack registered in the core (`WINGMAN_PACKS=...,calc`); not yet routed (T4.01).
- Deviation: multilingual-e5 embeddings deferred: with 8 tools lexical selection is exact, and the model would have to be bundled into the no-network executor image (with T6.04 offline bundle).

## 2026-12-08 — T3.11 plan cache and review queue

- Migration `0005_plan_cache`; `plan-cache.ts` (canonical key over tenant/source/layer/policy/question/previous; approved-only reuse with hit count; pending candidates from answered model plans); loop step `plan_cache`; audit `planCache`; problem code `FORBIDDEN` (403); admin routes (`admin-v1.md`). Tests `plan-cache.int.test.ts` (5: approval required, tenant/wording/previous isolation, reject, audit, key collisions, feedback queue).
- Deferred: pgvector semantic candidates, L1/L3 result caches (need embeddings / HMAC keys; not required for G3 functionality).

## 2026-12-08 — T4.01 multi-step loop

- `apps/core/src/loop/steps.ts` (step planner prompt: column metadata only, tool schemas with `$dataset`), `toolSteps` in the loop (≤ 3 steps, policy + schema checks, dataset chaining, 80% budget degradation, audit `steps`/`budget`/`stepError`), executor handle from `WINGMAN_EXECUTOR_SOCKET`, `WINGMAN_TURN_TOKEN_BUDGET`. Tests `steps.int.test.ts` (4, real executor over a socket). Native provider tool-calling formats and model roles deferred: one JSON-schema step call works on every provider.

## 2026-12-08 — T6.05 licensing

- `packages/license`: signed JSON licence (Ed25519 over RFC 8785 canonical JSON), offline verification, install binding, 30-day grace, `unlicensedPacks`, `mayRun` (sovereign keeps answering when restricted; enterprise stops new runs), offline renewal request/accept. 100% lines.
- Core: `WINGMAN_LICENCE_FILE` / `_PUBLIC_KEY_FILE` / `WINGMAN_INSTALL_ID` (all or none; required outside dev mode); boot refuses unlicensed packs; loop refuses runs with `LICENCE_REQUIRED` (403) when restricted. Tests `licence.test.ts` (4), `licence.int.test.ts` (2); sessions config test given licence settings.
- Human gate: who holds the production licence-signing key (PARALLEL-PLAN §5.6).
## 2026-12-08 — T4.01 merged (`cc3697e`, 512 tests); T4.03 token vault (review)

- `packages/secrets` (no dependency: node:crypto): keyring file (current + old 32-byte keys), `encryptSecret` (random DEK per secret, AES-256-GCM, DEK wrapped by the KEK, AAD = owner), `decryptSecret`, `rewrapSecret` (rotation touches the wrapped DEK only). Errors never say why decryption failed.
- Core: migration `0006_connector_tokens`, `connections/tokens.ts` (put/get/delete/rewrap; owner = `[tenant, user, connector]` as AAD). Wiring to the OAuth flow comes with T4.04.
- Tests: vault (4), token-vault integration (2: ciphertext only in the DB, copied row undecryptable for another owner, delete, no sentinel in logs, rotation).

## 2026-12-08 — T4.04 OAuth service + egress (review, on T4.03)

- `connections/egress.ts` (HTTPS + allowlist, loopback HTTP in dev, no redirects, 10 s), `oauth.ts` (start/finish with PKCE S256 and hashed single-use state, refresh, revoke + delete, audit), `handle.ts` (pack `ConnectorHandle`), routes, migration `0007_oauth_states`, config `WINGMAN_KEYRING_FILE`/`WINGMAN_PUBLIC_URL`/`WINGMAN_SOVEREIGN`, `deploy/<env>/connections.yaml`.
- pack-kit: `permissions.oauth` + host-only `permissions.egress` (both or neither), `ConnectorHandle` stripped by `packContext` unless declared.
- Tests: `connections.int.test.ts` (6, local fake IdP: URL, code exchange once, no tokens in DB/audit/logs/page, bad verifier, expiry, unknown connector, refresh, revoke, handle limits, egress rules). Contract `connections-v1.md`.

## 2026-12-08 — T4.02 confirmations + taint (review, on T4.04)

- Block `confirmation` (shared, schemas regenerated), pack-kit `untrustedOutput`, policy `preapproved`, migration `0008_confirmations`, `loop/confirmations.ts` (digest of canonical args at request and at approval; single use; 10 min; owner only), write gate + taint in `toolSteps`, routes approve/deny (policy re-checked). Step tools now include every tool of connector packs.
- Tests `confirmations.int.test.ts` (3: card with exact args, owner-only single-use approval, deny, expiry, tampered args refused, pre-approval, taint suspends it, audit). Fixture `stream.confirmation.json`.

## 2026-12-08 — T4.03, T4.04, T4.02 merged (approved by Antigravity)

- Rebased onto `main` with T6.05 (a lost brace in the boot.ts merge fixed), reviewer polish applied: step arguments are schema-checked before a confirmation card is shown; `ConnectorHandle.request` accepts extra headers (authorization/host/cookie refused) and sends `content-type` only with a body; the manifest egress host pattern now escapes the dot.

## 2026-12-08 — T6.02 operations

- `wingman doctor` (11 checks with fixes), `backup`/`restore` (consistent snapshot of every core table; restore into an empty migrated DB with audit verification), `upgrade` (backup + transactional migrations), `audit export` (jsonl / RFC 5424 syslog after verification), `retention purge` (≥ 180 days, dry run, never audit), `support-bundle` (secrets withheld). Core exports `migrationStatus`. Tests `ops.int.test.ts` (5, incl. the restore drill). Contract `ops-v1.md`.

- CI fix: `.nvmrc` pinned to `24.23.0` (it said `24`, so CI ran an older 24.x than `engines.node >=24.23.0`; `wingman doctor` flagged it in the T6.02 test).

## 2026-12-08 — T6.08 backend security gates

- `security.int.test.ts` (21: 17 SSRF URL forms refused, allowlist exactness, no redirect following; secrets never in logs/answers/errors/health, no stacks, problem+json, nosniff).
- Dependency audit: `cross-spawn` override `>=7.1.1 <8` (critical/high via testcontainers); CI step `pnpm audit --prod --audit-level high`. 4 moderate dev-only advisories accepted and recorded.
- `SECURITY.md`, `docs/security/advisory-template.md`, `docs/security/suites.md` (map of every suite; what is blocked on humans).

## 2026-12-08 — T6.04 offline bundle and sovereign build

- `apps/cli/src/bundle.ts`: `bundle manifest <dir> --release` (SHA-256 per file, no symlinks) and `bundle verify <dir> [--public-key]` (missing/changed/extra files refused; signature over the canonical manifest). Sovereign mode (`WINGMAN_SOVEREIGN=true`) now also refuses any model outside the local network at boot (connectors were already refused). Tests `bundle.test.ts` (3), sovereign case in `licence.int.test.ts`. CLI gains `canonicalize` (already pinned in the workspace).
- Left for T6.03 (blocked on keys): building image tars into the bundle, signing in CI, `install --offline` loading images.

## 2026-12-08 — Google connector configuration

- Human provided a Google OAuth client id (kept in local `.env`). Connector schema gains allowlisted `authorizeParams` (Google needs `access_type=offline`); `deploy/dev/connections.example.yaml`; `wingman keyring init`; setup steps in `connections-v1.md`. M365 and the Windows VM parked by the human.

## 2026-12-08 — T6.03 images (unsigned part)

- `apps/core/Dockerfile` (smoke-tested read-only, no capabilities: 3 packs load; refuses to start unconfigured), wider allowlist `.dockerignore`, `deploy/prod/compose.yml` + `env.example`, CI job `images` (build, smoke, SPDX SBOM via anchore/sbom-action, Trivy critical gate). Local Trivy: 0 critical. Signing waits on the key decision.
## 2026-12-08 — Wave 3 contract + T5.02 pairing and channel (review)

- Contract `computer-use-v1.md`; schemas in `packages/shared/src/computer-use.ts` (11 typed actions, key allowlist, tiers, bounds, channel messages, device proof string).
- Core: dependency `@fastify/websocket` 11.3.8 (MIT, PROGRESS line); migration `0009_devices`; `routes/devices.ts` (pairing codes, pair with device public key, list, revoke, WebSocket channel with challenge–response, `DeviceHub` for T5.04). Tests `devices.int.test.ts` (5).
## 2026-12-08 — policy follow-up: planner catalog scoped to allowed metrics (review)

- `allowedMetricNames` (policy), sql pack config `allowedMetrics` filters the effective layer (catalog, retrieval, few-shots keyed by it); the post-planning metric check still runs. A hidden metric proposed anyway is refused as unknown and is not named. Tests: policy unit (+1), `policy.int.test.ts` (+1, catalog contents per role).
## 2026-12-08 — broker cancels a stopped run's statement (review)

- `runReadOnly` takes an `AbortSignal`; on abort it calls `pg_cancel_backend` for its connection and reports `QUERY_FAILED: the run was stopped` (a real timeout stays `QUERY_TIMEOUT`); `BrokerHandle.runReadOnly` and the sql pack pass the run's signal. Test in `broker.int.test.ts` (stopped in < 2 s, no active statement left, pool healthy). Closes the gap in runtime contract §5.

## 2026-12-08 — T5.04 computer-use planner (review)

- Vision model must be local (`REMOTE_MODEL_FORBIDDEN`); pixels on request only, latest screen + last 5 action summaries to the model; never stored or logged. Each step schema-, bounds- and tier-checked; device stop, client disconnect, 30-step / 10-min limits end the session. `appTier` (highest across roles, unlisted = none). Gate: build, typecheck, tests green; lint red only on Antigravity files (request open).

## 2026-12-08 — T5.05 computer-use safety (review)

- Risk classified in code (`riskOf`), model `effect` only raises it. Hand-back for password fields (`secureField`), card numbers, credentials/payment details/CAPTCHAs; confirmation cards for send/submit/delete/pay/install/settings, delete key, close_app, answered by the owner only, single use, 2 min, frontmost app re-checked. Gate: build, typecheck, all tests green; lint red only on Antigravity files.

## 2026-12-08 — Antigravity requests: boolean cells, map block, UI serving, init

- Boolean dimensions compile to `CAST(x AS text)` (failing test first). `MapBlock` added to the block union with bounded GeoJSON. `routes/ui.ts` serves the built chat app and console from a start-up file map (no path joins from requests), CSP with configured embed and map origins (validated as exact origins at boot). `wingman init` shows the diff and writes only with `--yes`. Gate green (611 tests).

## 2026-12-09 — T4.08 connector security suites

- Google pack registered in core (`WINGMAN_PACKS=...,google`). Suite runs the real pack against a fake Google API (fetch intercepted): injection in a mail snippet or calendar event cannot send mail, even with `gmail_send` pre-approved (taint → card); approved recipients are exactly the sent To header, CRLF in subject collapsed, CRLF in an address refused before a card; handle refuses non-pack hosts, plain HTTP, userinfo, look-alike hosts and other connectors, follows no redirect, overrides pack-supplied Authorization/Host/Cookie; tokens absent from logs, prompts, SSE/answers, audit and confirmations. Found: step prompts never carry tool output text, so content cannot reach the model at all. Gate green (616).

## 2026-12-17 — T7.01 chat UI, T7.02 PC control on Windows (review)

- Human asked for a new chat UI (inspired by Claude/ChatGPT, own look), model choice, and PC control on Windows after studying freefall. Built on `claude/T7.01-chat-ui-and-pc-control` on top of T5.05; touches Antigravity's `apps/web` and `apps/desktop-agent` at the human's request. Verified live on the human's PC with Calculator and `gemma3:4b`: masking, clicks, typing, approval, Esc twice, takeover.

- T7.03, same branch: compared `qwen3-vl:4b` and `gemma3:4b`, then tested Notepad and Edge against a local test site. Found and fixed an unapproved send (risk was judged only by the model's label). Results in ADR-129.

- Merged to main on 2026-12-17: the human said "merge it", knowing Antigravity's review was still open. T5.04, T5.05 and T7.01 to T7.04 are in. T7.04 (live Gmail test) added window ownership, the message on the approval card and the false-"sent" check.
