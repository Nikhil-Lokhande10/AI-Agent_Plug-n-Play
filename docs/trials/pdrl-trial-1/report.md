# Trial 2 Report — `pdrl-trial-1` (Redacted, `12 §5`)

> **Notice (`12 §4.7`):** Evaluation items for this trial were builder-drafted from the approved schema and metrics (no external staff `questions.csv` rows were supplied before STOP C). Accuracy is measured on builder-written questions and may be optimistic relative to unedited end-user phrasing.

## 1. Header

- **Date:** 2026-12-08
- **Base commit:** `83b63d7`
- **Source ID:** `pdrl-trial-1` (confidential `pg_dump` custom archive, version `16.15`, restored into isolated local `trial-pg` `postgres:18-alpine` on port `55433`, `trial: true`)
- **Semantic layer version:** `2026-12-08.1` (`deploy/trial/local/semantic/pdrl-trial-1.yaml`, git-ignored)
- **Tenancy & Calendar:** `shared_rls` (`setting: app.tenant`, `keyType: uuid`), 3 bound tenants (`trial-t1` high-volume, `trial-t2` low-volume, `trial-t3` zero-activity active account), `en-IN` locale, `Asia/Kolkata` time zone, Monday week start, April–March fiscal year (`start_end`)
- **Eval clock:** `2026-09-17T10:00:00+05:30` (day after latest event timestamp in the restored data)
- **Eval sets:** `evals/local/pdrl-trial-1/` (`64` golden [39 dev / 25 holdout], `14` refuse, `9` follow-ups; `--fewshot none` CLI flag with 8 runtime per-tenant synthesized few-shots)
- **Cost guard:** Calibrated `maxCost = 8381` (`10 × 838.03` max expected-SQL `EXPLAIN` cost); `0` cost-guard refusals triggered
- **Hardware & runtime:** Intel i7-13700HX, 16 GB RAM, NVIDIA RTX 4050 Laptop GPU (6141 MiB VRAM), Ollama `0.40.18` in Docker (`--gpus all`, `WINGMAN_OLLAMA_NUM_CTX=4096`), `concurrency: 1`

## 2. Summary Tables (`--repeat 3` for Ollama models, `0` cross-tenant options)

### Overall (All Splits)

| Model / Mode | Accuracy (correct/answered) | Coverage | Wrong-Answer Rate (wrong/in-scope) | Refusal Precision | Follow-up Accuracy | Retrieval Recall@K | Plan Latency p50 / p95 | Prompt Tokens p50 / p95 | Calls / Item | Repairs / Item | Full-Catalog Retries | Stability (×3) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `scripted` (×1 baseline) | **100.0%** (64/64) | 100.0% | **0.0%** (0/64) | 100.0% | 100.0% | 100.0% | 3 / 6 ms (37 / 98 ms total) | 0 / 0 | 1.00 | 0.00 | 0 | — |
| `qwen2.5-coder:7b` | **85.2%** (155/182) | **94.8%** | 14.1% (27/192) | 85.7% | **100.0%** | 100.0% | 3,261 / 6,746 ms | 2,710 / 5,535 | 1.05 | 0.06 | 0 | **98.9%** |
| `phi4-mini` | **79.8%** (103/129) | 67.2% | **13.5%** (26/192) | **88.1%** | 42.9% | 100.0% | 1,899 / 7,671 ms | 2,657 / 8,616 | 1.48 | 0.48 | 0 | 87.4% |
| `llama3.2:3b` | 56.0% (94/168) | 87.5% | 38.5% (74/192) | 85.7% | 50.0% | 100.0% | **1,140 / 3,567 ms** | 2,702 / 5,579 | 1.10 | 0.11 | 0 | **98.9%** |

### Dev vs. Holdout Splits (In-Scope Items)

| Model / Mode | Dev Accuracy (n=117 over 3 repeats) | Dev Coverage | Dev Wrong-Answer Rate | Holdout Accuracy (n=75 over 3 repeats) | Holdout Coverage | Holdout Wrong-Answer Rate |
|---|---:|---:|---:|---:|---:|---:|
| `scripted` (n=39 dev, n=25 holdout) | 100.0% (39/39) | 100.0% | 0.0% | 100.0% (25/25) | 100.0% | 0.0% |
| `qwen2.5-coder:7b` | **86.4%** (95/110) | 94.0% | 12.8% (15/117) | **83.3%** (60/72) | **96.0%** | 16.0% (12/75) |
| `phi4-mini` | **81.6%** (71/87) | 74.4% | 13.7% (16/117) | **76.2%** (32/42) | 56.0% | **13.3%** (10/75) |
| `llama3.2:3b` | 56.9% (58/102) | 87.2% | 37.6% (44/117) | 54.5% (36/66) | 88.0% | 40.0% (30/75) |

## 3. Onboarding Effort

- **Database scale:** 60 relations (59 base tables + 1 sequence), 456 columns, `205,945` total rows (`0` tables over 1M rows; 10 empty tables).
- **Introspection & drafting:** `52` relations included (`7` excluded: `5` log/history tables, `1` non-standard identifier), `51` drafted entities, `4` FK joins, `77` metrics, `153` dimensions, `36` excluded columns, `47` sensitive columns, `165` `NEEDS DECISION` markers.
- **Model-label acceptance (`--label-with ollama --model qwen2.5-coder:7b`):** `28 / 51` entities returned valid structured JSON labels; `23 / 51` fell back to deterministic heuristic labels.
- **Approved layer (after STOP C defaults):** `10` entities (`8` tenant-scoped, `2` global), `2` joins, `19` metrics (`17` aggregate, `1` filtered, `1` ratio), `18` dimensions (`1` value-labelled, `5` sensitive, `12` open); `41` internal auth/session/token/config/empty tables trimmed.
- **Elapsed time:** ~15 min restore + RLS verification, ~10 min local-GPU drafting + review package, ~15 min STOP C curation + eval authoring.
- **What would cut effort next time:** (1) automatically flagging/dropping internal auth/token/OTP/session tables from the initial draft, (2) supporting boolean dimensions natively in `CellValueSchema` (filed in `BOARD.md`), and (3) inferring implicit `*_id` joins when DDL omits `FOREIGN KEY` constraints (`53/59` tables lacked FKs).

