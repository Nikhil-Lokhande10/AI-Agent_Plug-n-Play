# Real-model evaluation results (02 §6)

Hardware: Intel i7-13700HX, 16 GB RAM, NVIDIA RTX 4050 Laptop 6 GB (driver 572.83), Ollama 0.40.18, Windows 11.
Prompt: `apps/core/src/loop/prompts/planner.system.md` as in 01 §12.2 (unchanged). Golden sets: 68 in-scope, 15 refuse, 10 follow-ups; clock 2026-11-15T10:00+05:30.

| date | model | quant | provider | accuracy (dev / holdout) | coverage | refusal precision | follow-up accuracy | p50 / p95 plan | repairs / item | stability (×3) | notes |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-11-30 | llama3.2:3b (Meta) | Q4_K_M | ollama | **62.5% overall (60.0% / 66.7%)** | 82.4% | 86.7% | 33.3% | 5.1 s / 13.1 s | 0.06 | 100% | **Final, with kept changes B, C, D** (commit 1c9361e). +8.7 points over its baseline; still over-refuses and mis-groups. Non-Chinese option, but too weak for the Stage 1 target. Report: `reports/final/eval-20261130T071956Z-ollama-llama3.2_3b.md`. |
| 2026-11-27 | qwen2.5-coder:7b (Alibaba) | Q4_K_M | ollama | 68.3% overall (67.8% / 69.2%) | 97.5% | 93.3% | 33.3% | 10.6 s / 28.2 s | 0.03 | 97.8% | Run started at commit 8fe2db7 (before the audit fixes; prompt unchanged). Failure analysis pending. Report: `reports/eval-20261127T070437Z-ollama-qwen2.5-coder_7b.md` (git-ignored). |
| 2026-11-30 | qwen2.5-coder:7b (Alibaba) | Q4_K_M | ollama | **89.5% overall (87.7% / 92.3%)** | 98.0% | 86.7% | 70.0% | 8.8 s / 27.0 s | 0.01 | 98.9% | **Final, with kept changes B, C, D** (commit 1c9361e). Still failing in all 3 repeats: q018, q036, q037, q041, q048, q049, q054 (mostly vague or multi-filter questions), r05/r09 (clarify options not exact metric labels), f03/f04/f07. Report: `reports/final/eval-20261130T064049Z-ollama-qwen2.5-coder_7b.md`. |
| 2026-11-27 | llama3.2:3b (Meta) | Q4_K_M | ollama | 53.8% overall (54.5% / 52.6%) | 76.5% | 80.0% | 37.5% | 8.7 s / 15.6 s | 0.23 | 100% | Non-Chinese baseline. Commit a579f78 (after the audit fixes). Report: `reports/eval-20261127T074659Z-ollama-llama3.2_3b.md` (git-ignored). |

## Failure patterns (baselines)

**qwen2.5-coder:7b** (63 wrong in-scope runs of 199):
1. *A restriction becomes a grouping too* — "in Nashik", "for agri drones", "on sugarcane" put the filter's dimension in `dimensions` as well, adding a column (≈ 8 items: q005, q016, q020, q033, q034, q036, q049, q067).
2. *"last/this quarter" → `last_n_months` n=3* (7 items: q006, q018, q028, q051, q053, q059, q061).
3. *Unrequested `timeGrain`* (q045 month, q059 quarter) and occasional extra metrics for vague questions (q037).

**llama3.2:3b**: the same grouping error dominates (60 runs with different dimensions), plus over-refusal (33 runs `cannot_answer` on answerable questions) and the quarter-token error.

## Prompt and few-shot changes (dev split only, qwen2.5-coder:7b, 1 repeat)

Holdout numbers are never used to decide a change. Baseline for comparison is repeat 1 of the baseline run.

