# Wingman: Claude + Antigravity parallel build plan

Status on 2026-12-07 · repository `Nikhil-Lokhande10/AI-Agent_Plug-n-Play`, `main` at `255bf2c` (+ the commit adding this file).

The three-person manual plan (`docs/plan/Wingman-Architecture-SDLC-and-Delivery-Plan-v2.0.docx`) stays as the team's **learning side project**. This file is the plan for the **main build**, done by two AI agents working at the same time: **Claude** (Claude Code) and **Antigravity** (Google Antigravity). Task IDs (T3.04 …) refer to Part D of that document; the scope, requirements and acceptance criteria there still apply.

Read with: `CLAUDE.md` (rules 1–16), `docs/agents/BOARD.md` (who is doing what), `docs/agents/REUSABLE-SOURCES.md` (libraries and models to use instead of writing from scratch).

---

## 1. Audit: what is done (checked, not just reported)

Checks run on 2026-12-07 by Claude on `main`:

| Check | Result |
|---|---|
| `pnpm -w build`, `pnpm -w typecheck` | Pass (12 packages) |
| `pnpm -w lint` | Pass: 0 errors, 10 accepted warnings (`noExplicitAny` in tests). The 6 errors seen first were in the plan generator Claude had just committed; `docs/plan/generator` is now outside the lint scope |
| `pnpm -w test` (Docker up) | **406 tests pass** in all 12 packages, incl. the scripted evals at 100% with 0 cross-tenant options (Antigravity's PROGRESS said 405) |
| `scripts/vocab-check.ts` | 0 hits |
| `scripts/check-confidential.ts` | 0 violations; the PDRL dumps and their intake notes are git-ignored, nothing confidential is tracked |

Progress against the 79-task plan (effort in the plan's learner focus-days):

| Phase | Tasks done | Plan-days done / total | State |
|---|---|---|---|
| P0 Foundations | 5/5 | 58 / 58 | Done |
| P1 Walking skeleton (Milestone 1) | 18/18 | 107 / 107 | Done |
| P2 Any database (Milestone 2) | 13/15 | 97 / 114 | T2.14 PDRL dump trial **blocked on human answers (STOP C)**; T2.15 model comparison, ADR-114…124, onboarding guide **to do** |
| P3 Chat assistant product | 0/13 | 0 / 111 | To do |
| P4 Tools and connectors | 0/8 | 0 / 69 | To do |
| P5 Computer use | 0/6 | 0 / 63 | To do |
| P6 Release 1 hardening | 0/9 | 0 / 89 | To do |
| P7 Platform v2 (optional) | 0/5 | 0 / 63 | To do |
| **Release 1 (P0–P6)** | **36/74** | **262 / 611 (43%)** | |
| **Everything** | **36/79** | **262 / 674 (39%)** | |

What exists in code: `apps/core`, `apps/cli`; `packages/{shared,pack-kit,semantic,broker,llm,audit,demo,onboarding}`; `packs/{sql,charts}`. Two data sources are configured (demo-ops, Pagila); the dev playground is the only UI.

---

## 2. How the work is split

The split follows the three departments of the manual plan, folded into two agents by strength and by what each already knows:

| | Claude | Antigravity |
|---|---|---|
| Departments | Platform & Security, plus the AI core (agent loop, policy, planner contracts) | Experience & Integrations, plus evaluation, trials and model runs |
| Why | Built the core contracts, broker, tenancy and role checks; strongest on security-critical backend and reviews | Has the in-IDE browser for UI work and testing, and the working GPU/Ollama setup; ran the Pagila trial, the dump intake and the model evals |
| Owns (files) | `apps/core/src/**` (except `public/`), `packages/{shared,pack-kit,semantic,broker,llm,audit}/**`, all core-DB migrations, new `packages/{identity,policy,secrets,connections,devices,license}`, `apps/executor`, root config (`package.json`, `turbo.json`, `biome.json`, `pnpm-workspace.yaml`, `CLAUDE.md`), `.github/` | `apps/web` (chat app), `apps/console`, `apps/desktop-agent`, `apps/core/public/dev/**`, `packs/{charts,visualize,m365,google,computer-use}` UI-side and connector code, `packages/onboarding`, `apps/cli/src/eval/**`, `evals/**`, `docs/{trials,guides,evals}/**` |
| Machine resources | Testcontainers only; never reseeds the shared dev DB; no GPU runs | The only agent that runs `pnpm demo:seed`, uses the shared dev DB on 55432, the trial DB on 55433 and the GPU (one 6 GB GPU fits one model at a time) |

**Rule for the other agent's files:** never edit them directly. Write a request in `docs/agents/BOARD.md` ("Requests" section). Small shared-contract changes (a new block type in `packages/shared/src/blocks.ts`, a new error code, a new route) are made by Claude, in a separate commit, before the consumer needs them.

---

## 3. Coordination protocol (both agents follow it exactly)

1. **Separate working folders.** Antigravity keeps `D:\PDRL\ai agent` (it holds the confidential dumps and trial setup, excluded via `.git/info/exclude`). Claude works in a git worktree:
   ```
   git -C "D:\PDRL\ai agent" worktree add "D:\PDRL\wingman-claude" -b claude/wave-0 origin/main
   ```
   then `pnpm i` there. Both share one `.git`, so branches are visible to both without pushing.
2. **One branch per task:** `claude/T3.04-identity`, `ag/T3.06-chat-shell`. Branch from the latest `origin/main`.
3. **`main` is always green.** To merge: `git fetch origin && git rebase origin/main`, run the full gate (`pnpm -w build && pnpm -w typecheck && pnpm -w lint && pnpm -w test`, Docker up), then `git push origin HEAD:main` (fast-forward only; if it is rejected, fetch, rebase, re-run the gate). Never force-push `main`.
4. **Review.**
   - *Before merge* for anything touching identity, sessions, secrets, OAuth, policy, confirmations, taint, the broker, computer-use safety or signing. Push the branch, add a "Review wanted" row in BOARD, and the other agent reviews the diff and replies in BOARD.
   - *After merge* for everything else. At each sync the other agent reads the new commits and files fix tasks in BOARD.
5. **Sync points:** at the start of every task and before every merge, `git fetch` and read BOARD.
6. **Dependencies (`pnpm-lock.yaml`):** add a dependency in its own small commit (with its PROGRESS line: name, version, why, licence) and merge it first. The other agent runs `pnpm i` after rebasing. Never resolve a lockfile conflict by hand: re-run `pnpm i`.
7. **Database migrations:** only Claude creates core-DB migrations. Antigravity requests schema changes in BOARD.
8. **Generated files:** after any change to `packages/shared` blocks or dataset schemas, run `pnpm gen:schemas` in the same commit.
9. **Progress notes:** each agent appends to its own log (`docs/agents/log-claude.md`, `docs/agents/log-antigravity.md`) to avoid conflicts. At the end of each wave, Claude folds both logs into `docs/build/PROGRESS.md`.
10. **Contracts first:** at the start of each wave the contract tasks (marked **C**) merge before the work that consumes them. Until then, the consumer codes against the contract document and a mock.
11. **Human gates** (the agents stop and ask): STOP C (real PDRL data), Microsoft/Google app registrations, the Windows test VM, signing and licence keys, and any rule in CLAUDE.md that a task seems to need to break.

---

## 4. Waves

Each wave lists work that can run at the same time. A wave ends when its gate passes; nothing in a later wave starts until its own dependencies have merged.

### Wave 0 — finish Milestone 2 and set up for parallel work

| Claude | Antigravity |
|---|---|
| **C** Create `docs/agents/log-*.md`; set up the worktree | **T2.15a** Cross-dataset model comparison (12 §6) on demo-ops + Pagila, `--repeat 3`; add **Phi-4-mini** (MIT, fits 6 GB) as an extra non-Chinese candidate (REUSABLE-SOURCES §7) |
| GitHub Actions CI: build, typecheck, lint, test (Testcontainers runs on GitHub's Ubuntu runners) | **T2.15b** ADR-117, 119, 120, 121, 122, 123, 124 (retrieval, compare, drafting, sensitive-by-default, cost guard, confidential sources, few-shots: the parts Antigravity built) |
| **T2.15b** ADR-114, 115, 116, 118 (layer v2, tenancy, dialect, calendar: the parts Claude built) | **T2.15c** `docs/guides/onboard-a-database.md`, verified by reproducing the Pagila lint and scripted eval |
| **C** Contract doc: chat runtime API v1 (conversation list/rename/delete/search, messages SSE, cancel, feedback, starter questions) with TypeBox schemas | **T2.14** PDRL dump trial: only after the human answers the 12 §4.3 questions (STOP C) |

Gate: Milestone 2 Definition of Done (10 §6) except T2.14 if still blocked; CI green on GitHub; STOP D report for the human.

### Wave 1 — chat assistant product (Phase 3)

| Claude | Antigravity |
|---|---|
| **C** T3.06/T3.07/T3.08 server side: conversation API, cancel within 2 s, feedback API | T3.06–T3.08 chat app (`apps/web`) on **assistant-ui** with our SSE runtime, against the contract mock first |
| T3.04 production identity and sessions; T3.05 policy engine | T3.03 visualize UI: table, KPI with delta, map block (MapLibre) |
| T3.01 executor; T3.02 calc pack; chart export | T3.12 widget (web component + iframe) and `init` |
| T3.09 assistant mode; T3.10 tool selector with local embeddings (multilingual-e5-small via Transformers.js) | T3.13 admin console UI (packs, layer review, review queue, traces, evals, health) |
| T3.11 plan cache, review queue, cache suites | Five-user usability test plan and playground → chat-app migration of the demo |

Gate G3 (Part B §B5).

### Wave 2 — tools and connectors (Phase 4)

| Claude | Antigravity |
|---|---|
| **C** Connection-service contract (start/callback/list/disconnect, token access for packs through the broker-like handle) and confirmation-card block | T4.05 Microsoft 365 pack (Outlook mail, calendar, Teams chats and meetings) against the contract |
| T4.01 multi-step loop; T4.02 confirmations + taint | T4.06 Google pack (Gmail, Calendar, Meet) |
| T4.03 token vault (envelope encryption); T4.04 OAuth + PKCE service, egress allowlist | Connections page and confirmation cards in the chat app |
| T4.08 connector security suites (promptfoo red-team runs against the local API) | T4.07 60-task tool-use evaluation and model runs |

Human first: a Microsoft 365 developer tenant with an Entra ID app registration, and a Google Cloud project in testing mode.

Gate G4.

### Wave 3 — computer use (Phase 5)

| Claude | Antigravity |
|---|---|
| **C** Action schema and device-channel protocol (typed actions, tiers, confirmations) | T5.01 spikes: **RobotJS** vs **Terminator** for input and accessibility on Windows; **Qwen3-VL** (2B/4B/8B) vs **Phi-4 multimodal**, with and without **OmniParser**, on 30 screen tasks |
| T5.02 pairing and authenticated channel | T5.03 desktop agent app (Electron or Tauri per spike) with indicator, stop hotkey and take-over |
| T5.04 planner loop; T5.05 tiers, risky-action confirmations, hand-back, audit, screenshot locality | T5.06 40-task suite on the Windows VM; on-screen injection tests with Claude |

Human first: a disposable Windows VM.

Gate G5.

### Wave 4 — Release 1 hardening (Phase 6)

| Claude | Antigravity |
|---|---|
| T6.02 doctor, backup, upgrade, audit export; T6.03 images, cosign, SBOM, Trivy; T6.04 offline bundle and sovereign build; T6.05 licensing | T6.01 `wingman setup`, packs add/remove, `agent install`; T6.06 geospatial bundle (maps, domain layer as data) |
| T6.08 security gates and pen-test fixes (backend) | T6.07 observability and k6 load; install matrix; accessibility audit; T6.09 documentation and release notes |

Human first: signing keys and the licence-signing key policy.

Gate G6: Release 1.

### Wave 5 — Platform v2 (Phase 7, optional)

Claude: T7.02 third-party pack sandbox (gVisor or OpenSandbox), T7.05 assisted SQL, MySQL, Helm, SSO, plus the MCP server/client parts of T7.01. Antigravity: T7.03 Docs Assistant (Xberg parsing, local embeddings, citations, uploads), T7.04 App Copilot packs, Hindi/Marathi eval sets.

---

## 5. What the human needs to do, in order

1. Sign off STOP B (Pagila) and answer the 12 §4.3 questions for the PDRL dumps (which dump, tenant column and tenants, sensitive columns, timestamp meaning, aggregate-query permission, staff `questions.csv`). This unblocks T2.14.
2. Review the Milestone 1 golden items (`docs/review/m1-golden-review.md`).
3. Optional but useful: run `gh auth login` in a terminal so the agents can open pull requests; without it they merge by fast-forward push as in §3.
4. Before Wave 2: Microsoft 365 developer tenant + Entra ID app registration; Google Cloud project with an OAuth client in testing mode.
5. Before Wave 3: a disposable Windows VM.
6. Before Wave 4: decide who holds the signing keys and the licence-signing key.

---

## 6. Starting prompts

**Antigravity** (in `D:\PDRL\ai agent`):

> You are one of two agents building Wingman in parallel; the other is Claude, working in the worktree `D:\PDRL\wingman-claude`. Read `CLAUDE.md`, `docs/agents/PARALLEL-PLAN.md`, `docs/agents/BOARD.md` and `docs/agents/REUSABLE-SOURCES.md`, then `docs/build/HANDOFF-M2-CONTINUE.md`. Work only on the rows assigned to Antigravity in BOARD, one branch per task (`ag/<task-id>-<slug>`), and follow the coordination protocol in PARALLEL-PLAN §3 exactly: never edit files Claude owns, ask in BOARD instead; run the full gate before every merge; fast-forward `main` only. Log progress in `docs/agents/log-antigravity.md`. You alone use the GPU, the shared dev database and the trial database. Stop at STOP C and at every human gate.

**Claude** (new Claude Code session opened in `D:\PDRL\wingman-claude`):

> You are one of two agents building Wingman in parallel; the other is Antigravity, working in `D:\PDRL\ai agent`. Read `CLAUDE.md`, `docs/agents/PARALLEL-PLAN.md`, `docs/agents/BOARD.md` and `docs/agents/REUSABLE-SOURCES.md`. Work only on Claude's rows in BOARD, contract tasks (C) first, one branch per task (`claude/<task-id>-<slug>`), following PARALLEL-PLAN §3. Use Testcontainers only: no reseeding the shared dev database, no GPU runs. Log progress in `docs/agents/log-claude.md` and fold both logs into PROGRESS at the end of each wave.
