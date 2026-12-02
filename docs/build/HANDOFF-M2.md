# Milestone 2 handoff: state on 2026-12-02 and what is left

This file is for the next agent (Antigravity) that continues Milestone 2 of **Wingman** in this repository. It says what has been built, where it is, how to run it, what is left in the exact order of the brief, and the rules that must not be broken. Read it fully before you change anything.

---

## 0. Prompt to give the agent (copy this whole block)

> You are continuing Milestone 2 ("Any database, real data") of Wingman, a self-hosted AI assistant in `D:\PDRL\ai agent` (TypeScript monorepo, pnpm + Turborepo, Windows 11). Another agent finished Step 0 and most of Step 1 and stopped mid-milestone.
>
> 1. Read, in this order and in full: `docs/build/HANDOFF-M2.md` (this handoff), `CLAUDE.md` (rules 1–16, non-negotiable), `docs/build/10-M2-START-HERE.md`, `docs/build/11-M2-CONTRACTS-V2.md`, `docs/build/12-M2-ONBOARDING-AND-TRIALS.md`, then the Milestone 2 part of `docs/build/PROGRESS.md`. The Milestone 1 briefs `docs/build/00`, `01`, `02` still apply where 10–12 don't change them; where they conflict, 10–12 win.
> 2. Work on branch `wingman/m2-any-database` (already checked out). Do not create a new branch, do not rewrite history, do not push anywhere (there is no remote).
> 3. Continue from "§4 Remaining work" of the handoff, in that order. Commit after every sub-step that leaves the tree green (conventional commits), and append a PROGRESS.md entry at the end of every step (what changed, decisions, deviations, tests changed because a contract changed).
> 4. After each of 11 §6 and §7, the Milestone 1 scripted eval must still be 100% with 0 cross-tenant options (`apps/cli/test/eval.int.test.ts` checks it inside `pnpm -w test`).
> 5. Stop and wait for the human at STOP B (end of Step 5), STOP C (Step 6, before any model sees the dump) and STOP D (end of Step 7), and whenever 10 §5 "Also stop and ask" applies. Do not invent answers to STOP questions.
> 6. Never break CLAUDE.md rules 11–16 (confidential data, no DDL/DML on customer sources, no customer data to remote models). If a task seems to need it, stop and ask.

---

## 1. Project in one paragraph

Users ask plain-language questions about a company database. A local LLM (the "planner") turns the question into a **metric request** (JSON, never SQL). Deterministic code validates the request against an admin-approved **semantic layer** (YAML), compiles it into parameterised SQL, runs it read-only through the **broker** with PostgreSQL row-level security per tenant, and returns a sentence, KPI/table/chart blocks, the SQL and provenance over SSE, with a hash-chained audit log. Milestone 1 did this on a synthetic demo database (`demo_ops`). Milestone 2 makes it work for **any** relational database (Pagila, then a real PDRL dump) and adds an onboarding toolkit that drafts a layer from database metadata.

Layout:

```text
apps/core        Fastify server, agent loop, sources/tenants loader, SSE, dev identity, playground (public/dev)
apps/cli         the `wingman` CLI (demo seed, db check-role, pack validate, audit verify, eval)
packages/shared  errors (RFC 9457), blocks, dataset, catalog types, clock, logger, Ajv
packages/semantic  layer v2 schema/loader/rules, calendar, dialect (postgres), compiler, validator, planner schema, migrate
packages/broker  read-only runner, per-source Broker, reader-role check
packages/llm     model clients (ollama, openai_compat, anthropic stub, scripted)
packages/pack-kit  pack manifest + runtime contracts
packages/audit   hash-chained audit
packages/demo    synthetic demo data + Testcontainers helper (the only package allowed domain words)
packs/sql        Database Q&A pack (planner prompt, query_metric tool, answer sentence)
packs/charts     chart pack
deploy/dev/      sources/*.yaml, tenants.yaml, semantic/demo-ops.yaml
evals/           demo-ops.yaml (68 golden), refuse.yaml, followups.yaml, fewshot.yaml
scripts/         vocab-check.ts, gen-pack-schemas.ts
docs/build/      briefs 00–02, 10–12, PROGRESS.md, this file; docs/adr ADR-101…113; docs/review/m1-golden-review.md
```

