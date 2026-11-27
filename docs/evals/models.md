# Real-model evaluation results (02 §6)

Hardware: Intel i7-13700HX, 16 GB RAM, NVIDIA RTX 4050 Laptop 6 GB (driver 572.83), Ollama 0.40.18, Windows 11.
Prompt: `apps/core/src/loop/prompts/planner.system.md` as in 01 §12.2 (unchanged). Golden sets: 68 in-scope, 15 refuse, 10 follow-ups; clock 2026-11-15T10:00+05:30.

| date | model | quant | provider | accuracy (dev / holdout) | coverage | refusal precision | follow-up accuracy | p50 / p95 plan | repairs / item | stability (×3) | notes |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-11-27 | qwen2.5-coder:7b (Alibaba) | Q4_K_M | ollama | 68.3% overall (67.8% / 69.2%) | 97.5% | 93.3% | 33.3% | 10.6 s / 28.2 s | 0.03 | 97.8% | Run started at commit 8fe2db7 (before the audit fixes; prompt unchanged). Failure analysis pending. Report: `reports/eval-20261127T070437Z-ollama-qwen2.5-coder_7b.md` (git-ignored). |

Pending: a second, non-Chinese model (llama3.2:3b is installed), failure-pattern notes, and any prompt change measured on the dev split only.
