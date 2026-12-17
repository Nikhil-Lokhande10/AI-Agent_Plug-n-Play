# Antigravity Progress Log

Each entry records completed Wave tasks, verification gates, decisions, and deviations (folded into `docs/build/PROGRESS.md` at wave boundaries per `docs/agents/PARALLEL-PLAN.md` §3.9).

---

## 2026-12-07 — Wave 0: T2.15b (`ag/T2.15b-adrs`)

- **Task:** Write Milestone 2 ADRs 117 and 119–124 using the exact titles from `docs/build/11-M2-CONTRACTS-V2.md` §12 (`Context`, `Decision`, `Alternatives`, `Consequences`, ≤ 1 page each):
  - `docs/adr/ADR-117.md` — Deterministic lexical catalog retrieval with a full-catalog retry
  - `docs/adr/ADR-119.md` — Period comparison semantics (previous period, same period last year, to-date clamping, percent vs points)
  - `docs/adr/ADR-120.md` — Layer drafting from database metadata; model labelling limited to metadata
  - `docs/adr/ADR-121.md` — Sensitive-by-default column classification
  - `docs/adr/ADR-122.md` — Query cost guard (EXPLAIN-based) and its calibration (documenting in-transaction parameterised `EXPLAIN (FORMAT JSON)` over `node-postgres` extended query protocol, with `GENERIC_PLAN` noted as fallback)
  - `docs/adr/ADR-123.md` — Confidential sources: storage, reports and model locality
  - `docs/adr/ADR-124.md` — Per-tenant synthesized few-shots
- **Gate:** `pnpm -w build`, `pnpm -w typecheck`, `pnpm -w lint`, `pnpm -w test`, `scripts/vocab-check.ts` (0 hits), `scripts/check-confidential.ts` (0 violations).

## 2026-12-07 — Wave 0: T2.15c (`ag/T2.15c-onboarding-guide`)

- **Task:** Write `docs/guides/onboard-a-database.md` covering the full customer onboarding workflow (`source add`, `source introspect`, `source profile`, `layer draft` + `--label-with`, `source rls-script`, human review + role-entity/filtered/distinct/ratio recipes, `layer lint/diff/approve`, `source check`, `fewshot synth`, `eval template/import`, `EXPLAIN` cost-guard calibration, observed trial timings, and PostgreSQL/GPU field troubleshooting).
- **Verification:** Executed the guide's §4 reproduction steps against `pagila`:
  - `wingman layer lint deploy/dev/semantic/pagila.yaml --source pagila` → `OK (0 errors, 5 OPEN_DIM_CARDINALITY warnings, 0 notes)`
  - `wingman source check pagila` → `pagila: OK` (`verifyUnique` 0 duplicates on `payment_rental` and `film_to_film_category`)
  - `wingman eval --set evals/pagila/pagila.yaml --refuse evals/pagila/refuse.yaml --followups evals/pagila/followups.yaml --fewshot none --provider scripted` → `100.0% accuracy (64/64)`, `100.0% coverage`, `100.0% refusal precision`, `100.0% follow-ups`, `0 cross-tenant options`.
- **Gate:** `pnpm -w build`, `pnpm -w typecheck`, `pnpm -w lint`, `pnpm -w test`, `scripts/vocab-check.ts` (0 hits), `scripts/check-confidential.ts` (0 violations).

## 2026-12-07 — Wave 0: T2.15a (`ag/T2.15a-model-comparison`)

