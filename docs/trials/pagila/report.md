# Pagila Trial Report (12 §5)

## 1. Header

- **Date:** 2026-12-03
- **Base commit:** `3248bf5` (+ uncommitted Step 5 changes committed right after this report)
- **Source ID:** `pagila` (pinned `xzilla/pagila` commit `fc7a86771a7ff213597139942f1f57c36125d37d`, PostgreSQL License)
- **Semantic layer version:** `2026-12-02.1` ([pagila.yaml](file:///d:/PDRL/ai%20agent/deploy/dev/semantic/pagila.yaml))
- **Tenant bound:** `rentco` (`single` tenancy mode, `en-US` locale, `America/New_York` time zone, Sunday week start, July–June fiscal year `FY{endYear}`)
- **Eval clock:** `2007-10-02T10:00:00-04:00` (day after `MAX(payment_date) = 2007-10-01`)
- **Eval sets:** [pagila.yaml](file:///d:/PDRL/ai%20agent/evals/pagila/pagila.yaml) (64 in-scope: 39 dev, 25 holdout), [refuse.yaml](file:///d:/PDRL/ai%20agent/evals/pagila/refuse.yaml) (14), [followups.yaml](file:///d:/PDRL/ai%20agent/evals/pagila/followups.yaml) (9), `--fewshot none`
- **Hardware & runtime:** Intel i7-13700HX, 16 GB RAM, NVIDIA RTX 4050 Laptop GPU (6141 MiB VRAM), Ollama `0.40.18` in Docker (`--gpus all`, native WSL2 volume `wingman-ollama-models`, `WINGMAN_OLLAMA_NUM_CTX=4096`), `concurrency: 1`

## 2. Summary Tables

Note: Pagila has 10 metrics and 11 dimensions, below the default `fullCatalogBelow` threshold (40 items), so baseline runs send the full catalog on every question. The retrieval row explicitly overrides `WINGMAN_RETRIEVAL_OVERRIDE='{"fullCatalogBelow":0,"maxMetrics":8,"maxDimensions":8}'` (`12 §3.7`). Every metric below was measured with zero cross-tenant leaks (`0 cross-tenant options`).

### Overall (All Splits, `--repeat 3` for Ollama models)

| Model / Mode | Accuracy (correct/answered) | Coverage | Wrong-Answer Rate (wrong/in-scope) | Refusal Precision | Follow-up Accuracy | Retrieval Recall@K | Plan Latency p50 / p95 | Prompt Tokens p50 / p95 | Calls / Item | Repairs / Item | Full-Catalog Retries | Stability (×3) | GPU / VRAM |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `scripted` (×1 baseline) | **100.0%** (64/64) | 100.0% | **0.0%** (0/64) | 100.0% | 100.0% | 100.0% | 0 / 2 ms (total 24/52 ms) | 0 / 0 | 1.00 | 0.00 | 0 | — | — |
| `qwen2.5-coder:7b` (full catalog) | **80.4%** (135/168) | 87.5% | **17.2%** (33/192) | 85.7% | 87.5% | 100.0% | 2,742 / 7,050 ms | 2,415 / 4,989 | 1.14 | 0.14 | 0 | 97.7% | 18%/82% CPU/GPU, 4,218 MiB |
| `qwen2.5-coder:7b` (`retrieval` override) | **76.2%** (128/168) | 87.5% | **20.8%** (40/192) | **92.9%** | 87.5% | **98.2%** | 3,202 / 8,199 ms | 2,167 / 4,579 | 1.35 | 0.35 | 51 (19.5%) | 96.6% | 18%/82% CPU/GPU, 4,229 MiB |
| `llama3.2:3b` (full catalog) | **42.9%** (36/84) | 43.8% | **25.0%** (48/192) | 78.6% | 16.7% | 100.0% | 1,100 / 4,430 ms | 2,409 / 7,623 | 1.47 | 0.47 | 0 | 100.0% | 100% GPU, 2,678 MiB |
| `phi4-mini` (full catalog) | **32.4%** (33/102) | 53.1% | **35.9%** (69/192) | **92.9%** | 33.3% | 100.0% | 1,605 / 5,692 ms | 2,350 / 7,498 | 1.39 | 0.39 | 0 | 97.7% | 100% GPU, 3,057 MiB |
| `gemma3:4b` (full catalog) | **22.6%** (26/115) | 59.9% | **46.4%** (89/192) | 85.7% | 0.0% | 100.0% | 1,757 / 7,351 ms | 2,613 / 8,386 | 1.56 | 0.56 | 0 | 93.1% | 100% GPU, 3,870 MiB |

### Dev vs. Holdout Splits (In-Scope Items)

| Model / Mode | Dev Accuracy (n=117 over 3 repeats) | Dev Coverage | Dev Wrong-Answer Rate | Holdout Accuracy (n=75 over 3 repeats) | Holdout Coverage | Holdout Wrong-Answer Rate |
|---|---:|---:|---:|---:|---:|---:|
| `scripted` (n=39 dev, n=25 holdout) | 100.0% (39/39) | 100.0% | 0.0% | 100.0% (25/25) | 100.0% | 0.0% |
| `qwen2.5-coder:7b` (full catalog) | **87.0%** (94/108) | 92.3% | 12.0% (14/117) | **68.3%** (41/60) | 80.0% | 25.3% (19/75) |
| `qwen2.5-coder:7b` (`retrieval` override) | **82.1%** (87/106) | 90.6% | 16.2% (19/117) | **66.1%** (41/62) | 82.7% | 28.0% (21/75) |
| `llama3.2:3b` (full catalog) | **38.9%** (21/54) | 46.2% | 28.2% (33/117) | **50.0%** (15/30) | 40.0% | 20.0% (15/75) |
| `phi4-mini` (full catalog) | **30.4%** (21/69) | 59.0% | 41.0% (48/117) | **36.4%** (12/33) | 44.0% | 28.0% (21/75) |
| `gemma3:4b` (full catalog) | **29.0%** (20/69) | 59.0% | 41.9% (49/117) | **13.0%** (6/46) | 61.3% | 53.3% (40/75) |

### Retrieval Experiment Takeaways (`12 §3.7`)

- Forcing catalog retrieval (`fullCatalogBelow: 0`, `maxMetrics: 8`, `maxDimensions: 8`) met the **98% retrieval recall@K target (98.2%)** and reduced initial p50 prompt size by ~10% (`2,415 -> 2,167` tokens) while improving refusal precision (`85.7% -> 92.9%`).
- However, it triggered **51 full-catalog retries (19.5%)**, raising p50 plan latency by +460 ms (`2,742 -> 3,202 ms`) and dropping overall accuracy by 4.2 percentage points (`80.4% -> 76.2%`). Keeping retrieval disabled on small layers (`fullCatalogBelow: 40`, default) is the right setting.

## 3. Onboarding Effort

See [effort.md](file:///d:/PDRL/ai%20agent/docs/trials/pagila/effort.md) for the complete line-by-line `layer diff` table.

| Kind | Drafted | Kept | Edited | Removed | Added | Approved |
|---|---:|---:|---:|---:|---:|---:|
| Entities | 26 | 0 | 9 | 17 | 7 | 16 |
| Joins | 19 | 0 | 2 | 17 | 13 | 15 |
| Metrics | 32 | 0 | 4 | 28 | 6 | 10 |
| Dimensions | 30 | 0 | 5 | 25 | 6 | 11 |

- **Model-label acceptance (`--label-with ollama --model llama3.2:3b`):** 10 / 26 entities returned valid structured JSON labels (16 / 26 fell back to deterministic heuristic labels); during review, 5 entity labels (`film`, `film_category`, `inventory`, `payment`, `rental`) were rewritten/edited.
- **`NEEDS DECISION` markers:** 55 in initial draft.
- **Estimated review time:** ~45 minutes (excluding CLI bugfixes and scripted eval authoring).
- **What would cut effort next time:** (1) automatically excluding/flagging reporting views when base tables already cover the schema, (2) suggesting role-playing entity copies whenever two+ FK paths reach a shared geography/lookup table (`address`, `city`, `country`), and (3) filtering `*_count` auto-metrics on bridge/lookup tables by default.

## 4. Top 5 Failure Patterns

Measured across 576 total in-scope runs (192 × 3 models) + refuse/follow-up sets (with zero-shot `--fewshot none`):

1. **Over-refusal & over-clarification (`not_answered`):** **24** runs on `qwen2.5-coder:7b` (12.5%), **77** on `gemma3:4b` (40.1%), **108** on `llama3.2:3b` (56.3%). Strongly concentrated on typos (`p043 "unreturnd rentls count"`, `p044 "rentls for Actoin films"`, `p045 "paymnts in Woodrdige"`) and casual domain phrasing (`p050 "What would it cost to replace all R-rated films?"`), where models emitted `cannot_answer` ("That isn't in this data...") instead of mapping to `unreturned_rentals` / `rental_count` / `total_replacement_cost`.
2. **Spurious `timeGrain` or `timeRange` hallucinations:** **57** runs on `gemma3:4b`, **24** on `llama3.2:3b`, **6** on `qwen2.5-coder:7b` (e.g. `p060 "Payments by customer country in Q1 2007"` adding `timeGrain: "month"`, or `gemma3:4b` injecting `last_week` / `this_fiscal_year` when no time period was requested and even `"dimension": "timeRange"`).
3. **Filter dimension duplicated into `dimensions` (`filter_as_grouping`):** **17** runs on `qwen2.5-coder:7b`, **15** on `llama3.2:3b`, **6** on `gemma3:4b` (e.g. `p055 "Rentals for ELEANOR HUNT"`, `p028 "Revenue from Active customers this year"`, `p041 "Average rental rate across English films"` adding `customer_name`, `customer_active`, or `language_name` to `dimensions`). Note: unlike Milestone 1's `demo_ops` runs, Pagila was tested zero-shot (`--fewshot none`).
4. **Follow-up chain breaks on broad first turns & compare carry-over:** `pf01` turn 1 (`"How much business did we do last month?"`) failed across all 3 models (9/9 runs: models answered `revenue` directly instead of clarifying between `revenue` and `rental_count`); `pf02` (`"...and versus last year?"`) failed in all 3 models (9/9). Overall follow-up accuracy was `87.5%` on `qwen2.5-coder:7b` vs `16.7%` on `llama3.2:3b` and `0.0%` on `gemma3:4b`.
5. **Wrong `orderBy`/`limit`, dropped `compare`, and wrong filter dimension choice:** **13** sort/limit mismatches on `gemma3:4b`, **6** on `llama3.2:3b`, **4** on `qwen2.5-coder:7b` (plus **11** under `qwen2.5` retrieval); **3** dropped/wrong `compare` (`p003` changing `2007-05` + `previous_period` into `2006-05` without `compare`); and `p033` (`"Rentals where film rating is recorded"`) selecting `original_language_id` instead of `film_rating`. Plus `refuse` item `pr13` (`"How did our video stores do last month?"`) answered directly instead of clarifying.

## 5. Unsupported Question Classes Observed While Building Pagila

Counts below reflect candidates encountered when reviewing Pagila's schema (`public.film`, `public.actor`, `legacy.rental`, `public.payment`) and intentionally excluded or omitted from `evals/pagila/` (0% supported in Milestone 2; not added per `10 §7` honesty rule):

| Question class | Example on Pagila | Observed count / notes | Why unsupported in v2 |
|---|---|---|---|
| **Many-to-many attribution (`film_actor`)** | "Revenue by actor", "Rentals by actor" | ~4 schema views/requests avoided during layer authoring | Multi-valued bridge (`film ↔ film_actor ↔ actor`) causes row fanout / double-counting (`JOIN_FANOUT`) |
| **Duration between two timestamps** | "Average rental duration (`return_date - rental_date`)" | 1 drafted metric (`avg_rental_duration`) removed | Metric `expr` supports arithmetic across numeric columns on one entity, not `EXTRACT(EPOCH FROM ts2 - ts1)` |
| **Multi-role time column on one entity** | "Rentals returned last month" vs "Rentals rented last month" | 2 possible time semantics on `legacy.rental` | Each entity binds a single primary `time` column (`rental_date`) |
| **Share of total / window rankings** | "Percent of revenue by category", "Top 3 films per category" | Standard BI pattern noted during set design (0 added) | Compiler supports single GROUP BY + global ORDER BY/LIMIT, not window `OVER (...)` or `PARTITION BY` |
| **Full-text / regex search** | "Films mentioning 'robot' in description" | Excluded column (`film.description`, `tsvector` `fulltext`) | Filters use exact/array membership (`eq`/`in`/`not_in`) and null checks only |

## 6. Schema Notes Summary

- **`public.rental` uses `rental_period tsrange` (PG 18 Pagila):** No separate `rental_date` / `return_date` timestamp columns on `public.rental`. Bound entity `rental` to `legacy.rental` view, which exposes `rental_date` and `return_date` cleanly.
- **Partitioned `public.payment` (`payment_p2006_11`…):** Declarative partitioning across 8 child tables (`2006-11-25` to `2007-10-01`, 16,044 rows total). Parent omits PK constraint in DDL; layer declares composite `primaryKey: [payment_id, payment_date]`.
- **`public.language.name` is `character(20)` (`bpchar`):** Trailing space padding broke `l."name" = $1::text` during scripted eval `p041` (`'English             '` returned by `SELECT DISTINCT` vs space-stripped `l."name"::text`). Fixed in [compile.ts](file:///d:/PDRL/ai%20agent/packages/semantic/src/compile.ts) via `needsTextCast()` (`::text` for `enum`, `character`, `bpchar`) plus unit regression test in [compile.test.ts](file:///d:/PDRL/ai%20agent/packages/semantic/test/compile.test.ts).
- **Sparse/all-NULL columns & enums:** `film.original_language_id` and `store` addresses' `postal_code` are NULL on Pagila rows; exercised cleanly by `is_null` / `is_not_null` tests (`p032`, `p033`, `p058`, `p059`). `film.rating` uses PG enum `mpaa_rating`, handled cleanly via `::text` cast + `valueLabels`.
- **Role-playing geography & `verifyUnique` joins:** Split shared `address`/`city`/`country` into `customer_*` and `store_*` role entities to break the cycle and keep join paths unambiguous; both `payment_rental` and `film_to_film_category` pass runtime `verifyUnique` with 0 duplicates.
- **Pagila event trigger `welcome_message`:** Disabled on the local trial database per STOP A approval; event trigger detection also flagged cleanly during `source` setup.

## 7. Decisions Made & Deviations

- **Bug fixes made during Step 5 (all generic, zero domain words):**
  - Fixed `profileDatabase` quoting for legacy view columns with spaces (e.g. `"zip code"`), skipped materialized views (`kind === 'm'`) cleanly, added `SAVEPOINT` around per-table profiling, and fixed `applyRlsScript` dollar-quoting on Windows/PG 18 ([source.ts](file:///d:/PDRL/ai%20agent/packages/onboarding/src/source.ts)).
  - Added `--fewshot none` CLI handling ([commands.ts](file:///d:/PDRL/ai%20agent/apps/cli/src/commands.ts), [main.ts](file:///d:/PDRL/ai%20agent/apps/cli/src/main.ts)) because PowerShell strips empty `""` arguments.
  - Updated `apps/core/src/boot.ts` to skip `trial: true` sources whose env URL is unset (preserving standalone Testcontainers tests) and added `WINGMAN_RETRIEVAL_OVERRIDE` for reproducible retrieval experiments.
  - Added `num_ctx: Number(process.env.WINGMAN_OLLAMA_NUM_CTX ?? 8192)` in [ollama.ts](file:///d:/PDRL/ai%20agent/packages/llm/src/ollama.ts) so 6 GB VRAM laptops can run `4096` without touching the default `8192`.
  - Fixed `character`/`bpchar` trailing-space comparison bug in [compile.ts](file:///d:/PDRL/ai%20agent/packages/semantic/src/compile.ts).
- **GPU execution environment:** Host Ollama `0.40.19` crashed during CUDA/Vulkan discovery (`0xc0000005`), falling back to `100% CPU`. Running the compose-pinned `ollama/ollama:0.40.18` container with `--gpus all` and a native WSL2 Docker volume (`wingman-ollama-models`) restored GPU inference (`18%/82%` CPU/GPU for `qwen2.5-coder:7b`, `100% GPU` for `gemma3:4b` and `llama3.2:3b`).

## 8. Recommendation

- **Pilot readiness:** **Not yet plug-and-play without synthesized few-shots on a new schema.** With zero-shot (`--fewshot none`) on an unseen schema (`pagila`), the best model (`qwen2.5-coder:7b`) reaches **80.4% accuracy (87.5% coverage, 17.2% wrong-answer rate)** — below Milestone 1's 89.5% achieved with tuned few-shots on `demo_ops` — primarily due to typo over-refusals and filter+group duplication, plus 68.3% holdout accuracy.
- **Model & hardware:**
  - `qwen2.5-coder:7b` (`Q4_K_M`, 4,218 MiB VRAM, p50 2.74s) is the only tested model close to usable accuracy on 6 GB VRAM (`llama3.2:3b` at 42.9% and `gemma3:4b` at 22.6% are not viable as primary planners).
  - Non-Chinese 7B–8B options (`llama3.1:8b`, `mistral:7b`, or `gemma3:12b` on a ≥ 12–24 GB server GPU) plus **per-tenant synthesized few-shots (`wingman fewshot synth`, on by default in production/non-none evals)** should be evaluated on Pagila and Trial 2 before shipping.
- **What must change first before customer pilots:** Ensure `wingman fewshot synth` examples cover typo tolerance / filter-vs-group distinctions cleanly without leaking values, and test whether synthesized few-shots recover `qwen2.5-coder:7b` Pagila holdout accuracy above 85% and cut wrong-answer rate below 10%.
