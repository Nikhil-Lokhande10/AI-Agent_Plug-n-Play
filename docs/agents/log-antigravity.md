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
