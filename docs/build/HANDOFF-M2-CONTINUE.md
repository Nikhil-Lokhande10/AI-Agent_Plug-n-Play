# Milestone 2 Continuation Handoff (Step 5 / STOP B Complete)

This document captures the exact repository state at **STOP B** (end of Step 5: Pagila trial) so the next agent session can pick up seamlessly from **Step 6 (Trial 2: Real PDRL Dumps)** and **Step 7 (Cross-Dataset Model Comparison, ADRs 114–124, Onboarding Guide, Final Report)**.

---

## 0. Prompt to copy-paste into the next agent session

> You are continuing Milestone 2 ("Any database, real data") of **Wingman** in `D:\PDRL\ai agent` (TypeScript ESM monorepo, pnpm 10.21.0 + Turborepo, Windows 11, branch `wingman/m2-any-database`). Steps 0–5 (Toolchain upgrade, Contracts v2, Query v2, Onboarding CLI toolkit, Real-data safety guards, and Trial 1: Pagila) are **100% done and committed** on `wingman/m2-any-database`.
>
> 1. Read in order: `CLAUDE.md` (rules 1–16, non-negotiable), `docs/build/HANDOFF-M2-CONTINUE.md` (this file), `docs/build/10-M2-START-HERE.md`, `docs/build/11-M2-CONTRACTS-V2.md`, `docs/build/12-M2-ONBOARDING-AND-TRIALS.md`, `docs/trials/pagila/report.md`, and the Milestone 2 entries in `docs/build/PROGRESS.md`.
> 2. Two confidential PostgreSQL custom-format dumps (`idms (2)` and `test-ent-db`) are waiting in the repo root (already added to local `.git/info/exclude`, never track or commit them) with read-only schema-only intake reports already written to git-ignored `docs/trials/pdrl-trial-1/local/intake.md` and `docs/trials/pdrl-trial-2/local/intake.md`. **Do NOT restore either dump until the human answers the `12 §4.3` questions presented at STOP B.**
> 3. Follow §3 Remaining work below in exact order. Commit after every sub-step that leaves the tree green, keep `check-confidential.ts` and `vocab-check.ts` at 0 violations/hits, never put table/column/customer names from confidential dumps into tracked files or git commits, and stop at **STOP C** (before any LLM sees confidential data/schema) and **STOP D** (end of Step 7).

---

## 1. Whole-Build Progress Estimate

| Phase | Deliverables | Status | Remaining |
|---|---|---|---|
| **Milestone 1** — Walking Skeleton | D1–D16 (`wingman/m1-walking-skeleton`, `9c650a0`) | **100% done** | 0% |
| **Milestone 2** — Any Database, Real Data | **Steps 0–5 done:** E1–E11 (Node 24, v2 layers, calendar/locale, tenancy/sources, Dialect, compiler v2, planner v2 + retrieval, domain-free core, onboarding CLI, safety/redaction guards, Pagila trial + report) | **~80% done** | **Steps 6–7 remain:** Trial 2 on real PDRL dump(s) (E12), cross-dataset model comparison (`demo_ops` + Trial 2, E13), `docs/guides/onboard-a-database.md`, ADR-114…124, Definition-of-Done verification, final report in `PROGRESS.md` (E14) |
| **Milestone 3** — Production & Commercial | Installer/CLI setup, JWT & per-user RLS, core-DB RLS & persistent cache/lock, embeddable React widget, Admin UI, plan cache, DuckDB executor + `calc` pack, 2nd dialect, Hindi/Marathi evals | **0% (out of M2 scope)** | Separate Milestone 3 |

- **Milestone 2 completion:** **~80% complete** (~20% remaining: Step 6 PDRL trial(s) + Step 7 cross-dataset comparison & docs).
- **Complete application (M1 + M2 + M3):** **~47% complete** (~53% remaining: ~5% M2 + ~48% M3).

---

## 2. Environment & Windows 11 Gotchas (Important!)

| Component | Exact working setup on this machine |
|---|---|
| **Node / pnpm** | Node **v24.23.0** at `%APPDATA%\nvm\v24.23.0`. Always prepend `$env:Path = "$env:APPDATA\nvm\v24.23.0;$env:Path"` in PowerShell. Do NOT use `&&` in Windows PowerShell 5 (`$ErrorActionPreference = 'Stop'` + newline or `;`). |
| **tsx / Vitest** | Always pass `--conditions=source` to `tsx`, or run `pnpm -w build` first. For single test files, use `--config ../../vitest.config.ts`. |
| **Postgres (`wingman-dev-postgres-1`)** | `docker compose -f infrastructure/dev/compose.yml up -d` -> `127.0.0.1:55432` holding `demo_ops`, `wingman_core`, and `pagila` (with `welcome_message` disabled and `wingman_pagila_reader`). For confidential trials, start `--profile trial` (`trial-pg` on `127.0.0.1:55433`, separate volume `wingman-trial-data`). |
| **Ollama GPU Inference** | Host Windows Ollama `0.40.19` crashed GPU discovery (`0xc0000005` on CUDA/Vulkan) and fell back to CPU. **Fix:** run GPU container `ollama/ollama:0.40.18` with `--gpus all` on port `11435` backed by native WSL2 volume `wingman-ollama-models` (already populated with `qwen2.5-coder:7b`, `gemma3:4b`, `llama3.2:3b` — avoids 9p bind-mount `mmap` 120s load timeouts!). Pass `$env:WINGMAN_OLLAMA_NUM_CTX = '4096'` and `--base-url http://127.0.0.1:11435`. |
| **PowerShell `--fewshot none`** | PowerShell strips empty `""`; CLI `eval` now accepts `--fewshot none` (case-insensitive) to disable few-shots cleanly. |
| **Local dump protection** | `idms (2)` (7.14 MiB) and `test-ent-db` (473.53 MiB) are listed in `.git/info/exclude` (never staged/committed). Confidential files belong only under `*/local/` or `.wingman/`. Never run `scripts/trial-purge.sh`. |