---

## 2. Environment (Windows 11, this machine)

| Thing | State / how |
|---|---|
| Node | **v24.23.0** is installed in `%APPDATA%\nvm\v24.23.0` but the machine default is still 22.14 until the human runs `nvm use 24.23.0` in an admin console. Until then, put it first on PATH. Git Bash: `export PATH="$(cygpath -u "$APPDATA")/nvm/v24.23.0:$PATH"`. PowerShell: `$env:Path = "$env:APPDATA\nvm\v24.23.0;$env:Path"`. `engines.node` is `>=24.23.0`. |
| pnpm | 10.21.0 (`packageManager` field). Use `pnpm exec tsc` / `pnpm exec vitest`; `npx` fails with the PATH trick. |
| Docker | Docker Desktop must be running (it stops after reboots: start `C:\Program Files\Docker\Docker\Docker Desktop.exe`, wait until `docker info` answers). Integration tests use Testcontainers 12 with `postgres:18-alpine` (it ships `postgres_fdw`). |
| Dev database | `docker compose -f infrastructure/dev/compose.yml up -d` → PostgreSQL on **127.0.0.1:55432** (`infrastructure/dev/.env` has `WINGMAN_PG_PORT=55432` because 5432 is taken). Root `.env` already points the three URLs at 55432. Then `pnpm demo:seed`. |
| Ollama | Local models for real-model evals; Milestone 1 measured `qwen2.5-coder:7b` (chosen) and `llama3.2:3b`. Compose also defines an `ollama/ollama:0.40.18` service. |

### Commands

```text
pnpm i
pnpm -w build
pnpm -w typecheck
pnpm -w lint                     # Biome; 10 warnings (noExplicitAny in tests) are accepted, 0 errors required
pnpm -w test                     # Turbo, concurrency 1, needs Docker; add --continue to see every package's result
pnpm gen:schemas                 # regenerate packs/*/schemas/*.json after ANY change to packages/shared blocks/dataset
pnpm wingman eval --provider scripted          # golden sets in-process; must be 100%
pnpm wingman eval --provider ollama --model qwen2.5-coder:7b --repeat 3
pnpm wingman db check-role [--source <id>] [--json]
pnpm exec tsx --conditions=source scripts/vocab-check.ts --report
```

### Gotchas already hit (save yourself the time)

- **Run single test files with the root config**: `cd packages/x && pnpm exec vitest run --config ../../vitest.config.ts test/file.test.ts`. Without it, workspace packages resolve to stale `dist/` instead of `src/` (the `source` export condition) and you get "X is not a function".
- **Stale pack schemas**: if you change `packages/shared/src/blocks.ts` or `dataset.ts` and forget `pnpm gen:schemas`, every eval item fails with `TOOL_OUTPUT_INVALID`. A pack-kit drift test also fails.
- Turbo stops other packages after the first failure; use `pnpm -w test --continue` when diagnosing.
- `ScriptedModel` keys are `sha256(question + "\n" + previousRequestJson)`; with a function script, get the question with `findPlannerTurn(req.messages)` from `@wingman/llm` (the user message is not the raw question).
- There is no `all_time` relative token; use an absolute range in tests.
- Kill only processes you started (by port/command line); never kill all `node` processes.

---

## 3. What has been done

### Milestone 1 (complete, `9c650a0` on `wingman/m1-walking-skeleton`)

Walking skeleton end to end, scripted eval 100%, real-model calibration, ADR-101…113, final report in PROGRESS.md. **Open human item:** all 68 golden + 10 follow-up items are still `reviewed: false`; the checklist is `docs/review/m1-golden-review.md`.

### Milestone 2 commits on `wingman/m2-any-database`

| Commit | Content |
|---|---|
| `6f18dfe` | Step 0: branch, CLAUDE.md rules 11–16, golden-review checklist, vocabulary baseline, `.gitignore` confidential paths |
| `690c1ad` | STOP A approvals recorded |
| `af74a01` | Toolchain: Node 24.23.0, Testcontainers 12.2.2, @types/node 24 |
| `9563cc7` | 11 §2 layer schema v2 + migrate/approve; 11 §3 calendar (fiscal, week start, DST, locale order); 11 §5 Dialect (PostgreSQL + CASE variant); 11 §6 compiler **basics** |
| `52cb9c2` | 11 §4 sources, tenant bindings, tenancy modes, per-source brokers, locale in tool context, `/health` per source |
| `4025453` | 11 §4.4 reader-role check v2, `WINGMAN_SOURCE_POOL_MAX`, multi-source isolation tests |