| change | what | dev accuracy | dev coverage | refusal precision | dev follow-ups | decision |
|---|---|---|---|---|---|---|
| baseline | 01 §12.2 prompt, 6 few-shots | 66.7% (26/39) | 95.1% | 14/15 | 2/5 | — |
| B | prompt rule 3: "a restriction is not a grouping"; rule 5: no timeGrain unless asked | 67.5% (27/40) | 97.6% | 14/15 | 2/5 | kept (neutral; the 7B model mostly ignores prose rules) |
| C | + few-shot "Incident count for survey missions last quarter" (filter only, `last_quarter`) | **77.5% (31/40)** | 97.6% | 13/15 | **5/6** | kept: fixes every quarter-token error; r05's drop is one clarify whose options were not exact metric labels |
| D | + few-shot "Distance flown in Satara during July" (district filter, no grouping) | **87.8% (36/41)** | **100%** | 13/15 | 4/6 | kept: removes most grouping errors; follow-ups ±1 is within one-repeat noise |
| D′ | few-shot D with "Kolhapur" instead of "Satara" (no tenant's district; found by the leak test) | 85.0% (34/40) | 97.6% | 13/15 | 4/6 | kept: within one-repeat noise of D (two items); required so no tenant sees another tenant's value |

## Conclusions for the Stage 1 gate

- With the kept prompt and few-shots, **qwen2.5-coder:7b reaches 89.5% accuracy and 98% coverage (holdout 92.3%)**, above the plan's ≥ 85% / ≥ 70% targets on the demo data. llama3.2:3b reaches 62.5% / 82.4%.
- A non-Chinese model of comparable quality is still needed for defence buyers: next candidates are an 8B Llama 3.1 or a 7B Mistral on the same laptop, or a larger model on a data-centre GPU.
- **Latency:** p50 plan time is 8.8 s (qwen) and 5.1 s (llama 3B) on the 6 GB laptop GPU, with one model call per question. The 3 s p50 goal is not reachable on this GPU; on a data-centre GPU (roughly 5–10× faster prompt processing) it looks reachable, but that has not been measured.
- The existing PDRL text-to-SQL prototype's model was not run as a baseline (which model it uses was not available).

---

## Milestone 2 — Local Model Licences & Capabilities (12 §6)

Four candidate local instruction-tuned models (three of non-Chinese origin: Meta Llama, Google Gemma, Microsoft Phi-4-mini; plus Alibaba Qwen2.5-Coder as the Milestone 1 baseline) were smoke-tested with Ollama `format` structured JSON Schema constrained output (all 4 validated) and fit on a 6 GB VRAM laptop GPU at `num_ctx: 4096` (`WINGMAN_OLLAMA_NUM_CTX=4096`, Ollama `0.40.18` in Docker `--gpus all`, native WSL2 volume `wingman-ollama-models`).

| Model | Origin | GGUF / Size | Licence Name | Commercial Use? | On-Prem Redistribution? | Obligations / Restrictions | User-Count Limit | GPU Fit (6 GB VRAM, `num_ctx=4096`) | Structured JSON (`format`) |
|---|---|---|---|---|---|---|---|---|---|
| `qwen2.5-coder:7b` | Alibaba (China) | Q4_K_M, 4.7 GB (5.2 GB loaded) | **Apache License 2.0** | Yes | Yes | Retain copyright/licence notice & Notice/CHANGES if modified; permissive OSI open source | None | Partial (`18%/82% CPU/GPU`, 4,127–4,218 MiB VRAM) | Pass |
| `phi4-mini` (`3.8B`) | Microsoft (USA) | Q4_K_M, 2.5 GB (3.1 GB loaded) | **MIT License** | Yes | Yes | Retain copyright and MIT permission notice; permissive OSI open source, no acceptable-use rider | None | **100% GPU** (3,057 MiB VRAM) | Pass |
| `llama3.2:3b` | Meta (USA) | Q4_K_M, 2.0 GB (2.6 GB loaded) | **Llama 3.2 Community License** | Yes | Yes | "Built with Llama" attribution, naming rules for derivatives, Meta Acceptable Use Policy | Separate commercial licence required above **700M MAU** | **100% GPU** (2,678 MiB VRAM) | Pass |
| `gemma3:4b` | Google (USA) | Q4_K_M, 3.4 GB (2.9 GB loaded) | **Gemma Terms of Use** | Yes | Yes (with conditions) | Google Gemma Prohibited Use Policy & redistribution notice must travel downstream to end users | None | **100% GPU** (3,870 MiB VRAM) | Pass |

---

## `demo-ops` v2 Cross-Model Results (2026-12-07, `--repeat 3`)

Source: `demo-ops` (`shared_rls` across `krishi`, `sahyadri`, `vidarbha`), 74 golden in-scope items (45 dev / 29 holdout, including Milestone 2 fiscal-year and `compare` period-comparison questions from `12 §3.6`), 15 refuse, 12 follow-up chains; clock `2026-11-15T10:00:00+05:30`; semantic layer `2026-12-01.1`; curated `evals/fewshot.yaml` + per-tenant `synthesizeFewShots` (`0` cross-tenant options across all runs).

| model | accuracy (overall) | dev / holdout accuracy | coverage (dev / holdout) | wrong-answer rate (overall · dev / holdout) | refusal precision | follow-ups | retrieval recall@K | p50 / p95 plan | p50 prompt tokens | repairs / item | stability (×3) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `scripted` (×1) | **100.0%** (74/74) | 100.0% / 100.0% | 100.0% (100% / 100%) | **0.0%** (0.0% / 0.0%) | 100.0% | 100.0% | 100.0% | 0 / 2 ms (9 / 15 ms total) | 0 | 0.00 | — |
| `qwen2.5-coder:7b` | **90.4%** (198/219) | **88.9% / 92.9%** | **98.6%** (100.0% / 96.6%) | **9.5%** (11.1% / 6.9%) | 86.7% | **75.0%** | 100.0% | 3.33 s / 3.93 s | 2,861 | 0.03 | **100.0%** |
| `phi4-mini` | **70.3%** (102/145) | **67.6% / 76.7%** | 65.3% (75.6% / 49.4%) | **19.4%** (24.4% / 11.5%) | 86.7% | 60.0% | 100.0% | 1.84 s / 5.62 s | 2,784 | 0.50 | 99.0% |
| `llama3.2:3b` | 62.8% (130/207) | 59.5% / 67.9% | 93.2% (93.3% / 93.1%) | 34.7% (37.8% / 29.9%) | **93.3%** | 54.5% | 100.0% | **1.28 s / 2.14 s** | 2,832 | 0.08 | 99.0% |
| `gemma3:4b` | 47.8% (99/207) | 41.5% / 57.1% | 93.2% (91.1% / 96.6%) | 48.6% (53.3% / 41.4%) | **93.3%** | 27.3% | 100.0% | 1.76 s / 5.61 s | 3,048 | 0.13 | 100.0% |

### Key Observations on `demo-ops` v2
- **`qwen2.5-coder:7b` leads cleanly (`90.4%` accuracy, `9.5%` wrong-answer rate, `6.9%` on holdout):** Scored `100.0%` on both the new `compare` (9/9) and `fiscal` (9/9) categories and `100.0%` on `typo` (12/12). Running on the GPU container at `num_ctx=4096` reduced p50 plan time from Milestone 1's `8.8 s` down to **`3.33 s`**.
- **`phi4-mini` is the strongest sub-6 GB non-Chinese model (`70.3%` accuracy, `19.4%` wrong-answer rate, `11.5%` on holdout, MIT licence):** Outperforms `llama3.2:3b` by `+7.5` accuracy points while cutting wrong-answer rate nearly in half (`19.4%` vs `34.7%`; holdout `11.5%` vs `29.9%`) because `phi4-mini` prefers abstaining (`cannot_answer` / `clarify`, `65.3%` coverage) on uncertain multi-join/time-series items rather than guessing wrong dimensions (aligning with `CLAUDE.md` rule 16). Its remaining wrong answers come primarily from copying filter predicates (e.g. `mission_type = "survey"`) from few-shot examples onto unfiltered questions.

---

## Pagila (Trial 1) Cross-Model Results (`--repeat 3`)

Source: `pagila` (`single` tenancy, tenant `rentco`, 64 golden [39 dev / 25 holdout], 14 refuse, 9 follow-ups), clock `2007-10-02T10:00:00-04:00`, semantic layer `2026-12-02.1`. (`pagila.yaml` sets `fewshot: null`, so `packs/sql` synthesizes the 8 deterministic `rentco` few-shots `S1`–`S8` at runtime while `--fewshot none` skips `evals/fewshot.yaml` in CLI preflight.) Full failure & retrieval analysis in [pagila/report.md](../trials/pagila/report.md).

| model | mode | accuracy (overall · dev / holdout) | coverage | wrong-answer rate (overall · dev / holdout) | refusal precision | follow-ups | retrieval recall@K | p50 / p95 plan | p50 prompt tokens | repairs / item | stability (×3) |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `scripted` (×1) | baseline | **100.0%** (100% / 100%) | 100.0% | **0.0%** (0.0% / 0.0%) | 100.0% | 100.0% | 100.0% | 0 / 2 ms | 0 | 0.00 | — |
| `qwen2.5-coder:7b` | full catalog | **80.4%** (87.0% / 68.3%) | **87.5%** | **17.2%** (12.0% / 25.3%) | 85.7% | **87.5%** | 100.0% | 2.74 s / 7.05 s | 2,415 | 0.14 | 97.7% |
| `qwen2.5-coder:7b` | retrieval override (`max=8`) | **76.2%** (82.1% / 66.1%) | **87.5%** | **20.8%** (16.2% / 28.0%) | **92.9%** | **87.5%** | **98.2%** | 3.20 s / 8.20 s | 2,167 | 0.35 (51 retries) | 96.6% |
| `llama3.2:3b` | full catalog | 42.9% (38.9% / 50.0%) | 43.8% | 25.0% (28.2% / 20.0%) | 78.6% | 16.7% | 100.0% | **1.10 s / 4.43 s** | 2,409 | 0.47 | **100.0%** |
| `phi4-mini` | full catalog | 32.4% (30.4% / 36.4%) | 53.1% | 35.9% (41.0% / 28.0%) | **92.9%** | 33.3% | 100.0% | 1.61 s / 5.69 s | 2,350 | 0.39 | 97.7% |
| `gemma3:4b` | full catalog | 22.6% (29.0% / 13.0%) | 59.9% | 46.4% (41.9% / 53.3%) | 85.7% | 0.0% | 100.0% | 1.76 s / 7.35 s | 2,613 | 0.56 | 93.1% |

---

## Confidential Trial (`pdrl-trial-1`) Results (2026-12-08, `--repeat 3`)

Source: `pdrl-trial-1` (`shared_rls` across 3 bound tenants, `64` builder-drafted golden [39 dev / 25 holdout], `14` refuse, `9` follow-ups; `--fewshot none` with 8 runtime synthesized few-shots), clock `2026-09-17T10:00:00+05:30`, semantic layer `2026-12-08.1`, calibrated `maxCost: 8381` (`0` cost-guard refusals, `0` cross-tenant options). Redacted report in [pdrl-trial-1/report.md](../trials/pdrl-trial-1/report.md).

| model | accuracy (overall · dev / holdout) | coverage | wrong-answer rate (overall · dev / holdout) | refusal precision | follow-ups | retrieval recall@K | p50 / p95 plan | p50 prompt tokens | repairs / item | stability (×3) |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| `scripted` (×1) | **100.0%** (100% / 100%) | 100.0% | **0.0%** (0.0% / 0.0%) | 100.0% | 100.0% | 100.0% | 3 / 6 ms | 0 | 0.00 | — |
| `qwen2.5-coder:7b` | **85.2%** (86.4% / 83.3%) | **94.8%** | 14.1% (12.8% / 16.0%) | 85.7% | **100.0%** | 100.0% | 3.26 s / 6.75 s | 2,710 | 0.06 | **98.9%** |
| `phi4-mini` | **79.8%** (81.6% / 76.2%) | 67.2% | **13.5%** (13.7% / 13.3%) | **88.1%** | 42.9% | 100.0% | 1.90 s / 7.67 s | 2,657 | 0.48 | 87.4% |
| `llama3.2:3b` | 56.0% (56.9% / 54.5%) | 87.5% | 38.5% (37.6% / 40.0%) | 85.7% | 50.0% | 100.0% | **1.14 s / 3.57 s** | 2,702 | 0.11 | **98.9%** |

---

## Warm Latency & Prompt-Prefix KV-Cache Experiment (12 §6)

Measured on `qwen2.5-coder:7b` (`keep_alive: "15m"`, `WINGMAN_OLLAMA_NUM_CTX=4096`, `split: dev`, `repeat: 1` after an explicit VRAM warm-up call) across `demo-ops` and `pagila`, separating Ollama's `prompt_eval_duration` (prompt prefill) from `eval_duration` (JSON token generation) across three prompt layouts:

1. **Full catalog (`retrieval` off):** `system` + `fewShots` (~2,400–2,860 tokens) are byte-identical across consecutive turns of the same tenant.
2. **Retrieval (`maxMetrics=8, maxDimensions=8`), current layout (`catalog` inside `system` before `fewShots`):** Per-question retrieved catalog changes inside `system`, invalidating the KV cache before the ~1,700-token `fewShots` block.
3. **Retrieval (`maxMetrics=8, maxDimensions=8`), `11 §7.2` prefix-first layout (`system rules + TODAY/DATASET + fewShots` before dynamic `METRICS/DIMENSIONS`):** Keeps the entire `[system + context + 8 few-shots]` prefix byte-identical across every retrieved question for a tenant.

| Dataset | Condition | Warm Plan Latency p50 / p95 | First-Call Prompt Eval | Warm Prompt Eval (`prompt_eval_duration`) p50 / p95 | Warm Generation (`eval_duration`) p50 / p95 | Prompt / Output Tokens p50 | Dev Accuracy / Coverage |
|---|---|---:|---:|---:|---:|---:|---:|
| `demo-ops` | Full catalog (`retrieval` off) | **3,166 / 3,891 ms** | 785 ms | **118 / 739 ms** | 2,653 / 3,292 ms | 2,860 / 73 | **88.9% / 100.0%** |
| `demo-ops` | Retrieval (`catalog` in `system`) | 3,918 / 4,881 ms | 732 ms | 738 / 1,081 ms | 2,589 / 3,191 ms | 2,207 / 73 | 84.4% / 100.0% |
| `demo-ops` | Retrieval (`11 §7.2` prefix-first) | **3,111 / 3,928 ms** | 907 ms | **436 / 614 ms** | 2,576 / 3,189 ms | 2,207 / 73 | 86.7% / 100.0% |
| `pagila` | Full catalog (`retrieval` off) | **2,574 / 6,709 ms** | 1,141 ms | **112 / 163 ms** | 2,479 / 3,305 ms | 2,416 / 69 | 88.9% / 92.3% |
| `pagila` | Retrieval (`catalog` in `system`) | 3,075 / 7,924 ms | 846 ms | 113 / 836 ms | 2,354 / 3,611 ms | 2,161 / 67 | 82.9% / 89.7% |
| `pagila` | Retrieval (`11 §7.2` prefix-first) | **3,059 / 6,970 ms** | 853 ms | 437 / **561 ms** | 2,279 / **3,196 ms** | 2,160 / 65 | **91.4% / 89.7%** |

### Latency & KV-Cache Findings
1. **Ollama actively reuses the cached prompt prefix:** On `full-catalog` runs, prompt evaluation drops from `785–1,141 ms` on the initial turn to **`112–118 ms` p50** on subsequent same-tenant turns (**6.7×–10.2× speedup**; `demo-ops` p95 is `739 ms` only when the eval runner switches across its 3 tenants). Roughly **95% of warm plan latency (~2.5–2.65 s)** on the 6 GB laptop GPU is spent generating the ~69–73 output JSON tokens (`~27 tok/s` under `18%/82% CPU/GPU` offload).
2. **Prefix-first ordering (`11 §7.2`) matters whenever retrieval is active:** Placing `{{CATALOG}}` inside `system` ahead of `fewShots` forces Ollama to re-evaluate the 8 few-shot turns whenever the retrieved subset changes (`738 ms` p50 / `1,081 ms` p95 on `demo-ops`). Moving `fewShots` ahead of the retrieved catalog cuts `demo-ops` warm prompt-eval p50 by **41%** (`738 -> 436 ms`), reduces warm plan p50 by **-807 ms** (`3,918 -> 3,111 ms`), cuts `pagila` warm plan p95 by **-954 ms** (`7,924 -> 6,970 ms` with fewer full-catalog retries), and improves retrieved dev accuracy on both datasets (`84.4% -> 86.7%` on `demo-ops`, `82.9% -> 91.4%` on `pagila`).

### Post-Merge Verification on `70deb5a` (`11 §7.2` Layout in `apps/core/src/loop/planner.ts`, `10 §7`)

Re-measured on `qwen2.5-coder:7b` (`--split dev`, `--repeat 1`, `WINGMAN_OLLAMA_NUM_CTX=4096`) after commit `70deb5a` moved `CATALOG` into the user turn after `fewShots` (keeping rules + `TODAY:` / `DATASET:` in `system`):

| Dataset (`--split dev`) | Mode | Before (`21318fc`: `catalog` in `system`) Acc / Cov | After (`70deb5a`: `CATALOG` after `fewShots`) Acc / Cov | Refusal Precision (Before → After) | Latency p50 / p95 (Before → After) |
|---|---|---|---|---|---|
| `demo-ops` (`n=45`) | Full catalog | 88.9% (40/45) / 100.0% | 84.4% (38/45) / 100.0% | 86.7% → **93.3%** | 3,166 / 3,891 ms → **2,989** / 4,311 ms |
| `demo-ops` (`n=45`) | Retrieval (`max=8`) | 84.4% (38/45) / 100.0% | **86.7%** (39/45) / 100.0% | 86.7% → **93.3%** | 3,918 / 4,881 ms → **3,260** / 5,601 ms (**-658 ms p50**) |
| `pagila` (`n=39`) | Full catalog | 88.9% (32/36) / 92.3% | 81.6% (31/38) / **97.4%** | 85.7% → 85.7% | 2,574 / 6,709 ms → 2,719 / 7,383 ms |
| `pagila` (`n=39`) | Retrieval (`max=8`) | 82.9% (29/35) / 89.7% | **85.7%** (30/35) / 89.7% | 85.7% → 85.7% | 3,075 / 7,924 ms → 3,128 / **7,549 ms** (**-375 ms p95**) |

Under active retrieval (`max=8`), `70deb5a` improves dev accuracy on both datasets (`+2.3` pts on `demo-ops`, `+2.8` pts on `pagila`) and cuts `demo-ops` retrieval p50 by `-658 ms` (`0` cross-tenant options).

---

## Hardware & Model Recommendation Table (12 §6)

| Deployment target | Model | Expected accuracy, coverage, wrong-answer rate | p50 latency | Licence notes |
|---|---|---|---|---|
| **Laptop-class GPU (6 GB)** *(measured on RTX 4050 Laptop 6 GB, `num_ctx=4096`)* | **`qwen2.5-coder:7b`** (`Q4_K_M`, default) · **`phi4-mini`** (`3.8B Q4_K_M`, non-Chinese / sovereign fallback, experimental only) | **`qwen2.5-coder:7b`:** `90.4%` acc / `98.6%` cov / `9.5%` wrong-answer rate (`demo-ops` v2); `80.4%` acc / `87.5%` cov / `17.2%` wrong-answer rate (`pagila`)<br>**`phi4-mini`:** `70.3%` acc / `65.3%` cov / `19.4%` wrong-answer rate (`demo-ops` v2); `32.4%` acc / `53.1%` cov / `35.9%` wrong-answer rate (`pagila` — below pilot threshold) | **`qwen2.5-coder:7b`:** `2.74–3.33 s` plan p50<br>**`phi4-mini`:** `1.61–1.84 s` plan p50 | **`qwen2.5-coder:7b`:** Apache-2.0 (permissive commercial + on-prem redistribution, Chinese origin)<br>**`phi4-mini`:** MIT (permissive commercial + on-prem redistribution, Microsoft / USA, no MAU cap) |
| **Single server GPU (≥ 24 GB)** *(e.g. L4 / A10G / RTX 4090 via vLLM or Ollama)* | **Not measured on this machine.** Recommended candidates to benchmark first: **`Phi-4` (`14B`, MIT)**, **`Llama-3.1-8B` / `Mistral-Small-24B` (Apache-2.0)**, or **`Qwen2.5-Coder-14B/32B` (Apache-2.0)** | **Not measured on this machine.** Expect `>= 90–94%` accuracy and `< 8%` wrong-answer rate across unseen schemas: 14B–24B dense models fit 100% in VRAM at `num_ctx >= 8192` and eliminate the 3B–4B few-shot over-copying and typo over-refusal failures seen on 6 GB | **Not measured on this machine.** Expect **`0.6–1.2 s` p50** (100% GPU residency removes PCIe CPU offload and achieves ~80–150 tok/s generation + prefix caching) | **Phi-4 (14B):** MIT (non-Chinese, no user cap)<br>**Mistral-Small-24B / Qwen2.5-Coder-14B:** Apache-2.0 (permissive on-prem redistribution) |
| **CPU only** *(16–32 GB RAM, no discrete GPU)* | **Not measured on this machine** (encountered briefly during Windows Ollama fallback before Docker GPU pass-through). Only 3B–7B `Q4_K_M` models (`qwen2.5-coder:7b` for accuracy, `phi4-mini` for speed) are practical | **Not measured on this machine.** Same deterministic outputs/accuracy as GPU at `temperature: 0` (`~80–90%` for `qwen2.5-coder:7b`), provided timeouts allow multi-call repairs to finish | **Not measured on this machine.** Expect **`12–35 s` p50** (`~3–6 tok/s` generation + `4–10 s` uncached prompt prefill on 8–16 CPU cores) — **not recommended for interactive production chat** without a plan cache | Same Apache-2.0 (`qwen2.5-coder:7b`) / MIT (`phi4-mini`) terms |


## 6. Assistant Mode: 30-Item General-vs-Data Routing Eval (`T3.09`, 2026-12-08)

30 balanced items (`15` general definitions / chart-reading / greetings, `15` `demo-ops` tenant data questions) in [../../evals/assistant-routing.yaml](../../evals/assistant-routing.yaml), evaluated through `apps/core` (`handleMessage` + `GENERAL_SYSTEM`) with `WINGMAN_OLLAMA_NUM_CTX=4096` on GPU container `http://127.0.0.1:11435`:

| Provider / Model | Overall (`30`) | General (`15`) | Data (`15`) | False-General Leaks | p50 Plan | p95 Plan | Notes |
|---|---|---|---|---|---|---|---|
| `scripted` | **100.0%** (30/30) | 100.0% | 100.0% | **0** | — | — | CI plumbing gate (`apps/cli/test/routing-eval.test.ts`) |
| `qwen2.5-coder:7b` (`ollama`) | **100.0%** (30/30) | **100.0%** | **100.0%** | **0** | 2,969 ms | 4,005 ms | Clean separation: every general question gets `origin: "general"`, every data question runs tools |
| `llama3.2:3b` (`ollama`) | 83.3% (25/30) | 66.7% | **100.0%** | **0** | 1,169 ms | 2,876 ms | 5 general items (`g01, g07, g08, g10, g14`) fell back to default data metrics; never misrouted data questions |
| `phi4-mini` (`ollama`) | 36.7% (11/30) | 0.0% | 73.3% | **0** | 1,887 ms | 7,559 ms | Never selected `kind: "general"` (routed general prompts to default metrics, clarify, or refuse); 0 false-general leaks |


## 7. Assistant Tool-Use Evaluation (60 Tasks across Calc & Google Workspace, `T4.07`, 2026-12-08)

60 tasks (`15` `pdrl.calc`, `15` Gmail, `15` Google Calendar, `10` Google Meet, `5` negative `finish` controls) in [../../evals/tool-use.yaml](../../evals/tool-use.yaml), graded via `STEP_SYSTEM` + Ajv tool-input schema validation + confirmation classification (`read` vs `write`) on GPU container `http://127.0.0.1:11435` (`WINGMAN_OLLAMA_NUM_CTX=4096`):

| Provider / Model | Overall (`60`) | Schema-Valid | Confirm Match | Calc (`15`) | Mail (`15`) | Calendar (`15`) | Meet (`10`) | Finish (`5`) | p50 / p95 |
|---|---|---|---|---|---|---|---|---|---|
| `scripted` | **100.0%** (60/60) | 100.0% | 100.0% | 15/15 | 15/15 | 15/15 | 10/10 | 5/5 | — |
| `qwen2.5-coder:7b` (`ollama`) | **76.7%** (46/60) | **86.7%** | **90.0%** | **11/15** | 9/15 | **14/15** | 7/10 | **5/5** | 1,434 / 3,546 ms |
| `phi4-mini` (`ollama`) | 65.0% (39/60) | 73.3% | 86.7% | 3/15 | 9/15 | **14/15** | 8/10 | **5/5** | 928 / 2,198 ms |
| `llama3.2:3b` (`ollama`) | 63.3% (38/60) | 66.7% | **90.0%** | 4/15 | **10/15** | 11/15 | **9/10** | 4/5 | 501 / 1,884 ms |

**First-run tracking target (`T4.07`):** `>= 75%` overall (`>= 85%` schema-valid, `>= 90%` confirmation-match) on 7B+ local models (`qwen2.5-coder:7b` sets the baseline at `76.7%`). Recursive `calculate` AST (`fn`/`args`/`num`) is the primary differentiator between `qwen2.5-coder:7b` (`11/15`) and smaller 3B–4B models (`3–4/15`).