---

## 3. What Has Been Done on `wingman/m2-any-database`

- **Step 0 (`6f18dfe`, `690c1ad`, `af74a01`):** Branch, rules 11–16, `m1-golden-review.md`, `vocab-check.ts` baseline, Node 24.23.0 + Testcontainers 12.2.2 upgrade, STOP A approvals.
- **Steps 1–2 (`9563cc7`, `52cb9c2`, `4025453`, plus domain-free & Query v2 commits):** Schema v2 (`layer migrate`/`approve`), calendar & locale (DST, fiscal, week start), tenancy (`single`, `shared_rls`), sources & bindings, `Dialect` (Postgres + `aggregateFilter: false`), compiler v2 (`compare`, `verifyUnique`, role entities, composite keys, base filters, `is_null`/`is_not_null`, value labels), planner v2 + lexical retrieval + per-tenant synthesized few-shots + full-catalog retry, domain-free core (`vocab-check.ts` 0 hits).
- **Step 3 (`6cb99c2`):** `@wingman/onboarding` toolkit (`source add/introspect/profile/check/rls-script`, `layer draft/lint/diff/approve/migrate`, `fewshot synth`, `eval template/import`), draft-quality targets (12 §2.9) met, 377 tests green.
- **Step 4 (`3248bf5`):** Real-data safety guards (`REMOTE_MODEL_FORBIDDEN`, `QUERY_TOO_EXPENSIVE` `EXPLAIN` cost guard + `explain_cost` DB column, confidential eval redaction + `reports/local/<source>/`, `check-confidential.ts`, `trial-pg` compose profile, `trial-purge.sh`), 405 tests green.
- **Step 5 (this commit):**
  - Pagila (`xzilla/pagila` @ `fc7a86771a7ff213597139942f1f57c36125d37d`) loaded into local Postgres, `deploy/dev/sources/pagila.yaml`, `deploy/dev/semantic/pagila.yaml` (`v2026-12-02.1`, 16 entities, 15 joins, 10 metrics, 11 dims), tenant `rentco`.
  - Fixed PG `character(N)` / `bpchar` trailing-space comparison bug (`needsTextCast` in `packages/semantic/src/compile.ts` + regression test), view/matview/dollar-quote fixes in `packages/onboarding/src/source.ts`, `--fewshot none`, `WINGMAN_OLLAMA_NUM_CTX`, `WINGMAN_RETRIEVAL_OVERRIDE`, `trial` env-skip in `apps/core/src/boot.ts`, `wrongAnswerRate` + `fullCatalogRetries` in `apps/cli/src/eval/report.ts`.
  - Eval sets (`evals/pagila/{pagila,refuse,followups}.yaml`: 64 golden, 14 refuse, 9 follow-ups): **scripted eval 100% (64/64)**, **0 cross-tenant options**.
  - 3-model Pagila evals (`--repeat 3`, `--fewshot none`, GPU `num_ctx=4096`) + `12 §3.7` retrieval experiment recorded in `docs/trials/pagila/report.md`, `docs/trials/pagila/effort.md`, and `docs/evals/models.md`.
  - Read-only TOC + DDL intake (`pg_restore -l` / `-s`, 0 data rows read) completed on both dumps (`docs/trials/pdrl-trial-1/local/intake.md` and `docs/trials/pdrl-trial-2/local/intake.md`).

### Neutral Intake Summary for Pending PDRL Dumps (No Confidential Names)

| Trial ID | Format | pg_dump Version | Extensions | Tables / Columns | Naive / TZ Timestamps | RLS / Triggers / Event Triggers |
|---|---|---|---|---:|---:|---|
| `pdrl-trial-1` (7.14 MiB) | `pg_dump` custom | 16.15 | `uuid-ossp` | 59 / 456 | 5 naive, 50 `timestamptz` | 0 RLS, 0 triggers, 0 event triggers |
| `pdrl-trial-2` (473.53 MiB) | `pg_dump` custom | 16.15 | `uuid-ossp` | 96 / 765 | 12 naive, 73 `timestamptz` | 0 RLS, 2 functions, 0 triggers, 0 event triggers |

