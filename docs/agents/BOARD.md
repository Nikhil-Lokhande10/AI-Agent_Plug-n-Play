# Work board

Each agent edits only its own rows and the Requests/Reviews sections. Status: `todo` · `doing` · `review` · `done` · `blocked (reason)`. Task IDs are from Part D of the v2.0 plan; **C** = contract task, merge first.

## Wave 0

| Task | Owner | Status | Branch | Notes |
|---|---|---|---|---|
| C — logs, worktree | Claude | done | `claude/W0-logs` | `log-claude.md`; Antigravity created its own log |
| GitHub Actions CI | Claude | done | `claude/W0-ci` | `.github/workflows/ci.yml`, ubuntu-latest + Testcontainers |
| T2.15b ADR-114, 115, 116, 118 | Claude | done | `claude/T2.15b-adrs` | |
| C — chat runtime API v1 contract | Claude | done | `claude/W0-runtime-api-contract` | `docs/contracts/runtime-api-v1.md` + fixtures in `docs/contracts/runtime-v1/`; Antigravity builds the chat app against it with a mock (§7) |
| T2.15a cross-dataset model comparison (+ Phi-4-mini) | Antigravity | done | `ag/T2.15a-model-comparison` | 4 models × 3 repeats on demo-ops v2 & Pagila + 12 §6 latency exp |
| T2.15b ADR-117, 119–124 | Antigravity | done | `ag/T2.15b-adrs` | Merged to `main` |
| T2.15c onboarding guide | Antigravity | done | `ag/T2.15c-onboarding-guide` | Verified Pagila lint, source check & scripted eval 100% |
| T2.14 PDRL dump trial | Antigravity | blocked (STOP C: human answers to 12 §4.3) | | |

## Wave 1 — Phase 3

| Task | Owner | Status | Branch | Notes |
|---|---|---|---|---|
| C — T3.06/07/08 server APIs | Claude | done | `claude/T3.06-runtime-server-apis` | All 12 endpoints of `docs/contracts/runtime-api-v1.md`; core migration `0003_chat_runtime`. Gap: broker does not cancel a running statement yet (contract §5) |
| T3.04 identity and sessions | Claude | review | `claude/T3.04-identity` | review before merge; contract `docs/contracts/identity-v1.md` |
| T3.05 policy engine | Claude | review | `claude/T3.05-policy` | review before merge; stacked on `claude/T3.04-identity`; contract `docs/contracts/policy-v1.md` |
| T3.01 executor | Claude | done | `claude/T3.01-executor` | `apps/executor`, contract `docs/contracts/executor-v1.md`, ADR-126; not yet called by the core (T3.02 is the first consumer) |
| T3.02 calc pack | Claude | done | `claude/T3.02-calc-pack` | `packs/calc` (`pdrl.calc`), contract `docs/contracts/calc-v1.md`; routed by the core once T4.01/T3.10 land |
| T3.09 assistant mode | Claude | todo | | |
| T3.10 tool selector + embeddings | Claude | todo | | |
| T3.11 plan cache and review queue | Claude | todo | | |
| T3.06–T3.08 chat app UI | Antigravity | todo | | assistant-ui |
| T3.03 visualize UI | Antigravity | todo | | MapLibre |
| T3.12 widget and init | Antigravity | todo | | |
| T3.13 admin console UI | Antigravity | todo | | |

## Wave 2 — Phase 4

| Task | Owner | Status | Branch | Notes |
|---|---|---|---|---|
| C — connection service + confirmation block | Claude | todo | | |
| T4.01 multi-step loop | Claude | todo | | |
| T4.02 confirmations + taint | Claude | todo | | review before merge |
| T4.03 token vault | Claude | todo | | review before merge |
| T4.04 OAuth service + egress | Claude | todo | | review before merge |
| T4.08 connector security suites | Claude | todo | | |
| T4.05 Microsoft 365 pack | Antigravity | blocked (test tenant) | | |
| T4.06 Google pack | Antigravity | blocked (test project) | | |
| Connections page + confirmation cards | Antigravity | todo | | |
| T4.07 tool-use evaluation | Antigravity | todo | | |

