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

All three candidate local models were smoke-tested with Ollama `format` structured JSON Schema constrained output (all 3 validated) and fit on a 6 GB VRAM laptop GPU at `num_ctx: 4096` (`WINGMAN_OLLAMA_NUM_CTX=4096`, Ollama `0.40.18` in Docker `--gpus all`).

| Model | Origin | GGUF / Size | Licence Name | Commercial Use? | On-Prem Redistribution? | Obligations / Restrictions | User-Count Limit | GPU Fit (6 GB VRAM) | Structured JSON (`format`) |
|---|---|---|---|---|---|---|---|---|---|
| `qwen2.5-coder:7b` | Alibaba (China) | Q4_K_M, 4.7 GB (5.2 GB loaded) | **Apache License 2.0** | Yes | Yes | Retain copyright/licence notice & Notice/CHANGES if modified; permissive OSI open source | None | Partial (`18%/82% CPU/GPU`, 4,218 MiB VRAM) | Pass |
| `llama3.2:3b` | Meta (USA) | Q4_K_M, 2.0 GB (2.6 GB loaded) | **Llama 3.2 Community License** | Yes | Yes | "Built with Llama" attribution, naming rules for derivatives, Meta Acceptable Use Policy | Separate commercial licence required above **700M MAU** | **100% GPU** (2,678 MiB VRAM) | Pass |
| `gemma3:4b` | Google (USA) | Q4_K_M, 3.4 GB (2.9 GB loaded) | **Gemma Terms of Use** | Yes | Yes (with conditions) | Google Gemma Prohibited Use Policy & redistribution notice must travel downstream to end users | None | **100% GPU** (3,870 MiB VRAM) | Pass |

## Pagila (Trial 1) Results (2026-12-03, zero-shot `--fewshot none`, `--repeat 3`)

Source: `pagila` (64 golden [39 dev / 25 holdout], 14 refuse, 9 follow-ups), clock `2007-10-02T10:00:00-04:00`, semantic layer `2026-12-02.1`. Full failure & retrieval analysis in [pagila/report.md](file:///d:/PDRL/ai%20agent/docs/trials/pagila/report.md).

| model | mode | accuracy (dev / holdout) | coverage | wrong-answer rate | refusal precision | follow-ups | retrieval recall@K | p50 / p95 plan | p50 prompt tokens | repairs / item | stability |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `scripted` (×1) | baseline | **100.0%** (100% / 100%) | 100.0% | **0.0%** | 100.0% | 100.0% | 100.0% | 0 / 2 ms | 0 | 0.00 | — |
| `qwen2.5-coder:7b` | full catalog | **80.4%** (87.0% / 68.3%) | 87.5% | **17.2%** | 85.7% | 87.5% | 100.0% | 2.74 s / 7.05 s | 2,415 | 0.14 | 97.7% |
| `qwen2.5-coder:7b` | retrieval override (`max=8`) | **76.2%** (82.1% / 66.1%) | 87.5% | **20.8%** | **92.9%** | 87.5% | **98.2%** | 3.20 s / 8.20 s | 2,167 | 0.35 (51 retries) | 96.6% |
| `llama3.2:3b` | full catalog | **42.9%** (38.9% / 50.0%) | 43.8% | **25.0%** | 78.6% | 16.7% | 100.0% | 1.10 s / 4.43 s | 2,409 | 0.47 | 100.0% |
| `gemma3:4b` | full catalog | **22.6%** (29.0% / 13.0%) | 59.9% | **46.4%** | 85.7% | 0.0% | 100.0% | 1.76 s / 7.35 s | 2,613 | 0.56 | 93.1% |
