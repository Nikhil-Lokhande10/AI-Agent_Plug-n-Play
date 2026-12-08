# Calc pack v1 (`pdrl.calc`, T3.02)

Owner: Claude. Code: `packs/calc` (`compute.ts` evaluator and statistics, `datasets.ts` executor operations, `schemas.ts` tool inputs, manifest `in.pdrl.agent/manifest.json`). Tests: `packs/calc/test/*.test.ts`. Golden set: `packs/calc/evals/calc-golden.yaml`. Built on the executor (T3.01, `executor-v1.md`) and the pack-kit `executor` permission.

## 1. Principle

The model says **what** to compute; deterministic code computes it (FR-CALC-01). The model never writes a result, never sees a row value (CLAUDE.md rule 3), and never writes a formula string, SQL or a column name the dataset lacks (rule 1).

**Deviation from the plan:** the plan names a "restricted math.js evaluator". To keep rule 1, a calculation is instead a JSON tree validated by schema, like the metric request: `{ "num": 18 }`, `{ "fn": "percent_of", "args": [...] }`, `{ "convert": <tree>, "from": "ha", "to": "acre" }`. No text is parsed and no dependency is added.

## 2. Tools (all `risk: read`, `cache: pure`)

| Tool | Input | Output |
|---|---|---|
| `calculate` | `{ expression }`. Functions: add, sub, mul, div, pow, neg, abs, sqrt, round (0–10 places), min, max, percent_of, percent_change, cagr(start, end, years); `convert` between units of one kind (length, area, volume, mass, time). ≤ 64 nodes, depth ≤ 12 | text + KPI |
| `column_stats` | `{ dataset, column, stat, p }`: count, sum, mean, median, percentile (p 0–100, linear interpolation), min, max, stddev (sample), growth and cagr (earliest → latest period; needs one value per period) | text + KPI |
| `aggregate` | `{ dataset, groupBy (≤ 3), measures (≤ 5: column + sum/avg/min/max/count) }` | text + table + dataset |
| `pivot` | `{ dataset, rows, columns, values, agg }`; at most 20 new columns | text + table + dataset |
| `join` | `{ left, right, on (≤ 3 shared keys of the same type), how: inner/left }`; clashing right-hand keys get `_2` | text + table + dataset |

- `aggregate`, `pivot` and `join` run in the executor. The SQL comes from fixed templates whose only names are positional (`c0`, `c1`, …); dataset keys, labels and values never enter SQL text (tested with hostile keys and values).
- Derived dataset ids are a hash of the operation and its input, so every tool is pure.
- Numbers are formatted in the tenant's locale; units come from the column or the conversion.

## 3. Refusals (an answer, not an error)

Refused with a plain sentence (`status: refused`, a refusal block): division by zero, change from zero, non-positive CAGR inputs, non-finite results, conversion across kinds, a column the dataset lacks (the message lists the ones it has), a non-number column for a statistic, a missing percentile, growth without a period column or with several values per period, a pivot wider than 20 columns, mismatched join key types, and **any dataset that was cut off at the row cap** (a total over part of the data is a wrong number, rule 16).

## 4. Audit

`auditDetails` carry the operation, function names, statistic, column key, and counts. Never values (tested).

## 5. Routing (T4.01)

Enabled with `WINGMAN_PACKS=sql,charts,calc`, `WINGMAN_EXECUTOR_SOCKET` and a policy granting `pdrl.calc/*`. After a data answer (or instead of a general answer) the core asks the model, with column keys/labels/kinds only and never values, whether one more tool is needed (`apps/core/src/loop/steps.ts`): at most 3 steps per turn; `"$dataset"` in an input is replaced by the latest dataset; each tool is policy-checked and schema-validated; an invalid input or unknown tool stops the steps and the data answer stands. Steps stop once the turn used 80% of `WINGMAN_TURN_TOKEN_BUDGET` (default 24,000; audit `budget: degraded`) or all of it (`exhausted`). Audit `run.finished` carries `steps`, `budget`, `stepError`. Each step adds one model call.

## 6. Not in this version
- Converting a whole column, temperature (affine) units, currency conversion (needs rates), and dates arithmetic beyond CAGR's period span.