**Gate at `4025453`:** typecheck, lint, **317 tests green**, Milestone 1 scripted eval 100% with 0 cross-tenant options.

### STOP A answers (human, 2026-12-01; recorded in PROGRESS)

1. Downloading Pagila from github.com/xzilla/pagila at Step 5 is **approved** (pin a commit; record hash + licence in `docs/third-party.md`).
2. Rule 13 trial approval for the **local Docker copy of Pagila only** (`trial: true`): create `wingman_pagila_reader` and its grants with the generated script, and disable Pagila's login event trigger. **Nothing else is approved.**
3. **No PDRL dump yet** (`WINGMAN_TRIAL_DUMP` unset). Continue Steps 1–5; Step 6 starts when the dump arrives.

### Status by brief section

| Section | Status | Where |
|---|---|---|
| 11 §2 layer v2 (all §2.2 codes, role entities, drafts, approval stamps, contentHash) | **Done** | `packages/semantic/src/{schema-v2,load,rules,types}.ts`, `test/layer-v2.test.ts` |
| 11 §2.4 verified-unique joins | **Partly**: `verifyUnique` accepted at load. **Missing:** the runtime uniqueness query at boot per (source, tenant), disabling the join, `JOIN_UNIQUENESS_VIOLATED`, `/health` degraded, refusal; also in `layer lint`/`source check` | see §4 Step 2 |
| 11 §2.5 value labels | **Partly**: validation maps labels → raw keys, closed set → clarification. **Check/missing:** `valueLabels` on dataset column metadata; table/answer/chart render labels; prompt shows labels | |
| 11 §2.6 `layer migrate`, approve | Logic **done** (`migrate.ts`); CLI commands not yet (Step 3) | |
| Demo layer migrated to v2 | **Done**, version `2026-12-01.1`, fiscal start 4, approved; `evals/demo-ops.yaml` pins it | `deploy/dev/semantic/demo-ops.yaml` |
| 11 §3 calendar + locale | **Done** (37 table tests incl. Feb 29, America/Havana 2026-03-08 skipped midnight). Locale formatting in `packs/sql/src/answer.ts` | `packages/semantic/src/calendar.ts` |
| 11 §4 tenancy, sources, bindings, role check v2, pool size | **Done** | `apps/core/src/sources.ts`, `boot.ts`, `packages/broker/src/{broker,role,run,pool}.ts`, tests `apps/core/test/{sources.test,multi-source.int.test}.ts`, `packages/broker/test/role.int.test.ts` |
| 11 §5 Dialect | **Done** | `packages/semantic/src/dialect/` |
| 11 §6 compiler v2 | **Partly**: time-column types, composite joins, base filters, `count(*)`, `is_null`/`is_not_null`, multi-column dims, enum casts, fiscal/week truncation, value-label binding. **Missing:** compare-to (§6.5), the 20 snapshots of §6.6, property test with compare/fiscal/time types | `packages/semantic/src/compile.ts` |
| 11 §7 planner v2, §8 retrieval | **Not started** | |
| 11 §9 domain-free core | **Not started** beyond the script. `scripts/vocab-check.ts` exists; **28 hits in 7 files** remain (below); it is **not yet** wired into `pnpm test` | |
| 11 §10 real-data safety | Not started | |
| 12 §2 onboarding toolkit | Not started | |
| 12 §3 Pagila, §4 dump, §6 model comparison, ADR-114…124, guide, final report | Not started | |

Current vocabulary hits (`--report`): `apps/core/public/dev/playground.html` 12, `apps/core/src/loop/prompts/planner.system.md` 8, `apps/cli/src/eval/runner.ts` 4 (hard-coded tenant slugs), `apps/cli/src/main.ts` 1, `packages/semantic/src/sensitive.ts` 1 (comment), `packs/charts/src/index.ts` 1, `apps/core/public/dev/playground-render.js` 1.

