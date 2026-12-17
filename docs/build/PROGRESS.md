# PROGRESS — Milestone 1 (walking skeleton)

## Step 0 — orientation (2026-11-26)

- **No Blueprint v2.1 code exists.** The folder held only the three build briefs and the SDLC plan (`.docx`); it was not a git repository. Started a fresh monorepo: `git init`, branch `wingman/m1-walking-skeleton`. No keep/kill table was needed.
- Briefs copied into `docs/build/` (the originals at the repo root were left in place, untouched).
- **Toolchain** (exact):
  - Node.js v22.14.0 (installed). Note: Node 24 is the *Active* LTS line in Nov 2026; 22 is Maintenance LTS. `.nvmrc` = 22 and `engines.node >=22.14.0` match what is installed. **Open question:** move to Node 24 before Milestone 2.
  - pnpm 10.21.0, npm 10.9.2, git 2.50.1, Docker Compose v5.3.1, Docker Desktop (daemon was stopped; started during the session).
  - Ollama reachable at `http://localhost:11434` (Windows host). Models present: `qwen2.5-coder:7b` (Q4_K_M), `llama3.2:3b` (Q4_K_M).
  - GPU: NVIDIA GeForce RTX 4050 Laptop, 6 GB.
- **Dependency versions** checked with `npm view` on 2026-11-26 and pinned exactly:

| Package | Version | Licence | Why |
|---|---|---|---|
| typescript | 7.0.2 | Apache-2.0 | language (7.x is the native compiler; strict flags unchanged) |
| turbo | 2.11.13 | MIT | monorepo tasks |
| @biomejs/biome | 2.6.9 | MIT | lint/format (no existing linter) |
| vitest, @vitest/coverage-v8 | 5.1.2 | MIT | tests and coverage |
| tsx | 4.23.15 | MIT | dev runner (`--conditions=source`) |
| typebox | 1.4.7 | MIT | schemas. This is the successor package name of `@sinclair/typebox` (0.34.x is the legacy line) |
| ajv | 8.20.0 / ajv-formats 3.0.1 | MIT | JSON Schema 2020-12 validation |
| pino | 10.4.0 | MIT | logging (major 10 ≥ the expected 9+) |
| uuidv7 | 1.2.1 | Apache-2.0 | IDs |
| @js-temporal/polyfill | 0.5.1 | ISC | Temporal; Node 22 does not ship Temporal unflagged |

## Decisions

- **Workspace resolution:** every package `exports` a `source` condition (→ `src/index.ts`) plus `types`/`default` (→ `dist`). Type-checking, tests (Vitest `resolve.conditions`) and dev runs (`tsx --conditions=source`) use sources, so no build is needed to iterate; `pnpm -w build` emits `dist/` in dependency order through Turborepo.
- **Package scope:** internal packages are `@wingman/*` (private). The public `@pdrl/wingman` name belongs to the Milestone 3 installer.
- `pnpm -w test` runs packages one at a time (`--concurrency=1`) because several packages start Testcontainers PostgreSQL.

## Disagreements between the briefs

1. **Date labels:** 01 §8.1 says to build labels with `Intl.DateTimeFormat('en-IN')`, but ICU's en-IN prints "Sept" and puts spaces around the range dash, while the §8.3 table expects "30 Sep" and "1 Oct–15 Nov". The table wins: labels use a fixed English month map.
2. **demo_owner login:** 01 §21 lists demo_owner as LOGIN; 02 §1.3 says NOLOGIN. Chose NOLOGIN (safer; seeding uses SET ROLE).
3. **Maintenance volume:** 02 §2.4 expects 800–1,100 maintenance events, but the §2.3 rules give about 430 (21 drones × 12 inspections + ~84 services + ~90 repairs). Followed the rules; actual counts: 6,453 flights, 3,683 spray jobs, 281 incidents, 426 maintenance events.
4. **Test seed scale:** 02 §7.2 says `--scale 0.1`, but the §2.3 rule `floor(count × scale)` gives vidarbha and sahyadri zero flights at 0.1. Integration tests use 0.2 (krishi 463, sahyadri 233, vidarbha 148 flights).

## Further decisions (2026-11-26)