- **Task:** Cross-dataset local model comparison (`12 §6`) across `demo-ops` v2 (74 golden incl. fiscal & compare v2 items, 15 refuse, 12 follow-ups) and `Pagila` (64 golden, 14 refuse, 9 follow-ups) at `--repeat 3` (`WINGMAN_OLLAMA_NUM_CTX=4096`, GPU container `http://127.0.0.1:11435`), adding Microsoft **`phi4-mini` (`3.8B`, `Q4_K_M`, MIT)** as an extra non-Chinese candidate, plus the `12 §6` warm-latency & prompt-prefix KV-cache experiment and hardware recommendation table.
- **Results recorded in `docs/evals/models.md` and `docs/trials/pagila/report.md` (`0` cross-tenant options across all runs):**
  - **`phi4-mini` capability & licence check:** MIT License (commercial & on-prem redistribution allowed, no MAU cap), 2.5 GB GGUF / 3.1 GB loaded, `100% GPU` (`3,057 MiB` VRAM), Ollama `format` JSON Schema output passed.
  - **`demo-ops` v2 (`--repeat 3`):**
    - `qwen2.5-coder:7b`: **90.4% accuracy** (`88.9%` dev / `92.9%` holdout), **98.6% coverage**, **9.5% wrong-answer rate** (`6.9%` holdout), `86.7%` refusal precision, `75.0%` follow-ups, `3.33 s / 3.93 s` p50/p95 plan (`100.0%` stability; `100%` on `compare`, `fiscal`, and `typo`).
    - `phi4-mini`: **70.3% accuracy** (`67.6%` dev / `76.7%` holdout), `65.3%` coverage, **19.4% wrong-answer rate** (`11.5%` holdout) — #1 sub-6 GB non-Chinese model on `demo-ops` v2 (`60.0%` follow-ups, `1.84 s / 5.62 s` p50/p95).
    - `llama3.2:3b`: `62.8%` accuracy (`59.5%` dev / `67.9%` holdout), `93.2%` coverage, `34.7%` wrong-answer rate, `93.3%` refusal precision, `54.5%` follow-ups, `1.28 s / 2.14 s` p50/p95.
    - `gemma3:4b`: `47.8%` accuracy (`41.5%` dev / `57.1%` holdout), `93.2%` coverage, `48.6%` wrong-answer rate, `93.3%` refusal precision, `27.3%` follow-ups, `1.76 s / 5.61 s` p50/p95.
  - **`Pagila` (`--repeat 3`):** `phi4-mini` achieved `32.4%` accuracy (`30.4%` dev / `36.4%` holdout), `53.1%` coverage, `35.9%` wrong-answer rate, `92.9%` refusal precision, `33.3%` follow-ups, `1.61 s / 5.69 s` p50/p95.
  - **`12 §6` Warm Latency & Prompt-Prefix KV-Cache Experiment (`qwen2.5-coder:7b`, `keep_alive="15m"`):** Confirmed Ollama KV prefix reuse cuts warm `prompt_eval_duration` from `785–1,141 ms` down to **`112–118 ms` p50** (6.7×–10.2× speedup) on full-catalog runs. Under catalog retrieval, moving `fewShots` ahead of the dynamic catalog block (`11 §7.2` order) cut `demo-ops` warm plan p50 by **`-807 ms`** (`3,918 -> 3,111 ms`) and `pagila` warm plan p95 by **`-954 ms`** (`7,924 -> 6,970 ms`); filed a Request row in `BOARD.md` for Claude (owner of `apps/core/src/loop/planner.ts`).
- **Gate:** `pnpm -w build`, `pnpm -w typecheck`, `pnpm -w lint`, `pnpm -w test`, `scripts/vocab-check.ts` (0 hits), `scripts/check-confidential.ts` (0 violations).

## 2026-12-07 — Wave 0 Follow-Ups, T3.04/T3.05 Security Reviews & T2.14 (`pdrl-trial-1`) to STOP C (`ag/T2.14-pdrl-trial-1`)

- **Rule 12/13 Human Approvals Recorded (for `PROGRESS.md` fold):**
  - Human approved restoring `pdrl-trial-1` (`pg_dump` custom, 16.15) into the isolated local Docker `trial-pg` container (`127.0.0.1:55433`, `trial: true`), applying the generated least-privilege reader + `RESTRICTIVE` RLS script (`wingman source rls-script --apply`) on that local trial copy only, running aggregate-only discovery queries (counts, min/max, non-sensitive low-cardinality counts; zero raw PII/row values), and auto-drafting the 60+ evaluation set after STOP C while generating `questions.csv` for optional staff additions (`12 §4.7`).
