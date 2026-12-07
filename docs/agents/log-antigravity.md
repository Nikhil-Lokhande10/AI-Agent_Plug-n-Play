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