- **Node 22.14 vs Testcontainers 12:** Testcontainers 12 needs undici 8, which needs Node ≥ 22.19. Pinned `testcontainers`/`@testcontainers/postgresql` 11.14.0 (undici 7). **Open:** upgrade Node to 24 LTS, then move to 12.x.
- **Port 5432 taken** by a native PostgreSQL service on this machine: Compose host port is `${WINGMAN_PG_PORT:-5432}`; this machine uses 55432 via `infrastructure/dev/.env` (git-ignored).
- **New dev-only package `@wingman/demo`** (`packages/demo`): seed generator, fingerprint, Testcontainers helper (`@wingman/demo/testing`). Not in the 01 §1 layout; it keeps seed code importable by the CLI and by every integration test.
- **Role init is a shell script** (`00-roles.sh`, not `.sql`) so passwords come from the environment.
- **sql pack config** gains `fewShotPath` (the manifest's configSchema is `additionalProperties: false`).
- **PlannerContribution.validate()** added so the core's repair loop stays generic while semantic validation lives in the sql pack.
- **LLM gateway:** the Anthropic provider is skipped (no v2.1 gateway exists); selecting it gives CONFIG_INVALID.
- Dependencies added since Step 0: pg 8.23.1 (MIT), @types/pg 8.23.1, yaml 2.9.1 (ISC), testcontainers + @testcontainers/postgresql 11.14.0 (MIT).

## Steps 4–8 (2026-11-26)

- **Step 4, semantic:** loader with every 01 §6.2 rule (codes such as `AMBIGUOUS_JOIN_PATH`, `RLS_MISSING`; all failures reported together), date resolver (all §8.3 rows and the three extra cases), request validation (01 §7.2), SQL compiler (15 snapshots, worked example §9.3 matched character for character, 500-request property test with hostile values). 84 tests, 95.6% line coverage.
- **Step 5, broker:** `runReadOnly` exactly as 01 §10.2; reader-role check with every 01 §10.3 code; live catalog reader; per-tenant allowed-values cache (10 min, keyed by tenant). 25 Testcontainers tests, 94.8% coverage.
- **Step 6, audit:** hash chain per 01 §19; 1,000-entry chain, edit/delete/reorder detection, 20 concurrent writers. 100% coverage.
- **Step 7, LLM gateway and packs:** `ollama`, `openai_compat` and `scripted` providers (24 tests); sql pack (`query_metric`, `list_metrics`, planner contribution, selfTest; conformance passes); charts pack (32 tests; conformance passes).
- **Step 8, core:** Fastify app, agent loop with the repair loop (≤ 3 model calls, 60 s), conversation context (follow-ups, clarification answers by text or number), SSE, dev identity, `/health`, the dev playground and a CLI with `demo seed`, `db check-role`, `pack validate`, `audit verify`. 17 core tests (API end to end, leak checks, tenant isolation item 8). Verified live with Ollama `qwen2.5-coder:7b`: cold first call 56 s (model load), then about 10 s per question with one model call.

### Decisions in steps 4–8

- **Truncation detection:** the sql pack compiles with `maxRows + 1` and asks the broker for `maxRows` rows, so a full result can be told from a cut one (with an inner `LIMIT maxRows` the broker could never see the extra row). The SQL block therefore shows `LIMIT 1001`.
- **Chart order:** 01 §13 says "after the table"; 02 §7.6 says last. Charts are emitted after provenance, which satisfies both.
- **PREVIOUS REQUEST** is rendered as RFC 8785 canonical JSON, because JSONB reorders keys and the planner prompt (and scripted keys) must not change with storage.
- **Clarification answers** send the planner `"<original question>
The user chose: <option>"` with the original previous request.
- **Pending clarifications** store the original question text in `context_records` (user text, never row values).
- **Playground CSP** is strict (`script-src 'self'`, no `unsafe-eval`): `vega-interpreter` ships only as ESM, so `/dev/vendor/vega-interpreter.js` serves it rebound to the vega UMD global. The playground script is an external file (`/dev/playground.js`) because the CSP forbids inline scripts.
- **No `@fastify/static`:** the dev routes serve a fixed allow-list of five files with `readFileSync`; nothing else is reachable.
- **Core boots migrations** (forward-only, Drizzle journal in schema `drizzle`) and, in dev mode, upserts the three demo tenants; `wingman demo seed` does the same so the clean-start order works.
- **Core tenant IDs** equal the operator UUIDs (`data_tenant_key`).
- `vega-interpreter` 2.3.2 (BSD-3-Clause), `canonicalize` 5.1.0 (Apache-2.0), drizzle-orm 0.45.4 / drizzle-kit 0.31.11 (Apache-2.0), fastify 5.12.8 (MIT), commander 15.1.0 (MIT), vega 6.4.0 / vega-lite 6.5.0 / vega-embed 7.4.0 (BSD-3-Clause) added.
- `semantic.padQuery`/`padOutput` pad short-hand requests (few-shots, golden sets) to the full planner shape.

### Open questions for the STOP review

1. **Unknown values with a real model:** for "Show flights in Pune last month" `qwen2.5-coder:7b` returned `cannot_answer` itself, so no clarification listing krishi's districts was shown. The validator does produce that clarification when the planner passes the value through (tested with the scripted planner). A one-line prompt rule ("if a value is not in the listed values, still put it in filters as the user wrote it; the system will ask the user") would fix it, but prompt changes must be measured on the dev split (02 §5), so it waits for step 10.
2. **Latency:** about 10 s warm on the 6 GB laptop GPU with ~2,300 prompt tokens (catalog plus six few-shots). The 3 s p50 goal looks unreachable on this GPU; to be measured properly in step 10.

## Step 9 — eval harness and golden sets (2026-11-26)

- STOP 1 approved by the human ("Approve, continue").
- **Golden sets:** `evals/demo-ops.yaml` has 68 in-scope items (41 dev, 27 holdout; every n with n mod 5 in {0, 3} is holdout, so holdout spans all categories), `evals/refuse.yaml` 15 items (r01–r14 from 02 §4.5 plus r15 = the 02 §7.4 item 7 injection), `evals/followups.yaml` 10 conversations (f01–f05 plus clarification answered by "2", metric change, value typo, time change, filter removal). Every expected SQL is hand-written; every item is `reviewed: false`. `seedFingerprint` recorded from the default seed at scale 1.
- 02 §4.4 coverage: every metric and dimension at least twice; every relative token; grains day/week/month/quarter/year; absolute months Jul, Aug, Sep, Oct; `not_in` ×2, `in` ×3; 4 typos (Nasik, Jalgoan, flite hours, sugercane); 6 casual; 3 ascending; 14 sahyadri and 13 vidarbha items.
- **`wingman eval --provider scripted`: accuracy 100% (68/68), coverage 100%, refusal precision 100% (15/15), follow-up accuracy 100% (10/10), 0 cross-tenant options**, about 5 s for the whole run. No compiler or broker bugs surfaced. To prove the grader is not vacuous, three golden SQLs were broken on purpose (wrong filter, reversed order on an ordered item, extra column); each was reported (`wrong_values`, `wrong_values`, `wrong_shape`).
- The scripted eval and the 02 §7.5 leak test (trace-level logs, every prompt, audit payloads, stored planner output) run inside `pnpm test` on a scale-1 Testcontainers database (`apps/cli/test/eval.int.test.ts`), plus a preflight test that a changed database is refused.

### Decisions in step 9

- **Scripted keys are registered per turn** just before it runs: the runner asks the core's own `interpret()` what question and previous request the planner will see (following the context record), then registers the expected output under `scriptKey(question, canonicalPreviousJson)`. This still checks that the core sends the right follow-up context, without re-implementing validation in the eval.
- **Refuse items carry their scripted planner output** (`script`). Where it is a query (r04, r08, r12, r13, r14) the refusal or clarification comes from the deterministic validator, which is what the leak check needs to exercise.
- Eval logs default to `warn`; set `WINGMAN_EVAL_LOG_LEVEL` (the leak test uses `trace`).
- `wingman eval` exit codes: 2 on preflight failure (fingerprint, layer version, few-shot similarity ≥ 0.8); scripted runs exit 1 unless every metric is 100% and there are no cross-tenant options; real-model runs exit 0.

## Audit fixes (2026-11-27)

A read-only audit (subagent) checked the code against CLAUDE.md, 01 §25 and 00 §6. Fixed, each with a test first:

- **V1, sensitive values could reach the model.** (a) A value clarification on `pilot_name` listed real pilot names as options, and the user's choice was sent to the planner as "The user chose: <name>". Value clarifications now come with precomputed answers (`PlanCheck.answers`): picking an option runs that request directly, with **no model call**. (b) A fuzzy-matched pilot name was stored in the canonical request and sent back as PREVIOUS REQUEST. The pack now offers `promptSafe()`: sensitive filter values become placeholders (`[pilot_name #1]`) in the prompt and are restored in the planner's output (`semantic.redactSensitive`). Tests: `apps/core/test/sensitive.int.test.ts`, `packages/semantic/test/sensitive.test.ts`.
- **V2, default deny for inherited names:** `constructor`, `__proto__`, `toString` and `hasOwnProperty` passed the metric/dimension existence check (plain-object lookup) and crashed the compiler (500). Lookups now use `Object.hasOwn` (repair instead).
- **V3:** the broker logged PostgreSQL's error message at debug level; it now logs only the error code.
- **V4:** `WINGMAN_ROW_CAP` was parsed but unused; it is now the broker's hard ceiling over any caller's row cap. The duplicated ternary is gone and `selectTools()`'s result is logged.
- **V5:** the dev 404 goes through `problem()`.
- **V6:** loopback is `127.0.0.1` or `::1` only (01 §17; `localhost` is refused), and a conversation is only reachable by the user who created it.
- **V7:** `@types/node` pinned exactly (22.20.7, MIT, dev only); the optional Compose Ollama image pinned to `ollama/ollama:0.40.18`.

## Final report — Milestone 1 (2026-11-27)

### What was built

A walking skeleton that turns a plain-language question into a correct, auditable answer with a table, a chart and the exact SQL, through the real pack contract, on a multi-tenant demo database, with an evaluation harness. D1–D16 are all present:

| # | Deliverable | Where |
|---|---|---|
| D1 | Monorepo (pnpm + Turborepo, TS strict, ESM, Biome), `CLAUDE.md` | root |
| D2 | Result blocks, RFC 9457 problems, UUIDv7, clock, redacting logger | `packages/shared` |
| D3 | Manifest schema, validator (13 codes), tool invoker, conformance harness, `wingman pack validate` | `packages/pack-kit`, `apps/cli` |
| D4 | Compose (PostgreSQL 18, loopback only), roles and databases | `infrastructure/dev` |
| D5 | Demo DDL, RLS, grants, deterministic seed, fingerprint | `infrastructure/dev/demo-ops`, `packages/demo` |
| D6 | Semantic loader/validator, request validation, date resolver, SQL compiler, sensitive-value redaction | `packages/semantic` |
| D7 | Read-only runner, reader-role check, catalog, allowed-values cache | `packages/broker` |
| D8 | `ollama`, `openai_compat`, `scripted` providers (anthropic skipped: no v2.1 gateway) | `packages/llm` |
| D9 | `query_metric`, `list_metrics`, planner contribution, selfTest | `packs/sql` |
| D10 | `recommend_chart` + `assertSafeSpec` | `packs/charts` |
| D11 | Fastify server, agent loop, context, SSE, dev identity, playground | `apps/core` |
| D12 | Hash-chained audit log, `wingman audit verify` | `packages/audit` |
| D13 | `wingman eval`, `db check-role`, `pack validate`, `audit verify`, `demo seed` | `apps/cli` |
| D14 | 68 golden, 15 refuse, 10 follow-up items, few-shots | `evals/` |
| D15 | 274 tests (unit, Testcontainers integration, isolation, SQL safety, leak, API, conformance, scripted eval) | `*/test` |
| D16 | ADR-101…113, this file, `docs/evals/models.md`, README | `docs/`, root |

### Exit checklist (00 §6)

- [x] **Clean start.** Verified on a fresh clone: `pnpm i --frozen-lockfile`, build, typecheck, lint pass; Compose, `pnpm demo:seed`, `pnpm dev` were run on this machine (port 55432, see README). The playground answered *"How many flights did we complete last month?"* for krishi with a sentence, a KPI, the SQL with parameters, an "as of" time and no chart (screenshot taken during STOP 1). A single value shows a KPI block instead of a table, as 01 §12.4 specifies.
- [x] *"Flight hours by district last month"* renders a sorted horizontal bar chart; *"only Nashik and Jalgaon"* returns the filtered answer (real model, STOP 1 transcript). **Pune:** with the scripted planner the validator returns a clarification listing only krishi's districts (core test, eval r12). With real models the planner sometimes refuses itself instead — see `docs/evals/models.md`.
- [x] **Scripted eval:** 100% accuracy (68/68), 100% coverage, 100% refusal precision (15/15), 100% follow-up accuracy, 0 cross-tenant options — also inside `pnpm test`.
- [x] **Real-model eval** for 2 local models (qwen2.5-coder:7b; llama3.2:3b, non-Chinese), baseline and final, committed in `docs/evals/models.md`.
- [x] **Tenant isolation** (02 §7.3 items 1–9) and **SQL safety** (02 §7.4 items 1–7) pass.
- [x] **Reader-role check** blocks boot on superuser, BYPASSRLS, an owned table without FORCE, write grants or CREATE, and dangerous memberships (tested for `pg_read_server_files`; the other two are in the same query list).
- [x] `wingman audit verify` passes on a real run and exits 1 after one row is edited by hand (shown on the dev database).
- [x] `wingman pack validate packs/sql packs/charts` passes; conformance passes for both packs.
- [x] **Leak tests** pass: no sentinel in logs (trace), prompts, audit payloads or stored planner output; sensitive values are kept out of prompts (also through clarification answers and follow-ups).
- [x] typecheck, lint and test green. Line coverage: semantic 96.3%, broker 94.7%, pack-kit 95.2%, audit 100%.
- [x] ADR-101…113 exist (ADR-105 stays *Proposed* pending product-owner sign-off, as the SDLC plan says).
- [x] README quick start; this final report.

### Deviations from the briefs (and why)

1. Node 22.14 (installed) instead of the current Active LTS 24; Testcontainers pinned to 11.14 because 12.x needs Node ≥ 22.19.
2. Date labels use a fixed English month map (ICU en-IN prints "Sept" and spaced range dashes, contradicting the §8.3 table).
3. `demo_owner` is NOLOGIN (01 §21 vs 02 §1.3 disagree).
4. Maintenance volume ~430 events, not 800–1,100: the 02 §2.3 rules produce ~430.
5. Integration tests seed at scale 0.2, not 0.1 (floor at 0.1 gives two tenants zero flights).
6. `@wingman/demo` package added (seed + Testcontainers helper), not in the 01 §1 layout.
7. Role init is `00-roles.sh` so passwords come from the environment.
8. sql pack config gains `fewShotPath`; `PlannerContribution` gains `validate()` and `promptSafe()`; `PlanCheck` clarifications may carry precomputed `answers`.
9. The SQL block shows `LIMIT maxRows + 1` so truncation can be detected.
10. Charts are emitted after provenance (01 §13 "after the table" vs 02 §7.6 "last").
11. The playground is HTML plus external scripts (the CSP forbids inline scripts); vega-interpreter is served as a shim so no `unsafe-eval` is needed.
12. No `@fastify/static`; a fixed allow-list of files.
13. Compose host port is configurable (`WINGMAN_PG_PORT`) because 5432 was taken on the dev laptop.
14. Golden sets: refuse set has 15 items (r15 = 02 §7.4 item 7).
15. Prompt changes after the baseline are logged in `docs/evals/models.md` with dev-split before/after numbers.

### Late finding

- The leak test caught that few-shot D used "Satara" (a sahyadri district), so every tenant's prompt contained another tenant's value. Few-shots are shown to all tenants, so it now uses "Kolhapur" (no tenant's district), and `evals/fewshot.yaml` says so in its header. The final 3-repeat numbers were measured before this change; the dev split was re-measured after it (see `docs/evals/models.md`).

### Known gaps

- Golden SQL is still `reviewed: false` — waiting for the human review (STOP 2).
- Real-model results (3 repeats, all splits): baselines qwen2.5-coder:7b 68.3% and llama3.2:3b 53.8%; **final, after one prompt rule and two few-shots measured on the dev split: qwen2.5-coder:7b 89.5% accuracy / 98.0% coverage (holdout 92.3%), llama3.2:3b 62.5% / 82.4%** — see `docs/evals/models.md`. A comparable non-Chinese model is still to be found.
- Laptop latency is about 7–10 s p50 (one model call); the 3 s goal needs a data-centre GPU or a smaller prompt.
- The model that the existing PDRL text-to-SQL prototype uses has not been run as a baseline (02 §8) — which model it is was not available.
- One run per conversation and the dataset LRU are in-memory (single process).
- RLS on the core database itself is a Milestone 2 item (every core query filters by tenant).
- Anthropic provider not implemented (optional; no v2.1 gateway existed).

### Proposed Milestone 2 task list

1. Human review of the golden SQL; freeze the question sets.
2. Connect the AeroGCS Enterprise and IDMS schemas (read replicas); draft their semantic layers; collect 100–200 real questions each; run evals.
3. Planner quality: more few-shots per failure category, metric/dimension descriptions tuned per schema, evaluate a larger model on a data-centre GPU; set `--min-accuracy/--min-coverage` gates.
4. Executor process (no network, no secrets, Unix socket) with DuckDB; the calc pack; Vega SVG/PNG export.
5. Production identity (JWT ≤ 300 s, single use); RLS on the core DB; per-user conversation isolation tests at scale.
6. Plan cache (exact canonical intent per tenant) with an admin review queue.
7. `wingman setup` / `doctor`; signed images; embeddable widget (iframe from the core origin).
8. Period-over-period comparisons (`compareTo`); Hindi/Marathi evaluation sets.
9. Move to Node 24 LTS and Testcontainers 12.

### Top 5 risks for Milestone 2

1. **Answer accuracy with local models.** qwen 7B reaches 89.5% on the demo data after prompt work, but the best non-Chinese model so far (llama 3B) only 62.5%, and real schemas will be messier. Mitigation: per-schema descriptions and few-shots, a stronger model on a data-centre GPU, and clarification over guessing.
2. **Semantic-layer authoring effort.** Each real schema needs hand-curated metrics and joins; the single-path join rule may not fit AeroGCS/IDMS without role-playing aliases. Mitigation: start drafting from the live catalog early; review with domain owners.
3. **Latency.** 5–9 s p50 plan time on the laptop GPU; buyers expect a few seconds. Mitigation: shorter catalog text per question (tool selection), plan cache, GPU sizing.
4. **Sensitive data in prompts.** Redaction depends on correct `sensitive` flags in each layer; a missed flag leaks names. Mitigation: default unknown text dimensions to sensitive; leak tests per customer layer.
5. **Single-process state.** The run lock and dataset cache are in memory, so horizontal scaling or restarts lose them. Mitigation: move both to the core DB (or Redis) before any multi-instance deployment.

## Ideas for later

(none yet)

---

# Milestone 2 — any database, real data

Briefs: `docs/build/10-M2-START-HERE.md`, `11-M2-CONTRACTS-V2.md`, `12-M2-ONBOARDING-AND-TRIALS.md` (copied from the repo root; the root copies are untouched). Where they conflict with 00–02, 10–12 win. The Milestone 1 deviations listed above stay accepted.

## Step 0 — orientation (2026-12-01)

- Branch `wingman/m2-any-database` from the Milestone 1 tip (`9c650a0`).
- CLAUDE.md rules 11–16 appended verbatim; `.gitignore` gains the confidential paths of 12 §4.1 (`deploy/*/local/`, `evals/local/`, `reports/local/`, `.wingman/`, `docs/trials/*/local/`) before any such file exists.
- **Milestone 1 open items.** All 68 golden and 10 follow-up items are still `reviewed: false`: checklist at `docs/review/m1-golden-review.md` (question, expected request, expected SQL per item). Not blocking, but no set counts as frozen until reviewed.
- **Milestone 1 known gaps this milestone closes:** Node 24 LTS + Testcontainers 12 (Step 0); a non-Chinese model of comparable quality (12 §6 model comparison); the "existing prototype model" baseline stays open unless named. Not closed here (Milestone 3 per 10 §8): core-database RLS, in-memory run lock / dataset cache, production identity, anthropic provider.
- **Toolchain:** installed Node is v22.14.0; nvm-windows has only 22.11/22.12/22.14. Current Node 24 LTS is **v24.23.0 "Krypton"** (nodejs.org, 2026-11-30). Installed on 2026-12-01 at the human's request: nvm-windows printed nothing when run non-interactively, so the official `node-v24.23.0-win-x64.zip` was downloaded from nodejs.org, **SHA256-verified against SHASUMS256.txt**, and unpacked into `%APPDATA%\nvm\v24.23.0` (where nvm keeps versions). The machine default is still 22.14 until the human runs `nvm use 24.23.0` in an administrator console; build commands here put v24.23.0 first on PATH.
- **Vocabulary baseline** (`scripts/vocab-check.ts --report`, 11 §9 scope and deny-list): **39 hits in 9 files** — playground.html 12, planner.system.md 8, core db/index.ts 7 (demo tenant upsert), sql answer.ts 5 (en-IN / ₹), cli eval/runner.ts 3 (tenant slugs), cli main.ts 1, semantic sensitive.ts 1 (comment), charts index.ts 1, playground-render.js 1. Step 1 removes all of them.
- **Dump intake:** `WINGMAN_TRIAL_DUMP` is not set — no dump yet. Per 10 §5, Steps 1–5 continue without it; Step 6 starts when it arrives.
- **STOP A answers (human, 2026-12-01):** (1) download Pagila from github.com/xzilla/pagila at Step 5 — approved; (2) rule 13 trial approval for the **local Docker copy of Pagila only** (`trial: true`): create `wingman_pagila_reader` and its grants with the generated script, and disable Pagila's login event trigger — approved. No dump yet: continue Steps 1–5.
- **Toolchain upgrade (one commit):** `.nvmrc` 24, `engines.node >=24.23.0`; `testcontainers` + `@testcontainers/postgresql` 11.14.0 → **12.2.2** (undici 8.14 now loads fine); `@types/node` 22.20.7 → 24.19.4 (types follow the runtime major). Every other pinned dependency was re-checked with `npm view` and is already the latest patch/minor of its major. Node 24 still has no built-in `Temporal`, so `@js-temporal/polyfill` stays. Clean result on Node 24: build, typecheck, lint and **all 274 tests green**.

## Step 1 — contracts v2, part 1: layer v2, calendar, dialect (2026-12-02)

- **Layer schema v2 (11 §2):** `packages/semantic/src/schema-v2.ts` (TypeBox), `rules.ts` (catalog rules) and `load.ts` (version check, approval stamps, draft handling, time rules, join graph). Every 11 §2.2 code is implemented and has a fixture test (`test/layer-v2.test.ts`): SCHEMA_VERSION, ALIAS_DUPLICATE, TABLE_REUSED_WITHOUT_ROLE, JOIN_COLUMNS, JOIN_KIND, AMBIGUOUS_JOIN_PATH (new message), TIME_TYPE, COUNT_COMPOSITE, BASE_FILTER, VALUE_LABELS, TENANCY, GLOBAL_JOIN, DRAFT_REFERENCE, LAYER_NOT_APPROVED (dev mode skips drafts and lists them in `LoadedLayer.skipped`), EXAMPLES, DIMENSION_COLUMNS, UNSUPPORTED_TYPE. The Milestone 1 rules are kept on the v2 shape.
- **`layer migrate` / `layer approve` logic (11 §2.6, 12 §2.7):** `migrate.ts` (`migrateV1`, `approveLayer`, `layerContentHash`, `bumpVersion`); the v1 → v2 output is snapshot-tested. The CLI commands land with the toolkit (Step 3).
- **Demo layer migrated** with `--fiscal-start 4`, given a label, description, entity descriptions and 3 examples, and approved by `claude-code (migration, M2 step 1)`. Its version moves **2026-11-26.1 → 2026-12-01.1** (content changed: calendar, labels, examples); `evals/demo-ops.yaml` now pins 2026-12-01.1. The v1 file is kept as `packages/semantic/test/fixtures/demo-ops.v1.yaml` for the migrate test.
- **Calendar (11 §3):** `calendar.ts` replaces `dates.ts`: any IANA zone (DST gaps move forward with Temporal `compatible`), any week start, fiscal tokens and labels (start_end / end_year), range kinds, previous period and same period last year, dmy/mdy labels, and bound values for all six time-column types. 37 table tests: every 01 §8.3 row, every 11 §3.4 and §3.5 row, the Feb 29 cases, and a skipped-midnight day — **America/Havana on 2026-03-08** (local midnight does not exist; Temporal gives 01:00−04:00).
- **Dialect (11 §5):** `dialect/types.ts` + `dialect/postgres.ts`. The compiler emits every PostgreSQL string through it (identifiers, tables, casts, `localTime` for the six time types, week/fiscal truncation from fixed lookup tables, FILTER or CASE aggregates, safe divide, tenant predicate, `concat_ws`), and the broker's catalog queries moved into `catalogQueries`. `postgresCaseDialect` is the `aggregateFilter: false` variant, tested.
- **Compiler v2, first part (11 §6):** composite join keys, base filters (every entity in the query, after the tenant predicates), `count(*)` for null expressions, `is_null`/`is_not_null`, multi-column dimensions (`concat_ws` with a bound separator), enum columns cast to text, value-label filters bound as raw values with the dimension's cast. Compare-to, the planner schema and retrieval come in Step 2.
- **Catalog:** `CatalogTable` gains `kind` (relkind) and `uniqueKeys` (primary and unique constraints, from `pg_index`); enum columns report `enum`.
- **Gate:** all workspace tests green, and the **Milestone 1 scripted eval is still 100%** (accuracy, coverage, refusals, follow-ups; 0 cross-tenant options) on the v2 layer. Semantic line coverage 93.1%.

### Milestone 1 tests changed because a contract changed

1. Compiler snapshots 09 and 14: `localTime()` wraps `col AT TIME ZONE $tz` in parentheses (11 §6.1); the SQL is otherwise identical (same meaning, same params).
2. `load.test.ts`: the layer version is 2026-12-01.1; the join fixtures use the v2 join shape; `TABLE_MISSING` now also removes the table from the catalog fixture (a table with no columns but present in `pg_class` is not "missing"); a dimension may share a metric's name (11 §2.2: names are unique within their own kind), so that case no longer expects `NAME_DUPLICATE`.
3. `sql-pack.int.test.ts`: provenance shows layer version 2026-12-01.1.
4. `dates.test.ts` became `calendar.test.ts` on the new API (all old rows kept).
5. Pack JSON Schemas regenerated: the dataset grain enum gained `fiscal_quarter` and `fiscal_year`.


## Step 1 — contracts v2, part 2: tenancy, sources, bindings (2026-12-02)

- **Sources (11 §4.2):** `deploy/dev/sources/demo-ops.yaml` (connection by env-var name only, layer, few-shot file, `confidential`/`trial`/`allowRemoteModels`, limits, retrieval) loaded by `apps/core/src/sources.ts` (TypeBox + Ajv) together with `deploy/<env>/local/sources/`. The core now boots one broker per source: catalog for the layer's own schemas, layer load (dev mode skips drafts), reader-role check (a failure refuses to start), per-source pack config. An unreachable source is marked `down` and its tenants get `SOURCE_UNAVAILABLE` (503); the others keep working.
- **Tenant bindings (11 §4.3):** `deploy/dev/tenants.yaml` replaces the hard-coded demo tenants in `apps/core/src/db/index.ts`; core migration `0001_tenant_sources.sql` adds `source_id`, `locale` and makes `data_tenant_key` nullable. Every binding rule refuses start with `CONFIG_INVALID` / `TENANCY_BINDING_INVALID` (duplicate slug or id, unknown source, key missing or of the wrong type, a key on a single-tenant source, two tenants on a single-tenant source, unsupported locale) — `apps/core/test/sources.test.ts`.
- **Tenancy modes (11 §4.1):** the broker takes the layer's `tenancy`; `shared_rls` needs a key and sets the layer's own setting with `set_config($1, $2, true)` (setting name checked against a strict pattern); `single` takes no key and sets nothing. Tested both ways.
- **Locale:** the tool context carries the tenant's locale; the SQL pack formats numbers with it (any single currency-symbol unit is a prefix) and parses dates in its order.
- **Config:** `WINGMAN_SQL_SEMANTIC_LAYER`, `WINGMAN_SQL_FEWSHOT`, `WINGMAN_STATEMENT_TIMEOUT_MS` and `WINGMAN_MAX_EXPLAIN_COST` are gone (per-source now); `WINGMAN_DEPLOY_DIR` (default `deploy/dev`) is new; `WINGMAN_ROW_CAP` stays as the global hard ceiling over every broker. `.env.example` and README updated. `/health` reports `checks.sources.<id> = {status, layerVersion}`.
- **Dependency (rule 5):** `apps/core` adds `yaml` 2.9.1 (ISC) to read `sources/*.yaml` and `tenants.yaml`; the same pinned version the semantic package already uses, so the lockfile only gains the link.
- **Provenance** carries `sourceId` and `layerId`; audit payloads carry `sourceId`, `layerId`, `layerVersion`.
- **Bug found and fixed:** `Broker.run` threw synchronously on a missing/extra tenant key instead of rejecting; it is `async` now (the existing refusal test caught it).
- **Gate:** typecheck, lint and all workspace tests green; the **Milestone 1 scripted eval is still 100%** with 0 cross-tenant options on the sources-based core.
- **Reader-role check v2 (11 §4.4)** in `packages/broker/src/role.ts`, on top of every 01 §10.3 check: `UNSUPPORTED_RELATION` (foreign tables and any relkind other than r/p/v/m), `VIEW_BYPASSES_RLS`, `MATVIEW_TENANT_DATA`, `PARTITION_EXPOSED` (recursive over `pg_inherits`), `GLOBAL_TABLE_UNDECLARED` (a tenant entity with no RLS at all; `RLS_MISSING` is reported with it), and the warnings `GUARD_POLICY_MISSING` and `EXTRA_GRANTS` (warnings now start with their code). A single-tenant source skips the RLS rows (nothing is `tenantScoped`) and keeps the privilege checks. Each code has a test on throwaway objects (`packages/broker/test/role.int.test.ts`); the foreign-table case ran (`postgres_fdw` ships in `postgres:18-alpine`).
- **Demo findings from the new check (warnings, not blocking):** every demo tenant table lacks a RESTRICTIVE guard policy (`GUARD_POLICY_MISSING`, 12 §2.8), and `wingman_reader` can SELECT `ops.operators`, which the layer does not use (`EXTRA_GRANTS`). Left as they are; the generated RLS script of Step 3 should add the guard policies.
- **`WINGMAN_SOURCE_POOL_MAX`** (default 5, 1..100): pool size per source; pools connect on first use.
- **Multi-source tests (11 §11.2 multi-source, §11.3 the first four bullets, §11.4)** in `apps/core/test/multi-source.int.test.ts`: the demo source plus a single-tenant source in a second database; `/health` lists both; the single-source tenant gets its answer with its own provenance; the same question from krishi gets the demo answer; a metric of the other source is refused; clarification options and allowed values come only from the tenant's own source; a single-source broker refuses a tenant key. Binding refusals (single source bound twice, wrong key type) are in `sources.test.ts`. Few-shot values (an 11 §11.4 surface) are tested when few-shot synthesis lands (Step 2). The compare-through-SSE e2e bullet waits for compare (Step 2).
- **11 §4 is complete.** Gate: typecheck, lint, **317 tests green**, Milestone 1 scripted eval 100% with 0 cross-tenant options.

### Tests changed because a contract changed (part 2)

6. Broker tests: `Broker` takes `tenancy`; `runReadOnly` takes `tenant: {setting, key} | null`.
7. SQL pack, pack-kit and charts conformance tests: the tool context has `locale`; `formatValue`/`answerSentence` take a locale.
8. `config.test.ts`: asserts `deployDir` instead of `semanticLayerPath`; the statement-timeout case moved to the source schema.
9. `core.int.test.ts`: `/health` shape (`checks.sources`), provenance `source` is the source id `demo-ops`.
10. Pack JSON Schemas regenerated: provenance gained `sourceId` and `layerId` (the stale files made every eval item fail with `TOOL_OUTPUT_INVALID` until regenerated).
11. `role.int.test.ts`: disabling RLS on a tenant table now also reports `GLOBAL_TABLE_UNDECLARED` (11 §4.4).

## Handoff (2026-12-02)

Work stops here for this agent after 11 §4. State, environment, gotchas and the ordered remaining work for the next agent are in `docs/build/HANDOFF-M2.md`.

## Step 1 — contracts v2, part 3: domain-free core (2026-12-02)

- **Vocabulary check (`scripts/vocab-check.ts`, 11 §9):** removed all 28 domain hits across 7 files (`playground.html`, `playground-render.js`, `planner.system.md`, `eval/runner.ts`, `cli/main.ts`, `semantic/sensitive.ts`, `packs/charts/src/index.ts`). `scripts/vocab-check.ts` now exits 0 with 0 hits.
- **Layer-driven playground & help:**
  - `GET /dev/meta` (`apps/core/src/routes/dev.ts`, `server.ts`, `boot.ts`) exposes tenant slugs, names, locales, and `layer.examples` from each tenant's source.
  - `playground.html` / `playground.js` / `playground-render.js` populate `#tenant` and example chips from `/dev/meta` and format numbers using the selected tenant's locale (`Intl.NumberFormat`). Fixed script load order in `playground.html` (`playground.js` before `playground-render.js`).
  - `list_metrics` (`packs/sql/src/index.ts`) builds the help text block from `layer.label`, `layer.description`, and `layer.examples`.
  - `apps/cli/src/eval/runner.ts` discovers tenants from `schema.tenants` and the eval sets instead of hard-coding demo slugs.
- **Tests:** added `packages/shared/test/vocab-check.test.ts` (temp fixture verifying every deny-list class + zero-hit check on the real repo) and assertions in `apps/core/test/core.int.test.ts` for `/dev/meta` and layer-driven `help`.
- **Gate:** `pnpm -w build`, `pnpm -w typecheck`, `pnpm -w lint` (0 errors), and `pnpm -w test` (**319 tests green** across all 11 packages, including `apps/cli/test/eval.int.test.ts` at 100% accuracy and 0 cross-tenant options). Step 1 is complete.

## Step 2 — query capabilities v2, part 1 (2026-12-02)

- **Verified-unique joins at runtime (11 §2.4):** added `compileVerifyUnique` and `withoutDisabledJoins` in `packages/semantic`; `apps/core/src/boot.ts` runs the uniqueness check per `(source, tenant)` at boot, disables violating/timing-out joins for that tenant, logs `JOIN_UNIQUENESS_VIOLATED` (join name only), and marks `/health` `degraded`; `validateRequest` refuses unreachable dimensions/metrics with `"This needs <label>, which is unavailable right now."`.
- **Value labels (11 §2.5):** attached `valueLabels` to dimension `Column` metadata (`packages/shared/src/blocks.ts`, `compile.ts`), rendered labels in `catalog-text.ts`, `answer.ts` (filters & rows), and `playground-render.js`.
- **Compare-to (11 §6.5):** added `compare` (`previous_period`, `same_period_last_year`) validation, compiler outer-query generation with `__previous` and `__change` (`changeKind`: `percent` | `points`), answer templates (up/down/about the same/no data/up from 0), KPI `delta` block, and two-layer grouped bar chart in `packs/charts/src/recommend.ts` (`≤ 12` groups).
- **Planner schema v2 (11 §7.1):** updated `packs/sql/schemas/planner-output.json` (`compare`, fiscal tokens/grains, `is_null`/`is_not_null` with `values.minItems: 0`), `padQuery`, and `consistencyProblems`.
- **Tests:** added 20 compiler v2 snapshots and 500-request property test + SQL safety + strict-mode schema tests (`packages/semantic/test/compile-v2.test.ts`), Postgres integration tests for 6 time types, 300-request CASE vs FILTER equivalence, and 2024–2026 week/fiscal truncation (`packages/broker/test/compiler-v2.int.test.ts`), compare chart tests (`packs/charts/test/recommend.test.ts`), and compare-through-SSE + verified-unique join e2e (`apps/core/test/step2a.int.test.ts`).
- **Tests changed because a contract changed:** `packages/broker/test/broker.int.test.ts` (`compare: null` in `PlannerQuery` literal), `packs/charts/test/recommend.test.ts` (narrowing `ChartSpec` union), and regenerated `packs/*/schemas/*.json`.
- **Gate:** `pnpm -w build`, `pnpm -w typecheck`, `pnpm -w lint` (0 errors), and `pnpm -w test` (**351 tests green**, semantic line coverage **95.63%**, broker **95.2%**, audit **100%**, pack-kit **95.18%**, Milestone 1 scripted eval 100% with 0 cross-tenant options).

## Step 2 — query capabilities v2, part 2 (2026-12-02)

- **Catalog retrieval (11 §8):** implemented deterministic lexical scoring (`packages/semantic/src/retrieval/index.ts`) using BM25 (`k1=1.2, b=0.75`), phrase/synonym boosts, character-trigram Jaccard typo matching (`≥ 0.5`), value-hit boosts (including server-side sensitive value matching without prompt exposure), `fullCatalogBelow` bypass, and always-included rules (previous request items, ratio numerator/denominator, first time dimension). Retrieval summary attached to `ProvenanceBlock.retrieval` (`packages/shared/src/blocks.ts`, regenerated schemas) and audit payloads.
- **Per-tenant few-shot synthesis (11 §7.4):** implemented `synthesizeFewShots` (templates S1–S8, cached per `(layer, version, tenant, curatedPath)`) and `validateCuratedFewShots` in `packages/semantic/src/fewshot/index.ts`.
- **Prompt v2 & full-catalog retry (11 §7.2, §7.5):** updated `planner.system.md` (fiscal, compare-to, `is_null`/`is_not_null`, domain-free) and `packs/sql/src/catalog-text.ts` (weekStart, fiscal start month, dataset label/description, subset support, sensitive/many-values wording). `apps/core/src/loop/planner.ts` retries once with `fullCatalogText()` when a truncated catalog yields `cannot_answer`; `runs.llm` records `promptTokens` and `retrievalRetry`.
- **New demo eval items & metrics (12 §3.6, 11 §8.4):** added 3 fiscal (`q069`–`q071`) and 3 compare (`q072`–`q074`) golden items to `evals/demo-ops.yaml` (74 total), and 2 compare follow-ups (`f11`, `f12`) to `evals/followups.yaml` (12 total). `apps/cli/src/eval/{types,runner,report}.ts` now report `retrievalRecall`, `retrievalRetryRate`, and p50/p95 `promptTokens`.
- **Tests:** added `packages/semantic/test/retrieval.test.ts` (80 metrics / 60 dimensions, 30 questions ≥ 98% recall@K, typos, value-hit boost, always-included rules, determinism), `packages/semantic/test/fewshot.test.ts` (validity/compile, similarity < 0.8, 11 §11.6 leak test, S5 skip, curated validation), and `apps/core/test/step2b.int.test.ts` (full-catalog retry and krishi vs sahyadri few-shot isolation).
- **Tests changed because a contract changed:** `packs/sql/test/sql-pack.int.test.ts` updated sensitive placeholder assertion to `"(sensitive: values are not shown; use the user's words)"` (11 §7.2).
- **Gate:** `pnpm -w build`, `pnpm -w typecheck`, `pnpm -w lint` (0 errors), and `pnpm -w test` (**360 tests green**, semantic line coverage **96.28%**, Milestone 1 + new Step 2 demo scripted eval **100%** with 0 cross-tenant options). Step 2 is complete.

## Step 3 — onboarding toolkit (2026-12-02)

- **Schema v2 & `@wingman/semantic` exports:** added optional `overrideReason` to metrics and dimensions (`packages/semantic/src/{types,schema-v2}.ts`) and exported `graph.ts` and `rules.ts` from `@wingman/semantic`.
- **New workspace package `@wingman/onboarding`** (`packages/onboarding/`, depending only on `semantic`, `broker`, `llm`, `pack-kit`, `shared`, `pg`, `yaml`, `typebox`, `canonicalize` — never `core`; coverage threshold ≥ 85% lines):
  - `src/patterns.ts` (12 §2.5): 8 value patterns (`email`, `indian_mobile`, `pan`, `aadhaar`, `ifsc`, `card_number`, `passport_in`, `ipv4`) and sensitive-by-default column classification (`excluded`, `sensitive`, `open`), with whole-token matching for short tokens so identifiers such as `rating` and `replacement_cost` are not misclassified.
  - `src/labels.ts` (12 §2.6): 126-entry abbreviation table, camelCase/snake_case identifier humanizer, metric label rules, and unique entity aliases.
  - `src/source.ts` (12 §2.1–2.3, §2.8): `addSourceConfig` (confidential vs standard path, `urlEnv` only), `introspectDatabase` (metadata-only, default framework/audit/partition excludes + `--include`/`--exclude`, policy names/commands without expressions), `profileDatabase` (read-only transaction, tenant setting in `shared_rls`, sampled counts only, never `pg_stats`, never cell values), `generateRlsScript` (`PERMISSIVE` + `RESTRICTIVE` guard policies, `security_invoker = true` on tenant views, partition SELECT revokes), `applyRlsScript` (refuses unless `trial: true` and `WINGMAN_TRIAL_APPLY_APPROVED=1`), and `checkSource` (connection, role check v2, live lint, `verifyUnique`, `pg_stat_user_tables` `ANALYZE` check).
  - `src/draft.ts` (12 §2.4, §2.6): deterministic v2 layer drafter with YAML `# evidence:` and `# NEEDS DECISION:` annotations, plus metadata-only `--label-with` (`labelDraftWithModel`: per-entity strict structured output, 1 retry, `# label-with failed` fallback, never sends values, profile numbers, or excluded columns).
  - `src/{lint,diff}.ts` (12 §2.7): `lintLayer` (missing `sensitive`, excluded column guard with `overrideReason`, `NEEDS DECISION` count, duplicate synonyms, label collisions, live cardinality warning, global tables, base-filter/ratio notes) and `diffLayers` (field-level semantic diff + `--evals` impact report).
  - `src/eval-tools.ts` (12 §2.11): `buildEvalTemplateCsv` and `importEvalCsv` (`origin: real`, `TODO` placeholders, `2:1` dev/holdout split).
- **CLI & eval runner integration:** wired `wingman source add|introspect|profile|check|rls-script`, `wingman layer draft|lint|diff|approve|migrate`, `wingman fewshot synth`, and `wingman eval template|import` in `apps/cli/src/{main,commands}.ts`. Updated `apps/cli/src/eval/{sets,preflight,types,runner,report}.ts` to skip `TODO` items and count them as `notYetSpecified`.
- **12 §2.9 draft-quality exit test on `demo_ops`** (`packages/onboarding/test/draft-quality.int.test.ts`):
  - **Entities matched by table:** **6/6 (100%)** (target ≥ 80%)
  - **Joins matched by column pairs:** **5/5 (100%)** (target ≥ 80%)
  - **Tenancy:** `shared_rls` with `operator_id`; `ops.operators` treated as tenant table, not a join target
  - **Unfiltered aggregate metrics matched by `(table, agg, column)`:** **9/9 (100%)** (target ≥ 80%); **added by hand: 12** (filtered/ratio/expression metrics)
  - **Classifications & leaks:** `pilots.name` classified `sensitive`, `incidents.notes` classified `excluded`, and neither `SENTINEL_PILOT` nor `SENTINEL_NOTE` appears in `catalog.json`, `profile.json`, draft YAML, or labelling calls.
- **Tests added:** `packages/onboarding/test/{patterns,labels,lint-diff,draft-quality.int}.test.ts` (15 tests, **90.06%** line coverage) and `apps/cli/test/eval-todo.test.ts` (2 tests).
- **Gate:** `pnpm exec tsx scripts/vocab-check.ts` (**0 hits**), `pnpm -w build`, `pnpm -w typecheck`, `pnpm -w lint` (0 errors), `pnpm -w test` (**377 tests green** across all 12 packages), and scripted eval **100%** (74/74, 15/15 refuse, 12/12 follow-up, 0 cross-tenant options). Step 3 is complete.

## Step 4 — real-data safety (2026-12-02)

- **Remote-model guard (11 §10.2):** added `REMOTE_MODEL_FORBIDDEN` (`403`) in `packages/shared/src/errors.ts` and host locality classification in `packages/shared/src/model-locality.ts` (`isLocalModelHost`, `parseLocalModelHosts`, `assertModelAllowed`, covering loopback, RFC 1918, link-local/ULA IPv6, `host.docker.internal`, `.local`/`.internal`, and `WINGMAN_LOCAL_MODEL_HOSTS`). Wired into `apps/core/src/config.ts`, `boot.ts` (pre-migration startup refusal), `loop/loop.ts` (runtime check before every planner call), and `apps/cli/src/commands.ts` (`layer draft --label-with`).
- **Cost guard (11 §10.3):** `packages/broker/src/run.ts` runs `EXPLAIN (FORMAT JSON)` inside the same read-only, tenant-scoped transaction whenever `limits.maxCost` is set, enforces `Plan["Total Cost"] <= maxCost` (else throws `QUERY_TOO_EXPENSIVE` 422), and attaches `explainCost` to `QueryRows` and error details. Added `runs.explain_cost` column + forward migration `0002_explain_cost.sql` (`apps/core/src/db/{schema,migrations/0002_explain_cost}.*`) and persisted `explainCost` from `loop.ts`. Updated `packs/sql/src/query-metric.ts` and regenerated `packs/*/schemas/tool-result.json` via `pnpm gen:schemas`.
- **Confidential source & dump hygiene (11 §10.1, 12 §4.1):** created `scripts/check-confidential.ts` (fails on tracked files > 5 MB, dump/CSV/archive extensions, `confidential: true` outside `deploy/*/local/`, and tracked confidential source id references outside `docs/evals/models.md` and `docs/trials/<id>/report.md`), added `trial-pg` (`postgres:18-alpine`, profile `trial`, port `55433`, volume `wingman-trial-data`) in `infrastructure/dev/compose.yml`, and created `scripts/trial-purge.sh` (dry-run by default; requires `--yes`).
- **Confidential eval report redaction (11 §10.4):** `apps/cli/src/eval/{types,runner,report}.ts` route confidential eval reports under `reports/local/<sourceId>/` and redact all cell values, options, and filter literal values from both JSON and Markdown failure blocks, keeping only question, request shape/filter counts, `$n` SQL placeholders, column names, row counts, and differing cell count.
- **Tests added:** `packages/shared/test/model-locality.test.ts` (22 tests), `packages/shared/test/check-confidential.test.ts` (2 tests), `packages/broker/test/cost-guard.int.test.ts` (1 test), `apps/core/test/step4.int.test.ts` (2 tests), and `apps/cli/test/report-redaction.test.ts` (1 test).
- **Gate:** `pnpm exec tsx scripts/vocab-check.ts` (**0 hits**), `pnpm exec tsx scripts/check-confidential.ts` (**0 violations**), `pnpm -w build`, `pnpm -w typecheck`, `pnpm -w lint` (0 errors), `pnpm -w test` (**405 tests green** across all 12 packages), and scripted eval **100%** (74/74, 0 cross-tenant options). Step 4 is complete.

---

### Step 5 — Trial 1: Pagila, Real-Model Evals, Retrieval Experiment, and Pending Dump Intake (`STOP B`, 2026-12-03)

- **Pagila source onboarding (`12 §3`):**
  - Added [pagila-fetch.sh](file:///d:/PDRL/ai%20agent/scripts/pagila-fetch.sh) and [third-party.md](file:///d:/PDRL/ai%20agent/docs/third-party.md) pinning `xzilla/pagila` at commit `fc7a86771a7ff213597139942f1f57c36125d37d` (PostgreSQL License). Loaded locally into `pagila` on `wingman-dev-postgres-1`, disabled event trigger `welcome_message` per STOP A approval, ran `ANALYZE`, created `wingman_pagila_reader` via `rls-script --apply`, and bound single-tenant `rentco` (`en-US`) in `deploy/dev/tenants.yaml` with `deploy/dev/sources/pagila.yaml` (`trial: true`).
  - Authored and approved `deploy/dev/semantic/pagila.yaml` (`v2026-12-02.1`, `America/New_York`, Sunday week start, July–June fiscal year, 16 entities incl. `rental -> legacy.rental` and `customer_*`/`store_*` role geography, 15 joins with `payment_rental` & `film_to_film_category` `verifyUnique: true`, 10 metrics, 11 dimensions). `wingman source check pagila` passed (`0` duplicate join keys).
  - Recorded drafting effort in `docs/trials/pagila/effort.md`: `107 -> 52` approved items (`layer diff`), `55 NEEDS DECISION` markers, `llama3.2:3b` `--label-with` structured acceptance `10/26` (16 heuristic fallbacks), ~45 min review.
- **Generic bug fixes uncovered during Pagila:**
  - `packages/semantic/src/compile.ts`: added `needsTextCast()` so fixed-width PostgreSQL `character(N)` / `bpchar` columns cast to `::text` in both `compile` and `compileAllowedValues`, eliminating trailing-space mismatch on `language.name` (`character(20)`), with regression test in `packages/semantic/test/compile.test.ts`.
  - `packages/onboarding/src/source.ts`: quoted view column identifiers with spaces (e.g. `"zip code"`), skipped materialized views safely during profiling, wrapped table queries in `SAVEPOINT`, and fixed `applyRlsScript` dollar-quoting.
  - `packages/llm/src/ollama.ts`, `apps/core/src/boot.ts`, `apps/cli/src/`: added `WINGMAN_OLLAMA_NUM_CTX` (allows `4096` on 6 GB VRAM laptops; default `8192` preserved), `WINGMAN_RETRIEVAL_OVERRIDE`, skipping `trial: true` sources whose env URL is unset in standalone core boot, `--fewshot none` CLI support for PowerShell, and `wrongAnswerRate` + `fullCatalogRetries` columns in Markdown eval summaries (`apps/cli/src/eval/report.ts`).
- **Contract-change test updates (10 §5):**
  - `apps/core/test/sources.test.ts`: updated expected dev deployment count from 1 source / 3 tenants to 2 sources (`demo-ops`, `pagila`) / 4 tenants (`krishi`, `sahyadri`, `vidarbha`, `rentco`).
  - `apps/core/test/step2b.int.test.ts` & `apps/core/test/step4.int.test.ts`: filtered `tenants.yaml` copy to `demo-ops` tenants in isolated `tempDeploy` dirs that only mount `demo-ops.yaml`.
- **Pagila eval results (`evals/pagila/`: 64 golden [39 dev, 25 holdout], 14 refuse, 9 followups, `--fewshot none`):**
  - `scripted`: **100.0% (64/64)** accuracy, **100.0%** coverage, **0.0%** wrong-answer rate, **100.0%** refuse, **100.0%** follow-ups, **0** cross-tenant options.
  - GPU inference (`ollama/ollama:0.40.18` Docker `--gpus all`, `WINGMAN_OLLAMA_NUM_CTX=4096`, `--repeat 3`, RTX 4050 6 GB):
    - `qwen2.5-coder:7b` (full catalog): **80.4%** (135/168; dev **87.0%**, holdout **68.3%**), **87.5%** cov, **17.2%** wrong-answer rate, **85.7%** refuse, **87.5%** follow-ups, **2,742/7,050 ms** plan, `18%/82%` CPU/GPU (4,218 MiB).
    - `qwen2.5-coder:7b` (`retrieval` override `fullCatalogBelow=0, max=8`): **76.2%** (128/168), **87.5%** cov, **20.8%** wrong-answer rate, **92.9%** refuse, **98.2%** retrieval recall@K, **51** full-catalog retries (19.5%), p50 prompt tokens **2,167** (vs 2,415), **3,202/8,199 ms** plan.
    - `llama3.2:3b`: **42.9%** (36/84), **43.8%** cov, **25.0%** wrong-answer rate, **78.6%** refuse, **16.7%** follow-ups, **1,100/4,430 ms** plan, `100% GPU` (2,678 MiB).
    - `gemma3:4b`: **22.6%** (26/115), **59.9%** cov, **46.4%** wrong-answer rate, **85.7%** refuse, **0.0%** follow-ups, **1,757/7,351 ms** plan, `100% GPU` (3,870 MiB).
  - Written: `docs/trials/pagila/report.md`, `docs/trials/pagila/effort.md`, `docs/evals/models.md` (licence & capability matrix + Pagila results), and continuation handoff `docs/build/HANDOFF-M2-CONTINUE.md`.
- **Read-only confidential dump intake (no restore, no data rows read, zero confidential names):**
  - `pdrl-trial-1`: PostgreSQL `pg_dump` custom 16.15, 7.14 MiB, extension `uuid-ossp`, 1 schema, 59 tables, 456 columns, 0 views, 0 RLS/policies, 0 triggers, 0 event triggers, 5 naive + 50 `timestamptz` columns.
  - `pdrl-trial-2`: PostgreSQL `pg_dump` custom 16.15, 473.53 MiB, extension `uuid-ossp`, 1 schema, 96 tables, 765 columns, 0 views, 0 RLS/policies, 2 functions, 0 triggers, 0 event triggers, 12 naive + 73 `timestamptz` columns.

---

# Parallel build (Claude + Antigravity), from 2026-12-07

Plan: `docs/agents/PARALLEL-PLAN.md`; who does what: `docs/agents/BOARD.md`; per-agent logs: `docs/agents/log-claude.md`, `docs/agents/log-antigravity.md` (folded here at the end of each wave).

## Wave 0 — finish Milestone 2 and set up for parallel work (2026-12-07)

**Antigravity** (branches `ag/T2.15a-model-comparison`, `ag/T2.15b-adrs`, `ag/T2.15c-onboarding-guide`):
- **T2.15a model comparison** (12 §6) on demo-ops v2 and Pagila, `--repeat 3`, adding `phi4-mini` (Microsoft, MIT) as a non-Chinese candidate; licence and capability matrix; a warm-latency / prompt-prefix KV-cache experiment; hardware recommendation table. All in `docs/evals/models.md`. 0 cross-tenant options in every run.
- **T2.15b** ADR-117 and 119–124.
- **T2.15c** `docs/guides/onboard-a-database.md`, verified by reproducing the Pagila lint (0 errors), `source check` (OK, 0 duplicate join keys) and the scripted eval (100%).
- Filed a request for Claude: put the few-shots before the retrieved catalog in the planner prompt (11 §7.2); measured −807 ms warm plan p50 on demo-ops with retrieval on.

**Claude** (branches `claude/W0-logs`, `claude/W0-ci`, `claude/T2.15b-adrs`, `claude/W0-runtime-api-contract`):
- `docs/agents/log-claude.md`.
- **GitHub Actions CI** (`.github/workflows/ci.yml`): build, typecheck, lint and test on ubuntu-latest with Testcontainers. First run on `f808ff6` passed from a clean checkout with `--frozen-lockfile`.
- **T2.15b** ADR-114, 115, 116, 118. ADR-116 records a known gap: broker transaction strings and role-check queries are still inline in `packages/broker`; they move behind `Dialect` with the second dialect.
- **Chat runtime API v1 contract** (`docs/contracts/runtime-api-v1.md`, schemas `packages/shared/src/runtime-api.ts`, 13 fixtures in `docs/contracts/runtime-v1/` validated by `packages/shared/test/runtime-api.test.ts`). New problem code `NOT_FOUND`; new SSE events `step` and `run.cancelled`. Decisions for review in the contract's §6 (answers stored for history; bearer-token auth only).

**Review of Antigravity's Wave 0 commits (Claude):** docs only, no code. One fix filed in BOARD: `docs/evals/models.md` and `docs/trials/pagila/report.md` link with absolute `file:///d:/PDRL/ai%20agent/...` URLs, which break for every other reader; use relative links.

**Gate:** build, typecheck, lint (0 errors, 10 accepted warnings), tests green on every merge (406 before the contract, 421 after); CI green on GitHub.

## Final report — Milestone 2 (STOP D, 2026-12-07)

### What was built

Wingman now works on a database it has never seen, with an onboarding toolkit that drafts the semantic layer. Milestone 2 deliverables:

| Area | What | Where |
|---|---|---|
| Layer v2 | Role entities, composite keys, base filters, value labels, verified-unique joins (checked at boot per tenant), item status and approval stamps, six time-column types, multi-column dimensions; `layer migrate` | `packages/semantic`, ADR-114 |
| Calendar and locale | Any IANA zone with DST, any week start, fiscal years and labels, per-tenant locale | `packages/semantic/src/calendar.ts`, ADR-118 |
| Tenancy | `single` and `shared_rls`; source registry; tenant bindings; one broker per source; reader-role check v2 | `apps/core/src/sources.ts`, `packages/broker`, ADR-115 |
| Dialect | `Dialect` interface, PostgreSQL with FILTER and CASE paths | `packages/semantic/src/dialect`, ADR-116 |
| Questions | Compare-to (previous period, same period last year), fiscal tokens and grains, `is_null`/`is_not_null`; planner schema v2 | `packages/semantic`, `packs/sql`, ADR-119 |
| Prompt | Deterministic lexical retrieval with full-catalog retry; per-tenant synthesized few-shots | `packages/semantic/src/{retrieval,fewshot}`, ADR-117, ADR-124 |
| Domain-free core | Vocabulary check in `pnpm test`, 0 hits; playground, help and eval runner driven by config | `scripts/vocab-check.ts` |
| Onboarding toolkit | `source add/introspect/profile/check/rls-script`, `layer draft/lint/diff/approve/migrate`, `fewshot synth`, `eval template/import`; sensitive-by-default classification; metadata-only model labelling | `packages/onboarding`, `apps/cli`, ADR-120, ADR-121 |
| Real-data safety | Confidential sources and `check-confidential`, remote-model guard, EXPLAIN cost guard, report redaction | ADR-122, ADR-123 |
| Trial 1 | Pagila: approved layer, 64 golden / 14 refuse / 9 follow-up, scripted 100%, real-model results | `deploy/dev/semantic/pagila.yaml`, `evals/pagila/`, `docs/trials/pagila/` |
| Docs | ADR-114…124, onboarding guide, model comparison | `docs/adr`, `docs/guides`, `docs/evals/models.md` |

### Definition of done (10 §6)

- [x] Node 24.23.0 and Testcontainers 12.2.2; the clean-clone gate passes (GitHub Actions, ubuntu-latest, `--frozen-lockfile`).
- [x] Demo layer on schema v2 (`2026-12-01.1`); scripted eval 100% on accuracy, coverage, refusals and follow-ups with 0 cross-tenant options, including the 12 §3.6 fiscal and compare items (74 golden, 15 refuse, 12 follow-up).
- [x] Pagila: approved v2 layer (`2026-12-02.1`); 64 golden, 14 refuse, 9 follow-up; scripted 100%; real-model results committed.
- [ ] **PDRL trial: blocked at STOP C.** Read-only intake of both dumps is done (counts only); restore, layer and evals wait for the human's 12 §4.3 answers.
- [x] Vocabulary check: 0 hits, inside `pnpm test`.
- [x] Retrieval recall@K: 100% on demo-ops and on Pagila with the full catalog, 98.2% on Pagila with retrieval forced (`max=8`); prompt tokens p50/p95 reported per run.
- [~] 11 §11 test lists: implemented and green as recorded in Steps 1–4 above; not re-audited item by item for this report. Line coverage: semantic 96.3%, broker 95.4%, pack-kit 95.2%, audit 100%, onboarding 89.6% (all ≥ 85%).
- [x] Tenant isolation, SQL safety and leak suites, with the 11 §11.4–11.6 extensions, pass.
- [~] Onboarding guide exists and its Pagila reproduction was verified by Antigravity on the development machine, not on a clean machine.
- [x] ADR-114…124 exist with the 11 §12 titles.
- [x] This report.

### Onboarding effort per trial

| Trial | Drafted → approved items | `NEEDS DECISION` markers | Model labels accepted | Review time |
|---|---|---|---|---|
| Pagila | 107 drafted → 52 approved (16 entities, 15 joins, 10 metrics, 11 dimensions) | 55 | 10/26 entities (`llama3.2:3b`; 16 heuristic fallbacks) | ~45 min, excluding toolkit bug fixes and eval authoring |
| PDRL trial 1 | — (blocked at STOP C) | | | |

Details: `docs/trials/pagila/effort.md`.

### Wrong-answer rate per model and dataset (wrong ÷ in-scope, `--repeat 3`)

| Model (licence, origin) | demo-ops v2: accuracy / coverage / **wrong** | Pagila: accuracy / coverage / **wrong** | Plan p50 |
|---|---|---|---|
| `qwen2.5-coder:7b` (Apache-2.0, China) | 90.4% / 98.6% / **9.5%** | 80.4% / 87.5% / **17.2%** | 2.7–3.3 s |
| `phi4-mini` (MIT, USA) | 70.3% / 65.3% / **19.4%** | 32.4% / 53.1% / **35.9%** | 1.6–1.8 s |
| `llama3.2:3b` (Llama 3.2 Community, USA) | 62.8% / 93.2% / **34.7%** | 42.9% / 43.8% / **25.0%** | 1.1–1.3 s |
| `gemma3:4b` (Gemma Terms, USA) | 47.8% / 93.2% / **48.6%** | 22.6% / 59.9% / **46.4%** | 1.8 s |
| scripted | 100% / 100% / **0%** | 100% / 100% / **0%** | — |

Hardware: RTX 4050 Laptop 6 GB, Ollama 0.40.18 in Docker, `num_ctx` 4096. Pagila runs were zero-shot for curated few-shots (`--fewshot none`; synthesized few-shots on).

### Recommendation: model and hardware

- **Ship default:** `qwen2.5-coder:7b` (Q4_K_M) — the only measured model with a single-digit wrong-answer rate on the demo data. On an unseen schema (Pagila) it reaches 80.4% with 17.2% wrong answers, which is **not yet pilot-ready**: Pagila holdout accuracy is 68.3%.
- **Non-Chinese option:** `phi4-mini` (MIT) is the best non-Chinese model that fits 6 GB, but its wrong-answer rate (19–36%) is too high to ship as the planner.
- **Hardware:** a single server GPU with ≥ 24 GB (L4 / A10G / RTX 4090 class) so 14B–24B models run fully in VRAM. Candidates to benchmark first: Phi-4 14B (MIT), Mistral-Small-24B (Apache-2.0), Qwen2.5-Coder-14B (Apache-2.0). Not measured on this machine. CPU-only is not suitable for interactive chat.
- **Before any customer pilot:** measure the server-GPU candidates on demo-ops, Pagila and the PDRL trial, and require a wrong-answer rate below 10% on the holdout split of each.

### Deviations from the briefs

1. `apps/core` skips a `trial: true` source whose URL variable is unset, so standalone test runs work without the trial database.
2. `WINGMAN_OLLAMA_NUM_CTX` (default 8192) and `WINGMAN_RETRIEVAL_OVERRIDE` added for 6 GB GPUs and retrieval experiments.
3. The broker's transaction strings and role-check queries are not yet behind `Dialect` (ADR-116).
4. The planner prompt still puts the retrieved catalog before the few-shots; 11 §7.2 wants the stable prefix first. Fix scheduled (BOARD request from Antigravity).

### Known gaps

- PDRL trial (T2.14) blocked at STOP C.
- Golden items of Milestone 1 and Milestone 2 are still `reviewed: false` (human review, `docs/review/m1-golden-review.md`).
- Unsupported question classes found on Pagila: many-to-many attribution, durations between two timestamps, two time roles on one entity, share of total and per-group top-N, full-text search (`docs/trials/pagila/report.md` §5).
- Real-model accuracy on unseen schemas (above).

### Top risks for Release 1

1. **Accuracy on real schemas with a shippable model.** Mitigation: server-GPU model benchmark before pilots; clarification over guessing; per-tenant few-shots.
2. **Parallel-agent drift.** Two agents on one `main`: contracts first, review before merge for security work, CI on every push.
3. **Human gates on the critical path:** STOP C (real data), Microsoft/Google test tenants (Wave 2), Windows VM (Wave 3), signing keys (Wave 4).

## Wave 1 — dependencies added (CLAUDE.md rule 5)

| Package | Version | Licence | Why | Where |
|---|---|---|---|---|
| @duckdb/node-api (+ @duckdb/node-bindings and its platform package) | 2.0.1-r.1 (`npm view` 2026-12-07) | MIT | The executor's locked, in-memory SQL engine for calculations (T3.01/T3.02, FR-CALC-02); prebuilt for Windows, Linux glibc and musl. Listed in REUSABLE-SOURCES §10 | `apps/executor` |
| node (base image) | 24.23.0-alpine, pinned by digest `sha256:c20202e3…a54` | MIT (Node.js); Alpine packages under their own licences | Executor container base | `apps/executor/Dockerfile` |
| jose | 6.3.0 (no dependencies; `npm view` 2026-12-07) | MIT | Verify the host's signed identity assertions (JWS/JWT, EdDSA and ES256) for T3.04; also used by the Node identity-bridge reference code. Listed in REUSABLE-SOURCES §4 | `packages/identity` |
| jose | 6.3.0 (no dependencies; `npm view` 2026-12-07) | MIT | Verify the host's signed identity assertions (JWS/JWT, EdDSA and ES256) for T3.04; also used by the Node identity-bridge reference code. Listed in REUSABLE-SOURCES §4 | `packages/identity` (runtime); `apps/core` (dev only: tests sign assertions) |
| PyJWT, cryptography (Python, CI only) | 2.10.1, 46.0.1 (the versions on the dev machine) | MIT; Apache-2.0 or BSD | Test-only: CI installs them in a venv so `packages/identity/test/bridge.test.ts` checks the Python identity-bridge reference code. Not a product dependency | `.github/workflows/ci.yml` |
| react, react-dom (+ @types/react, @types/react-dom) | 19.3.1 (19.3.3, 19.3.0; `npm view` 2026-12-08) | MIT | UI runtime for the chat web app and admin console (T3.06–T3.08, T3.13) | `apps/web`, `apps/console` |
| vite, @vitejs/plugin-react | 8.3.8, 6.3.1 (`npm view` 2026-12-08; vite 8.3.8 shared with vitest) | MIT | Browser build and dev-server proxy for the chat web app, widget bundle and admin console (T3.06, T3.12, T3.13) | `apps/web`, `apps/console` |
| @assistant-ui/react | 0.15.38 (`npm view` 2026-12-08) | MIT | Headless/composable React chat thread & external-store runtime primitives (T3.06–T3.08; REUSABLE-SOURCES §3, without Assistant Cloud) | `apps/web` |
| react-markdown | 10.1.0 (`npm view` 2026-12-08) | MIT | Safe Markdown renderer with raw HTML disabled by default for assistant `text` blocks (T3.07; REUSABLE-SOURCES §10) | `apps/web` |
| maplibre-gl | 6.21.0 (`npm view` 2026-12-08) | BSD-3-Clause | GeoJSON points/tracks/polygons map block renderer with customer/offline vector or raster tiles (T3.03; REUSABLE-SOURCES §10) | `apps/web` |
| vega, vega-lite, vega-embed, vega-interpreter | 6.4.0, 6.5.0, 7.4.0, 2.3.2 (`npm view` 2026-12-08; already in lockfile) | BSD-3-Clause | Validated Vega-Lite chart block rendering with CSP-safe expression interpreter (no `unsafe-eval`, T3.07) | `apps/web` |
| msw, jsdom (+ @types/jsdom), @testing-library/react, @testing-library/dom, @testing-library/user-event, axe-core | 3.0.10, 31.0.1 (30.0.0), 16.3.3, 10.4.2, 14.6.14, 4.14.1 (`npm view` 2026-12-08) | MIT (msw, jsdom, Testing Library); MPL-2.0 (axe-core, dev/test only) | Contract-fixture HTTP/SSE mock server (runtime-api-v1 §7), DOM component tests and automated WCAG/axe accessibility checks (T3.08, T3.13) | `apps/web`, `apps/console` (devDependencies) |

## Wave 1 — notes

- **Rule 13 approval (from `log-antigravity.md`, 2026-12-07, T2.14):** the human approved, for `pdrl-trial-1` only, the restore into the local `trial-pg` container, `rls-script --apply` there, and aggregate-only discovery queries. Nothing else is approved.
- T3.04 and T3.05 were reviewed and approved by Antigravity before merge (BOARD, Reviews wanted).
- T6.05 adds no external dependency (`packages/license` uses node:crypto Ed25519 and the existing `canonicalize`).
| (override) cross-spawn | >=7.1.1 <8 | MIT | T6.08: patched version for GHSA-w3gc-668g-rf8f and two high advisories, reached only through testcontainers (dev) | `pnpm-workspace.yaml` overrides |
| @fastify/websocket (+ ws 8, duplexify, fastify-plugin) | 11.3.8 (`npm view` 2026-12-08) | MIT | The authenticated device channel for the desktop agent (T5.02, FR-CU-01) | `apps/core` |
| lucide-react | 1.94.0 (`npm view` 2026-12-17) | ISC | Interface icons in the redesigned chat app (T7.01) | `apps/web` |
| @fontsource-variable/geist | 5.3.1 (`npm view` 2026-12-17) | OFL-1.1 | The app typeface, served by the core itself (no font CDN, works offline) (T7.01) | `apps/web` |