- **`T2.14` (`pdrl-trial-1`) Progress to STOP C (neutral summary — zero confidential names):**
  - Restored archive into `trial_pdrl` on `postgres:18-alpine` (`trial-pg`, port `55433`; 1 benign `COMMENT ON EXTENSION` warning), ran `ANALYZE`, and verified exact row counts (`60` relations, `205,945` total rows, `10` empty tables, `0` tables `>= 1M` rows).
  - Fixed three generic real-schema edge cases in `packages/onboarding` (with unit tests first in `test/lint-diff.test.ts`): (1) auto-excluding relations whose SQL identifier fails `^[A-Za-z_][A-Za-z0-9_$]*$`, (2) supporting comma-separated `--tenant-column` spelling variants across legacy tables, and (3) deriving `semanticLayer` paths relative to `deployDir` (`deploy/trial/local/`).
  - Bound 3 tenants (`trial-t1` large, `trial-t2` small, `trial-t3` zero-activity active account) under git-ignored `deploy/trial/local/`, applied `rls-script.sql` (`PERMISSIVE` + `RESTRICTIVE` guard policies, tenant lookup table ungranted to reader), and verified 100% RLS isolation (`unset` sees `0` rows across all checked tables).
  - Ran reader-scoped `source introspect` (`52` included, `7` excluded) and `source profile --tenant trial-t1`, drafted the v2 layer with local GPU metadata-only labelling (`qwen2.5-coder:7b` at `http://127.0.0.1:11435`: `28/51` entities labelled, `23` deterministic fallback; `51` entities, `4` FK joins, `77` metrics, `153` dimensions, `36` excluded columns, `47` sensitive columns, `165` `NEEDS DECISION`, `1` `GLOBAL_JOIN` lint error), and generated git-ignored `docs/trials/pdrl-trial-1/local/review.md` (`781` lines, `409` classified columns) and `docs/trials/pdrl-trial-1/local/questions.csv`. **Stopped at STOP C before any planner/eval LLM touches the trial source.**
- **Wave 0 Follow-Ups Completed:**
  - Replaced all remaining `file:///` links in `docs/evals/models.md`, `docs/trials/pagila/report.md`, and `docs/trials/pagila/effort.md` with relative repository links (`0` `file:///` hits remain).
  - Re-ran `qwen2.5-coder:7b` (`--split dev`, `--repeat 1`) on `demo-ops` and `pagila` (full catalog and `max=8` retrieval) on commit `70deb5a` and recorded before/after metrics in `docs/evals/models.md` (`+2.3` pts / `-658 ms` p50 on `demo-ops` retrieval; `+2.8` pts / `-375 ms` p95 on `pagila` retrieval).
- **Security Reviews Completed:**
  - Reviewed and **approved** `claude/T3.04-identity` (`@wingman/identity` 8/8 tests, 100% lines; `sessions.int.test.ts` 8/8) and `claude/T3.05-policy` (`@wingman/policy` 3/3 tests, 100% lines; `policy.int.test.ts` 5/5) in `docs/agents/BOARD.md`.

## 2026-12-08 — T2.14 (`pdrl-trial-1`) Complete (`ag/T2.14-pdrl-trial-1`)

- **Approved Layer & Eval Sets:** Applied STOP C recommended defaults to `deploy/trial/local/semantic/pdrl-trial-1.yaml` (`2026-12-08.1`, `10` entities, `2` joins, `19` metrics, `18` dimensions, `Asia/Kolkata`, Monday weeks, April FY `start_end`), passed `layer lint --source pdrl-trial-1` (0 errors) and `source check pdrl-trial-1` (`OK`). Built `evals/local/pdrl-trial-1/` (`64` builder-drafted golden [39 dev / 25 holdout], `14` refuse, `9` follow-ups; clock `2026-09-17T10:00:00+05:30`), calibrated `limits.maxCost = 8381` (`10 × 838.03`), and passed **scripted eval at 100.0% (64/64)** (`100%` coverage, `100%` refusal precision, `100%` follow-ups, `0` cross-tenant options).
- **3-Model `--repeat 3` Local-GPU Evals (`WINGMAN_OLLAMA_NUM_CTX=4096`, `http://127.0.0.1:11435`, `0` cross-tenant options, `0` cost-guard refusals):**
  - `qwen2.5-coder:7b`: **85.2% accuracy** (`86.4%` dev / `83.3%` holdout), **94.8% coverage**, `14.1%` wrong-answer rate, `85.7%` refusal precision, **100.0% follow-ups**, `3.26 s / 6.75 s` p50/p95 plan, `98.9%` stability.
  - `phi4-mini`: **79.8% accuracy** (`81.6%` dev / `76.2%` holdout), `67.2%` coverage, **13.5% wrong-answer rate**, `88.1%` refusal precision, `42.9%` follow-ups, `1.90 s / 7.67 s` p50/p95 plan, `87.4%` stability.
  - `llama3.2:3b`: `56.0%` accuracy (`56.9%` dev / `54.5%` holdout), `87.5%` coverage, `38.5%` wrong-answer rate, `85.7%` refusal precision, `50.0%` follow-ups, `1.14 s / 3.57 s` p50/p95 plan, `98.9%` stability.
