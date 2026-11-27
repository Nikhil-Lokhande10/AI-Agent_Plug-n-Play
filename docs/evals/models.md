# Real-model evaluation results (02 §6)

Hardware: Intel i7-13700HX, 16 GB RAM, NVIDIA RTX 4050 Laptop 6 GB (driver 572.83), Ollama 0.40.18, Windows 11.
Prompt: `apps/core/src/loop/prompts/planner.system.md` as in 01 §12.2 (unchanged). Golden sets: 68 in-scope, 15 refuse, 10 follow-ups; clock 2026-11-15T10:00+05:30.

| date | model | quant | provider | accuracy (dev / holdout) | coverage | refusal precision | follow-up accuracy | p50 / p95 plan | repairs / item | stability (×3) | notes |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-11-27 | qwen2.5-coder:7b (Alibaba) | Q4_K_M | ollama | 68.3% overall (67.8% / 69.2%) | 97.5% | 93.3% | 33.3% | 10.6 s / 28.2 s | 0.03 | 97.8% | Run started at commit 8fe2db7 (before the audit fixes; prompt unchanged). Failure analysis pending. Report: `reports/eval-20261127T070437Z-ollama-qwen2.5-coder_7b.md` (git-ignored). |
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

Next: rerun both models with `--repeat 3` on all splits using the kept prompt and few-shots (B, C, D), and add those rows above. A final run was started on 2026-11-27 and stopped at the user's request before it finished (no report).
