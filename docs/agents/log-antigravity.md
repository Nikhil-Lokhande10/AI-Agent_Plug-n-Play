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