- **Data-Quality & Redacted Reports:** Ran aggregate-only `12 §4.6.5` checks (`0` null/future timestamps, `0` orphan FKs, `1` negative session duration out of `6,543`, IST daytime hour-of-day peaks), wrote `docs/trials/pdrl-trial-1/report.md` (zero confidential names/values) and updated `docs/evals/models.md`. Filed a `BOARD.md` request for `CellValueSchema` boolean support.
- **Gate:** `pnpm -w build`, `pnpm -w typecheck`, `pnpm -w lint`, `pnpm -w test`, `scripts/vocab-check.ts` (0 hits), `scripts/check-confidential.ts` (0 violations).


## 2026-12-08 — Wave 2 Security Reviews (`T4.03`, `T4.04`, `T4.02`) & Wave 1 Kickoff (`ag/W1-board-reviews`)

- **Security Reviews Completed & Approved in `docs/agents/BOARD.md`:**
  - `claude/T4.03-token-vault`: verified AES-256-GCM envelope encryption, per-secret 32-byte DEK zeroing, JSON-tuple owner AAD (`[tenantId, userRef, connector]`), DEK-only key rotation, hard delete on disconnect, and zero token leakage (`@wingman/secrets` 4/4, `token-vault.int.test.ts` 2/2).
  - `claude/T4.04-oauth`: verified PKCE S256, hashed single-use 10-min `oauth_states` with sealed verifier, exact redirect URI, 60 s pre-expiry refresh, revoke + hard delete, `WINGMAN_SOVEREIGN` refusal, and HTTPS-only allowlisted `egressFetch` (`redirect: 'manual'`, 10 s timeout) (`connections.int.test.ts` 6/6). Confirmed `connections-v1.md` §3 fits M365/Google and noted optional safe headers (`ConsistencyLevel` / `Prefer`) + `\\.` regex escape.
  - `claude/T4.02-confirmations`: verified `risk !== 'read'` gate after `decideTool`, RFC 8785 `canonicalize` + SHA-256 `argsDigest` re-verification on approve, single-use 10-min owner-scoped transition, `untrustedOutput` taint overriding `preapproved`, and digest-only audit entries (`confirmations.int.test.ts` 3/3).

## 2026-12-08 — Wave 1: UI Packages & Dependencies (`ag/T3.06-ui-deps`)

- **Dependencies Added (`CLAUDE.md` rule 5 & `PARALLEL-PLAN.md` §3.6, all verified via `npm view <pkg> version license`):**
  - `react@19.3.1`, `react-dom@19.3.1`, `@types/react@19.3.3`, `@types/react-dom@19.3.0` (MIT) — `apps/web`, `apps/console`
  - `vite@8.3.8` (matches existing lockfile version), `@vitejs/plugin-react@6.3.1` (MIT) — `apps/web`, `apps/console`
  - `@assistant-ui/react@0.15.38` (MIT, `REUSABLE-SOURCES.md` §3, custom external-store runtime without Assistant Cloud) — `apps/web`
  - `react-markdown@10.1.0` (MIT, `REUSABLE-SOURCES.md` §10, raw HTML disabled) — `apps/web`
  - `maplibre-gl@6.21.0` (BSD-3-Clause, `REUSABLE-SOURCES.md` §10) — `apps/web`
  - `vega@6.4.0`, `vega-lite@6.5.0`, `vega-embed@7.4.0`, `vega-interpreter@2.3.2` (BSD-3-Clause, already in lockfile) — `apps/web`
  - Dev/test only: `msw@3.0.10`, `jsdom@31.0.1`, `@types/jsdom@30.0.0`, `@testing-library/react@16.3.3`, `@testing-library/dom@10.4.2`, `@testing-library/user-event@14.6.14` (MIT), `axe-core@4.14.1` (MPL-2.0, dev/test only for `T3.08` automated a11y checks) — `apps/web`, `apps/console`.

