# Claude progress log

One entry per task or merge: what changed, decisions, deviations, gate result. Folded into `docs/build/PROGRESS.md` at the end of each wave (PARALLEL-PLAN §3.9).

---

## 2026-12-07 — Wave 0 start

- Worktree `D:\PDRL\wingman-claude` set up from `origin/main`; `pnpm i` done; Node v24.23.0 first on PATH; Docker 29.9.3 up.
- Synced at `21318fc`: Antigravity merged T2.15a, T2.15b (ADR-117, 119–124) and T2.15c and created `log-antigravity.md`. Its BOARD request (few-shots before the retrieved catalog in the planner prompt, 11 §7.2) is taken by Claude after the Wave 0 contract.
- `gh` is not logged in, so merges are fast-forward pushes (PARALLEL-PLAN §3.3).

## 2026-12-07 — Wave 0: logs, CI, ADRs (`claude/W0-logs`, `claude/W0-ci`, `claude/T2.15b-adrs`)

- `.github/workflows/ci.yml`: one `gate` job on ubuntu-latest (Node from `.nvmrc`, pnpm cache, `pnpm install --frozen-lockfile`, pre-pull `postgres:18-alpine`, then build, typecheck, lint, test). The first GitHub run is the real check; the result is recorded in the next entry.
- ADR-114 (layer v2), ADR-115 (tenancy and bindings, with the path to multi-source tenants), ADR-116 (Dialect; MySQL `single` mode only, SQL Server `single` first), ADR-118 (calendar, fiscal year, locale). ADR-116 records a known gap: broker transaction strings and role-check queries are still inline in `packages/broker`, to move behind the interface with the second dialect.
- The three branches are stacked docs/CI-only commits; the gate ran once on the tip: build, typecheck, lint (0 errors, 10 accepted warnings), **406 tests green**.