### Findings to carry forward

- The new role check warns on the demo: no RESTRICTIVE guard policy on tenant tables (`GUARD_POLICY_MISSING`, 12 §2.8) and `wingman_reader` can read `ops.operators`, which the layer doesn't use (`EXTRA_GRANTS`). Warnings only; the Step 3 `rls-script` should emit guard policies.
- Broker hard row ceiling = global `WINGMAN_ROW_CAP` (10000); per-answer cap = source `limits.rowCap` (pack `maxRows`). Keep this split: capping the broker at 1000 would truncate eval expected-result queries.
- Removed env vars (now per source): `WINGMAN_SQL_SEMANTIC_LAYER`, `WINGMAN_SQL_FEWSHOT`, `WINGMAN_STATEMENT_TIMEOUT_MS`, `WINGMAN_MAX_EXPLAIN_COST`. New: `WINGMAN_DEPLOY_DIR` (default `deploy/dev`), `WINGMAN_SOURCE_POOL_MAX` (default 5).
- The SQL pack caches each layer by its path (`packs/sql/src/layer.ts`), so two sources must not share one layer file with different catalogs.
- The eval runner (`apps/cli/src/eval/runner.ts`) takes the layer and broker from the tenant's source, but still hard-codes the three demo slugs and `evals/fewshot.yaml`; generalise it for Pagila (tenants of the golden set's source; few-shot from the source config).

---

## 4. Remaining work, in order

Spec references are to `docs/build/11-…` (§) and `12-…` (12 §). Each step ends with: typecheck + lint + `pnpm -w test` green, a PROGRESS entry, a commit.

### Step 1 (finish): 11 §9 domain-free core