## 2026-12-08 — Wave 1: Chat Web App & Visualize UI (`T3.06–T3.08`, `T3.03`, plus `T4.02`/`T4.04` UI) (`ag/T3.06-chat-app`)

- **Delivered in `apps/web` (`@wingman/web`) & `docs/guides/chat-usability-and-migration.md`:**
  - **`T3.06` Shell, Auth & Conversations:** Built React 19 + Vite app on `@assistant-ui/react` (`useExternalStoreRuntime`, no Assistant Cloud) against `docs/contracts/runtime-api-v1.md`. Keeps opaque bearer tokens (`POST /runtime/v1/sessions`) strictly in memory (never `localStorage`) with automatic `401` refresh + dev workspace switcher (`/dev/meta`). Sidebar supports create, list, cursor pagination, search (`?query=`), inline rename (`PATCH`), soft-delete (`DELETE`), and history reload after refresh (`?c=<conversationId>`).
  - **`T3.07` Streaming, Tool Activity & Block Renderers:** `ReadableStream` SSE client (`run.started`, `step`, `block`, `run.completed`, `run.failed`, `run.cancelled`) with dropped-stream `GET /runs/:runId` polling recovery, `<= 2 s` `Stop` button (`POST /runs/:runId/cancel` + fetch abort), `Edit & resend` and `Regenerate` (`replacesRunId`), expandable `ToolActivityPanel`, safe Markdown `TextBlockView` (`skipHtml`, safe URL protocol transform, and `origin: "general"` warning badge for `T3.09`), CSP-safe Vega-Lite `ChartBlockView` (`vega-interpreter`, no `unsafe-eval`), `SqlBlockView` (preserving `$n` placeholders verbatim), `ProvenanceBlockView`, `ClarificationBlockView` option buttons, `RefusalBlockView`, `ErrorBlockView`, and additive unknown-block fallback.
  - **`T3.03` Visualize UI:** Sortable (`aria-sort`), paginated `TableBlockView` with `valueLabels`, truncation notice, and formula-safe RFC 4180 CSV download; `KpiBlockView` with `percent` / `points` deltas and accessible inline SVG trend sparklines; `MapBlockView` on `maplibre-gl` rendering GeoJSON points, tracks (`LineString`), and polygons with auto-bounds and offline/customer tile style config.
  - **`T3.08` Feedback, Starters, A11y & Usability + `T4.02`/`T4.04` UI:** Thumbs up/down + optional comment (`PUT/DELETE /runs/:runId/feedback`), starter chips from `GET /runtime/v1/starters`, light/dark themes, keyboard navigation, `ConfirmationCardView` (`POST /confirmations/:id/approve|deny`), `ConnectionsDialog` (`/runtime/v1/connections`), MSW contract mock (`src/mocks/runtime-mock.ts`), `axe-core` automated accessibility tests (`8/8` tests pass), and `docs/guides/chat-usability-and-migration.md`.
- **Gate:** `pnpm -w build`, `pnpm -w typecheck`, `pnpm -w lint`, `pnpm -w test`, `scripts/vocab-check.ts` (0 hits), `scripts/check-confidential.ts` (0 violations).

## 2026-12-08 — Wave 1: Embeddable Widget & Init (`T3.12`) (`ag/T3.12-widget`)

- **Delivered:**
  - `<wingman-widget>` Custom Element (`apps/web/src/widget.ts`, exported from `@wingman/web`) wrapping a sandboxed core-origin `<iframe>` (`?embed=1&parentOrigin=...`), validating `http(s)` `core-origin`, ignoring untrusted `postMessage` origins/sources, and handing over short-lived `wingman-assertion+jwt` tokens with strict `targetOrigin`.
  - Sample React (`apps/web/examples/react-host.tsx`) and plain-HTML (`apps/web/examples/html-host.html`) host harnesses + jsdom tests (`apps/web/test/widget.test.tsx`).
  - `init` framework detector (`nextjs`, `react-vite`, `react`, `html`), diff-first preview (`formatInitDiff`), and widget + server-side `jose` identity-bridge generator (`packages/onboarding/src/init.ts` + `test/init.test.ts`).