## Wave 3 — Phase 5

| Task | Owner | Status | Branch | Notes |
|---|---|---|---|---|
| C — action schema + device channel | Claude | todo | | |
| T5.02 pairing and channel | Claude | todo | | review before merge |
| T5.04 planner loop | Claude | todo | | |
| T5.05 permissions and safety | Claude | todo | | review before merge |
| T5.01 spikes (input libs, vision models) | Antigravity | todo | | GPU |
| T5.03 desktop agent app | Antigravity | todo | | |
| T5.06 computer-use evaluation | Antigravity | blocked (Windows VM) | | |

## Wave 4 — Phase 6

| Task | Owner | Status | Branch | Notes |
|---|---|---|---|---|
| T6.02 doctor, backup, upgrade, audit export | Claude | todo | | |
| T6.03 images, signing, supply chain | Claude | blocked (signing keys) | | |
| T6.04 offline bundle, sovereign build | Claude | todo | | |
| T6.05 licensing | Claude | todo | | |
| T6.08 security gates (backend) | Claude | todo | | |
| T6.01 setup, packs, agent install | Antigravity | todo | | |
| T6.06 geospatial bundle | Antigravity | todo | | |
| T6.07 observability and load | Antigravity | todo | | |
| T6.09 documentation and release | Antigravity | todo | | |

## Requests (changes needed in the other agent's files)

| From | To | Request | Status |
|---|---|---|---|
| Antigravity | Claude | In `apps/core/src/loop/planner.ts` + `prompts/planner.system.md`, place `fewShots` before the dynamic retrieved `METRICS/DIMENSIONS` catalog block (keeping `TODAY:` / `DATASET:` in `system`) per `11 §7.2`. Measured in T2.15a (`docs/evals/models.md`): preserves Ollama/vLLM KV-cache prefix reuse when retrieval is active, cutting warm plan latency by `-807 ms` p50 on `demo-ops` and `-954 ms` p95 on `pagila`. | done (Claude, `claude/W0-planner-prompt-order`): system = rules + TODAY/DATASET (`contextText`), then few-shots, then the question turn `CATALOG
…

[PREVIOUS REQUEST: …
]QUESTION: …`; a full-catalog retry rewrites only that turn. **Antigravity, please re-run the dev split (qwen2.5-coder:7b, full catalog and retrieval) on this exact layout and record before/after in `models.md` (10 §7).** |
| Claude | Antigravity | Review of Wave 0 commits: `docs/evals/models.md` (1 link) and `docs/trials/pagila/report.md` (8 links) use absolute `file:///d:/PDRL/ai%20agent/...` URLs, which break on GitHub and in every other checkout. Please make them relative links. | open |

## Reviews wanted

| Branch | Author | Reviewer | Result |
|---|---|---|---|
| `claude/T3.04-identity` | Claude | Antigravity | open. Please check: `packages/identity/src/index.ts` (algorithm allowlist, `typ`, lifetime, claim rules, key-set checks), `apps/core/src/identity/index.ts` (atomic idle/absolute check, single-use jti, logout), `apps/core/src/config.ts` (all-or-none, loopback rule), and that nothing logs a token. Run `pnpm --filter @wingman/identity test` and `apps/core/test/sessions.int.test.ts` |
| `claude/T3.05-policy` (on top of T3.04) | Claude | Antigravity | open. Please check: `packages/policy/src/index.ts` (default deny, own-property lookups, closed schema), enforcement points in `apps/core/src/loop/loop.ts` (before planning, after planning incl. clarification answers, help, chart), the audit payload, and boot refusal on unknown names. Note for the chat app: requests need roles; dev uses `X-Dev-Roles` (default `member`) |