## 4. Top 5 Failure Patterns (Neutral Categories, Zero Confidential Names)

Measured across 576 total in-scope runs (192 × 3 models):

1. **Over-refusal / abstention (`not_answered`):** `63` runs on `phi4-mini` (32.8%), `24` on `llama3.2:3b` (12.5%), `10` on `qwen2.5-coder:7b` (5.2%). Concentrated on `compare`, `fiscal`, `top_n`, and `typo` items where smaller models returned `cannot_answer` or `clarify`.
2. **`top_n` ascending/descending sort and limit mismatches (`wrong_shape`):** `9` runs on `qwen2.5-coder:7b`, `9` on `llama3.2:3b`, `8` abstentions on `phi4-mini` (e.g. "bottom 3" defaulting to `desc` or dropping `limit`).
3. **`time_grain` & `fiscal` token mismatches (`wrong_shape` / `not_answered`):** `20` runs on `llama3.2:3b`, `16` on `phi4-mini`, `12` on `qwen2.5-coder:7b` (e.g. substituting `this_quarter` / `last_quarter` for `this_fiscal_quarter` / `last_fiscal_quarter`, or adding unrequested `timeGrain`).
4. **Filter / `null_check` shape errors (`wrong_shape`):** `18` runs on `llama3.2:3b`, `12` on `phi4-mini`, `9` on `qwen2.5-coder:7b` (e.g. using `eq` with empty string instead of `is_null` / `is_not_null`, or duplicating a filter dimension into `dimensions`).
5. **`compare` window / metric errors:** `12` abstentions on `phi4-mini`, `9` wrong-value runs on `llama3.2:3b` (dropping `compare` or shifting the base `timeRange`), `0` errors on `qwen2.5-coder:7b`.

## 5. Unsupported Question Classes Observed

- **Implicit joins across tables without FK constraints where `*_id` types differ or link via non-unique columns:** Required explicit layer curation (`0` hacked joins).
- **Boolean dimension grouping (`SELECT bool_col ... GROUP BY 1`):** PostgreSQL returns native JS `boolean` values while `CellValueSchema` currently allows `string | number | null` (`TOOL_OUTPUT_INVALID`). Worked around by using boolean filters and non-boolean groupings; filed a request in `docs/agents/BOARD.md` for `CellValueSchema` / compiler support.
- **Non-standard SQL table identifiers (e.g. hyphenated names):** Automatically excluded at introspection with a recommendation to wrap in a SQL view.

## 6. Data-Quality Notes (`12 §4.6.5`, Aggregate Counts Only)

- **Null timestamps:** `0` across all `7` time-based entities (`7,361` total rows checked).
- **Future timestamps (relative to `2026-09-17T10:00:00+05:30`):** `0` across all `7` time-based entities.
- **Negative values in sum/duration metrics:** `0` on primary operational/storage entities; `1` negative value (out of `6,543` rows) on the session-tracking duration column.
- **Orphan foreign keys on layer joins:** `0` orphan rows across both joins (`84` + `17` rows checked).
- **Hour-of-day distribution (`Asia/Kolkata`):** Primary operational entity peaks at `10:00–19:00 IST` (peak `16:00–17:00 IST`), and session tracking peaks at `10:00–19:00 IST` (`11:00` and `16:00–18:00 IST`), confirming `timestamptz` with `Asia/Kolkata` matches Indian daytime operations.

## 7. Decisions Made & Deviations

- Restored into isolated local `trial-pg` (`postgres:18-alpine`, port `55433`) under `WINGMAN_DEPLOY_DIR=deploy/trial` so `deploy/dev` tests remain untouched.
- Applied `PERMISSIVE` + `RESTRICTIVE` RLS policies across two legacy tenant-column spellings (`user_id` and `userid`) and revoked direct reader access from the tenant lookup table.
- Added generic fixes in `packages/onboarding` for non-standard table identifiers, comma-separated `--tenant-column` aliases, and `deployDir`-relative `semanticLayer` paths (`packages/onboarding/test/lint-diff.test.ts`).

## 8. Recommendation

- **Pilot readiness:** **Ready for supervised pilot with `qwen2.5-coder:7b`** on this schema (`85.2%` overall accuracy, `83.3%` holdout, `100.0%` follow-ups, `0` cross-tenant leaks, `0` cost-guard refusals), with the caveat that real staff `questions.csv` items should be added and reviewed before unattended rollout (`12 §4.7`).
- **Model & hardware:** `qwen2.5-coder:7b` (`Q4_K_M`, `num_ctx=4096`, `3.26 s` p50) is viable on 6 GB VRAM; `phi4-mini` (`79.8%` acc, `13.5%` wrong-answer rate) is the strongest non-Chinese fallback on this dataset when low wrong-answer rate is prioritized over coverage (`67.2%`).
- **What must change first:** Add native `boolean` support in `CellValueSchema` (or `::text` cast in `compile.ts`) and collect 30–50 real staff questions via `questions.csv` to validate phrasing outside builder-drafted items.