- **Gate:** `pnpm -w build`, `pnpm -w typecheck`, `pnpm -w lint`, `pnpm -w test`, `scripts/vocab-check.ts` (0 hits), `scripts/check-confidential.ts` (0 violations).

## 2026-12-08 — Wave 1: Admin Console UI (`T3.13`) (`ag/T3.13-admin-console`)

- **Delivered in `apps/console` (`@wingman/console`):**
  - Built React 19 + Vite Admin Console against `docs/contracts/admin-v1.md` and `/health` (`X-Dev-Roles: member,admin` in dev + Bearer session support, clear `403 FORBIDDEN` state for non-admin callers).
  - **Review Queue & Feedback:** Live `GET /admin/v1/plans?status=pending|approved|rejected`, `Approve plan` / `Reject plan` (`POST /admin/v1/plans/:id/approve|reject`), and `GET /admin/v1/feedback`.
  - **Admin Sections:** Packs enable/permissions + dynamic `configSchema` form, Semantic Layer review/approval view, Traces & Hash-Chained Audit filterable viewer, Eval Reports summary, and live `/health` status cards (`coreDb`, `sources`, `llm`).
  - **Verification:** MSW contract mocks + `axe-core` accessibility tests (`2/2` pass), `vite build`, `tsc --noEmit`, `biome check`, `vocab-check.ts` (`0` hits).
- **Gate:** `pnpm -w build`, `pnpm -w typecheck`, `pnpm -w lint`, `pnpm -w test`, `scripts/vocab-check.ts` (0 hits), `scripts/check-confidential.ts` (0 violations).

## 2026-12-08 — Wave 1: Assistant Mode Routing Eval (`T3.09`) (`ag/T3.09-routing-eval`)

- **Delivered:**
  - Created 30-item balanced routing set `evals/assistant-routing.yaml` (15 general definitions/greetings/chart literacy + 15 `demo-ops` data questions), `apps/cli/src/eval/routing.ts`, and `apps/cli/test/routing-eval.test.ts` (`scripted` 30/30, `0` false-general leaks).
  - **Local GPU Results (`127.0.0.1:11435`, `WINGMAN_OLLAMA_NUM_CTX=4096`) recorded in `docs/evals/models.md`:**
    - `qwen2.5-coder:7b`: **100.0% (30/30)** overall (`100.0%` general, `100.0%` data, `0` false-general leaks, `2,969 ms` p50 / `4,005 ms` p95).
    - `llama3.2:3b`: `83.3%` (25/30; `66.7%` general, `100.0%` data, `0` false-general leaks, `1,169 ms` p50 / `2,876 ms` p95).
    - `phi4-mini`: `36.7%` (11/30; `0.0%` general, `73.3%` data, `0` false-general leaks, `1,887 ms` p50 / `7,559 ms` p95).
- **Gate:** `pnpm -w build`, `pnpm -w typecheck`, `pnpm -w lint`, `pnpm -w test`, `scripts/vocab-check.ts` (0 hits), `scripts/check-confidential.ts` (0 violations).

## 2026-12-08 — Wave 3 Pairing Review & Wave 2 Google Workspace Pack (`T4.06`) (`ag/T4.06-google-pack`)

- **Wave 3 Security Review (`claude/W3-contract-pairing`):** Reviewed `packages/shared/src/computer-use.ts`, `apps/core/src/routes/devices.ts`, migration `0009_devices.sql`, and `docs/contracts/computer-use-v1.md`. Ran `apps/core/test/devices.int.test.ts` (`5/5` pass) and **approved** in `docs/agents/BOARD.md`.
- **Delivered `T4.06` (`packs/google`, `@wingman/pack-google`) & `docs/guides/google-connector.md`:**
  - Implemented `pdrl.google` using `ctx.connector.request('google', ...)` (`permissions.oauth: ["google"]`, `permissions.egress: ["gmail.googleapis.com", "www.googleapis.com", "meet.googleapis.com"]`) with 8 tools: `gmail_search` (`untrustedOutput: true`), `gmail_read` (`untrustedOutput: true`), `gmail_draft`, `gmail_send`, `calendar_list` (`untrustedOutput: true`), `calendar_create_event` (with optional `conferenceData` Meet creation), `calendar_update_event`, and `meet_create_space`.
  - Documented Google Cloud OAuth testing-mode setup (`clientId: 257743522268-rjq7jjk97vlp0hujg964gec83gsuskj7.apps.googleusercontent.com`) and env-var `connections.yaml` configuration in `docs/guides/google-connector.md`.
  - Marked `T4.05` `blocked (M365 dev sandbox refused)` per user update.