1. Remove every hit listed above:
   - playground example questions from `layer.examples` (served by the core per tenant's source);
   - playground tenant picker from `tenants.yaml` (a dev endpoint listing slugs/names);
   - help answer built from layer `label`, `description`, metric labels and `examples`;
   - planner system prompt with no domain words (domain text comes only from the layer/few-shots);
   - CLI `main.ts`, charts `index.ts`, `sensitive.ts` comment, eval runner slugs.
   - Time zone, locale, units only from layer/tenant config.
2. Wire the check into `pnpm test` through a Vitest wrapper (a fixture tree with one hit per deny-list class fails with the right `file:line`; the real tree passes). Zero hits are required at STOP D.
3. Gate: Milestone 1 scripted eval still 100%.

### Step 2: query capabilities v2 (11 §6–8, 12 §3.6)

1. **Verified-unique joins at runtime (11 §2.4)**: the `GROUP BY … HAVING count(*) > 1 LIMIT 1` check under the reader, tenant set, read-only, statement timeout, once per (source, tenant) at boot; on duplicates or timeout disable the join for that tenant, log `JOIN_UNIQUENESS_VIOLATED` (join name only), `/health` degraded, refuse questions that need it. Integration test per 11 §11.2.
2. **Compare-to (11 §6.5)** in compiler, validator (validity rules → repair, then refuse), dataset metadata (`changeKind`), answer template (up/down/about the same/no data/up from 0), KPI `delta`, grouped-bar chart rule; 11 §3.5 `previousPeriod`/`samePeriodLastYear` are already in `calendar.ts`.
3. **The 20 compiler snapshots of 11 §6.6** and the 500-request property test (placeholders = params, no `;`/`--`/`/*`, identifiers only from the layer).
4. **Planner schema v2 (11 §7.1)**: `compare`, fiscal tokens/grains, `is_null`/`is_not_null`; flat, all fields required and nullable (OpenAI strict compatible); update `padOutput`, the golden padding and tests.
5. **Prompt structure 11 §7.2** (stable prefix first) and validation additions 11 §7.3.
6. **Catalog retrieval 11 §8** (`packages/semantic/src/retrieval/`, deterministic lexical scoring, always-included rules, value-hit boost, `fullCatalogBelow`); measure recall@K ≥ 98% on every golden set and report prompt size per question.
7. **Few-shot synthesis 11 §7.4** (`packages/semantic/src/fewshot/`, per tenant, never another tenant's values) and the full-catalog retry 11 §7.5.
8. **New demo items 12 §3.6** (fiscal and compare questions + compare follow-ups) in the demo sets.
9. 11 §11.3 e2e "compare through SSE" and the few-shot isolation surface of 11 §11.4; leak test 11 §11.6 for synthesized few-shots (krishi never sees Satara, Pune, Nagpur, Wardha).
10. Gate: scripted eval 100% incl. new items, 0 cross-tenant options.

### Step 3: onboarding toolkit (12 §2) — new package `packages/onboarding` + CLI

`source add/introspect/profile/check/rls-script`, `layer draft/lint/diff/approve/migrate`, `fewshot synth`, `eval template/import`, sensitive-by-default classification (12 §2.5), metadata-only model labelling (12 §2.6, rule 14), `rls-script` with RESTRICTIVE guard policies (12 §2.8). Exit: toolkit tests green and `layer draft` on the demo database meets 12 §2.9. Line coverage ≥ 85% for the new module. 11 §11.6 leak test for `layer draft --label-with scripted`.

### Step 4: real-data safety (11 §10, 12 §4.1)

Confidential sources (storage paths under git-ignored `local/` dirs, `check-confidential`), remote-model guard (host classification table, ≥ 15 hosts in tests), cost guard (EXPLAIN, `QUERY_TOO_EXPENSIVE`, cost stored on the run row), report redaction (no cell values in confidential reports), dump hygiene.

### Step 5: Trial 1, Pagila (12 §3) → **STOP B**

Download at a pinned commit (approved), load into a local Docker database, `trial: true`, reader role + grants via the generated script and disable the login event trigger (approved). Draft → approved layer with an effort log; the 12 §3.4 checklist; `evals/pagila/` with ≥ 60 golden, ≥ 12 refuse, ≥ 8 follow-up; scripted eval 100%; real-model results; `docs/trials/pagila/report.md` (12 §5). **Stop for the human.**

### Step 6: Trial 2, the PDRL dump (12 §4) — only when `WINGMAN_TRIAL_DUMP` is set

Intake (no restore) → questions 12 §4.3 → restore → `layer draft` → **STOP C** (before any model sees it) → golden sets, evals, data-quality notes. Everything confidential stays outside git. **Never run `trial-purge` or delete anything of the human's.**

### Step 7: model comparison, docs, final report (12 §6) → **STOP D**

≥ 3 local models incl. ≥ 2 not of Chinese origin, with licence notes, on all datasets; ADR-114…124 (titles in 11 §12); `docs/guides/onboard-a-database.md`; the final report in PROGRESS (Milestone 1 structure + onboarding effort per trial, wrong-answer rate per model and dataset, model + hardware recommendation). Check every box of 10 §6.

---

## 5. Rules that must hold (short form; `CLAUDE.md` is authoritative)

- Model output never becomes SQL text, identifiers, paths, URLs or code; identifiers come only from the approved layer; values are bind parameters.
- Every customer-data query goes through the broker (read-only transaction, statement timeout, row cap, tenant via `set_config(setting, key, true)`).
- No row values in logs or LLM prompts from customer databases; logs carry IDs, counts, digests, timings.
- Default deny: unknown tenant/metric/value → refuse or ask.
- New runtime dependency → a PROGRESS line (name, version, why, licence) after `npm view`.
- Errors are RFC 9457 problems with stable codes (`packages/shared/src/errors.ts`); time only via `Clock`; TypeBox + Ajv (no zod); UUIDv7; strict TS; ESM; named exports; no deep imports across packages.
- Tests come with every change; a bug gets a failing test first.
- Rules 11–16: no domain words in core/packs; never commit or print confidential data; no DDL/DML on customer sources (only the approved local Pagila trial); no customer data to remote models; every layer change through lint + diff, eval sets pin the layer version; a wrong answer is worse than a refusal.
- Don't tune prompts or layers against holdout items; record prompt/layer quality changes in `docs/evals/models.md` with dev-split numbers before and after.

## 6. Human to-dos (not for the agent)

- Review the golden items in `docs/review/m1-golden-review.md`.
- Optionally run `nvm use 24.23.0` in an administrator console to make Node 24 the default.
- Provide the PDRL dump path in `WINGMAN_TRIAL_DUMP` when available, and real staff questions (`questions.csv`) at STOP C.