---

## 4. Remaining Work, In Order

### Step 6: Trial 2 — Real PDRL Dump(s) (`12 §4`) -> **STOP C**

1. **Wait for human answers to `12 §4.3`** (asked at STOP B), including which dump (`pdrl-trial-1`, `pdrl-trial-2`, or both sequentially), tenant column/type/global tables, 2–3 tenants to bind, sensitive column confirmation, timestamp semantics/timezone/fiscal year, aggregate-query permission, and staff `questions.csv`.
2. **Restore into `trial-pg` (`docker compose -f infrastructure/dev/compose.yml --profile trial up -d`, port 55433):**
   - Note both dumps were created with `pg_dump 16.15`; verify restore works cleanly into `postgres:18-alpine` (or switch `trial-pg` tag if needed per `12 §4.4`), create extension `uuid-ossp` first, restore with `--no-owner --no-privileges` into `trial_pdrl` owned by `trial_owner`, log stderr to `.wingman/<trial>/restore.log`, run `ANALYZE`, verify exact row counts vs intake, apply generated `rls-script.sql` with RESTRICTIVE tenant guard policies (`trial: true`), create reader role, test multi-tenant isolation, run `source check`.
3. **Draft + Review Package -> STOP C (`12 §4.5`):**
   - Run `source introspect`, `source profile --tenant <one bound tenant>`, `layer draft --tenant-column ... --label-with ollama --model gemma3:4b` (or `qwen2.5-coder:7b` / `llama3.2:3b`), `layer lint`. (Note: remember **STOP C** happens *before* any planner LLM runs on eval items!).
   - Write git-ignored `docs/trials/<trial>/local/review.md` and `eval template` -> `questions.csv`. Present at **STOP C** and wait for human layer edits + filled `questions.csv`.
4. **After STOP C (`12 §4.6`):**
   - Apply decisions, add filtered/ratio metrics, `layer lint` + `approve` + `source check`.
   - Build ≥ 60 golden items in `evals/local/<trial>/`, ≥ 12 refuse (incl. cross-tenant & PII), ≥ 8 follow-ups. Set eval clock to day after max event time at 10:00 in layer zone.
   - Calibrate cost guard (`maxCost = 10 × max EXPLAIN total cost` across expected SQL) and re-run `source check`.
   - Run **scripted eval (100%)**, then real-model evals (`qwen2.5-coder:7b`, `gemma3:4b`, `llama3.2:3b`, `--repeat 3`) keeping confidential outputs redacted in `reports/local/<trial>/`.
   - Run aggregate data-quality checks (`12 §4.6.5`), write redacted `docs/trials/<trial>/report.md` (with 0 confidential names/values, verify `check-confidential.ts` passes!).

### Step 7: Cross-Dataset Model Comparison, Docs, ADRs, Final Report -> **STOP D**

1. **Cross-dataset real-model comparison (`12 §6`):**
   - Re-run `--repeat 3` evals on `evals/demo-ops.yaml` (which now includes fiscal/compare v2 items) for `qwen2.5-coder:7b`, `gemma3:4b`, and `llama3.2:3b` (GPU container `http://127.0.0.1:11435`, `WINGMAN_OLLAMA_NUM_CTX=4096`). (Also optionally test synthesized few-shots on Pagila on dev split if improving quality, logged per `10 §7`.)
   - Run the `12 §6` prompt-prefix / warm-latency experiment (separate prompt-eval vs generation time) on `demo_ops` and Pagila.
   - Complete `docs/evals/models.md` with results across all 3 datasets + 3-row hardware/model recommendation table (`6 GB GPU`, `≥ 24 GB Server GPU`, `CPU only`).
2. **ADRs (`ADR-114`…`ADR-124`, ≤ 1 page each, exact titles in `11 §12`):**
   - Write `docs/adr/ADR-114-*.md` through `docs/adr/ADR-124-*.md`.
3. **Onboarding guide (`docs/guides/onboard-a-database.md`):**
   - Step-by-step engineer runbook reflecting real commands, env vars, RLS script application, timings from Pagila & PDRL trials, and troubleshooting (`bpchar`, `tsrange`, `legacy` views, event triggers, 6 GB GPU `num_ctx`). Verify reproducing Pagila lint + scripted eval from it.
4. **Final Definition-of-Done check (`10 §6` & `12 §7`) & Final Report:**
   - Check coverage ≥ 85% for `semantic`, `broker`, `pack-kit`, `audit`, `onboarding`; check `vocab-check.ts` (0 hits), `check-confidential.ts` (0 violations), `pnpm -w lint` (0 errors), `pnpm -w build`, `pnpm -w typecheck`, `pnpm -w test`, and scripted eval 100% on every dataset.
   - Write the Milestone 2 Final Report in `docs/build/PROGRESS.md` and stop at **STOP D** for human sign-off.