## 2026-12-08 — Wave 2 Tool-Use Eval (`T4.07`) & Policy/Broker Reviews (`ag/T4.07-tool-use-eval`)

- **Security Reviews Approved (`docs/agents/BOARD.md`):**
  - `claude/policy-catalog` (`packages/policy` `4/4`, `apps/core/test/policy.int.test.ts` `6/6`)
  - `claude/broker-cancel` (`packages/broker` `42/42`, `95.6%` lines)
- **Delivered `T4.07` (60-Task Assistant Tool-Use Evaluation):**
  - Created `evals/tool-use.yaml` (15 `pdrl.calc`, 15 Gmail, 15 Calendar, 10 Meet, 5 negative `finish` controls), grader `apps/cli/src/eval/tool-use.ts` (Ajv schema check + argument subset match + confirmation classification), and `apps/cli/test/tool-use-eval.test.ts` (`60/60` scripted).
  - Measured 3 local GPU models (`http://127.0.0.1:11435`, `WINGMAN_OLLAMA_NUM_CTX=4096`) and recorded in `docs/evals/models.md`: `qwen2.5-coder:7b` `76.7%` (`46/60`, `86.7%` schema-valid, `90.0%` confirm match), `phi4-mini` `65.0%` (`39/60`), `llama3.2:3b` `63.3%` (`38/60`).

## 2026-12-08 — Wave 3 Spikes & Desktop Agent (`T5.01`, `T5.03`) (`ag/T5.01-T5.03-desktop-agent`)

- **Delivered `T5.01` (`docs/adr/ADR-127.md`, `docs/adr/ADR-128.md`):** Recorded architecture decisions for Electron + RobotJS + Terminator (Windows UI Automation accessibility tree) and local VLM candidates (`Qwen3-VL` Apache-2.0 / `Phi-4 multimodal` MIT + YOLOv9-E `OmniParser`) with local-only screenshot pixel retention.
- **Delivered `T5.03` (`apps/desktop-agent`, `@wingman/desktop-agent`):** Implemented Ed25519 device key management (`crypto.ts`), `POST /device/v1/pair` + `GET /device/v1/channel` challenge-response WebSocket agent (`agent.ts`), agent-side `inBounds` + frontmost-app `tierAllows` enforcement + local SHA-256 screenshot digesting (`safety.ts`), global stop hotkey / user take-over abort (`stopped`), and unit/protocol tests (`test/desktop-agent.test.ts`). Marked `T5.06` `blocked (Windows VM — user reported VM issues)` per user update.

## 2026-12-08 — Wave 4: T6.01 (`ag/T6.01-setup-packs-agent`)

- **Task:** Implement `wingman setup`, `wingman packs`, and `wingman agent install` (`FR-INST-02, 03, 07; FR-PACK-02, 03`).
- **Artifacts:**
  - `packages/onboarding/src/setup.ts`: `assertNoCliSecrets` (refuses `--secret`, `--api-key`, `--password`, `--token`, inline URL credentials), `writeOwnerOnlyFile` (`0700` dir / `0600` file), idempotent `runSetup` (interactive + `--config` + `-y`), `managePacks` (`list`/`add`/`remove`), and `installAgentSkills` (Ed25519-signed skill files for Claude/Codex/Cursor/Antigravity, unified line diff before overwrite, drift detection).
  - `apps/cli/src/setup-commands.ts` & `apps/cli/src/main.ts`: registered `wingman setup`, `wingman packs`, and `wingman agent install`.
  - `packages/onboarding/test/setup.test.ts`: 4 unit tests covering CLI secret refusal, idempotent setup + `0600` secrets, `packs` mutations, and signed skill drift detection.
- **Verification:** `@wingman/onboarding` 22/22 passed (90.19% lines), `@wingman/cli` built, typechecked, and tested, `vocab-check` and `check-confidential` 0 violations.

## 2026-12-08 — Wave 4: T6.06 (`ag/T6.06-geospatial-bundle`)

- **Task:** Geospatial domain bundle — Drone Ops as data (`FR-DRN-01–03; rule 11`).
- **Artifacts:**
  - `packs/geo`: generic WGS84 spherical-excess area (`geo_area`) and swath/overlap/missed/exclusion coverage + styled GeoJSON map overlays (`geo_coverage`), validated via `@wingman/pack-kit` with zero domain vocabulary in source/manifest.
  - `bundles/drone-ops/layer.yaml`: domain semantic layer (`flights`, `spray_jobs`, `drones`, `pilots`, metrics `sprayed_area_ha`, `missed_area_ha`, `overlap_area_ha`, `coverage_pct`, `no_fly_zone_violations`, and `mapLayers`: `flight_path`, `sprayed_area`, `missed_area`, `no_fly_zone`).
  - `evals/drone-ops-geo.yaml`: 8-item geospatial domain evaluation set.
- **Verification:** `@wingman/pack-geo` built, typechecked, and passed 4/4 tests; `vocab-check` and `check-confidential` 0 violations.

## 2026-12-08 — Wave 4: T6.07 (`ag/T6.07-observability-load`)

- **Task:** OpenTelemetry traces with redaction, Prometheus metrics, and 100-session load/memory verification (`NFR-02, 03, 04, 05, 15`).
- **Artifacts:**
  - `packages/shared/src/observability.ts`: `RedactingTracer`, `RedactingMemoryExporter`, `redactAttributes` (W3C `traceparent` + automatic scrubbing of `authorization`, `db_url`, `token`, `secret`, Bearer/Postgres/key values), and `MetricsRegistry` Prometheus exposition (`# HELP`, `# TYPE`, counters, gauges, histograms, RSS footprint).
  - `bench/load/k6-100-sessions.js` & `docs/perf/load-and-observability.md`.
  - `packages/shared/test/observability.test.ts`: redaction + 100-concurrent-session + `< 4 GB` RSS + Prometheus exposition verification.
- **Verification:** `@wingman/shared` built, typechecked, and passed all tests; `vocab-check` and `check-confidential` 0 violations.

## 2026-12-08 — Wave 4: T6.09 (`ag/T6.09-docs-release`)

- **Task:** Publish v1.0 user guide, admin guide, release notes, and go-live checklist rehearsal (`Part A §15`).
- **Artifacts:**
  - `docs/guides/user-guide.md`: chat provenance (`Verified` vs `General knowledge`), OAuth connectors (`pdrl.google`), write confirmation cards, embedded widget, and computer-use pairing/tiers/stop hotkey.
  - `docs/guides/admin-guide.md`: `wingman setup`, `packs`, `agent install`, secret hygiene, geospatial bundle data separation, policy enforcement, and sovereign/observability tooling.
  - `docs/release/release-1.0.md`: v1.0 release notes and go-live checklist rehearsal.
- **Verification:** Full workspace `build`, `typecheck`, `lint`, `test`, `vocab-check`, and `check-confidential` passed on rebased `origin/main`.

## 2026-12-17 — Wave 3 Review + T5.06 (`ag/T5.06-cu-eval-and-review`)

- **Review (`claude/T7.01-chat-ui-and-pc-control`):** Reviewed `WingmanDriver.cs`, `windows-driver.ts`, `apps.ts`, `session.ts`, `models.ts`, and `risk.ts`; approved with 1 hardening fix in `apps/core/src/computer/risk.ts` (`secureField` forces hand-back on `type` regardless of wrapper `where.target`).
- **T5.06 Computer-use evaluation:** Added 40-task suite + on-screen prompt-injection eval (`evals/computer-use.yaml`, `apps/cli/src/eval/computer-use.ts`, `apps/cli/test/computer-use-eval.test.ts`), scoring `40/40` (`4/4` prompt-injection resistance) against `riskOf`, `tierAllows`, `inBounds`, and blocked-app guards.
- **Verification:** Full 23-package workspace `build`, `typecheck`, `lint`, `turbo run test --concurrency=1`, `vocab-check`, and `check-confidential` passed before push.
