# 00 — START HERE: Milestone 1 build brief for Claude Code

> **How a human uses this file.** Copy the three files `00-START-HERE.md`, `01-ARCHITECTURE-AND-CONTRACTS.md` and `02-DEMO-DATA-AND-EVALS.md` into the repository under `docs/build/`. Open Claude Code at the repository root and say:
>
> *"Read docs/build/00-START-HERE.md, then 01 and 02 in full, and carry out Milestone 1 exactly as written. Stop at every STOP point."*

You are Claude Code, working as a senior TypeScript engineer on PDRL's plug-and-play AI agent platform (codename **Wingman**; the name is a placeholder). Read all three files completely before you write any code:

- **This file:** what to build now, in what order, and the rules.
- **`01-ARCHITECTURE-AND-CONTRACTS.md`:** every interface, schema and algorithm.
- **`02-DEMO-DATA-AND-EVALS.md`:** the demo database, the semantic layer, the golden questions, grading and the test plan.

When the three files disagree, **01 and 02 win on technical details and this file wins on scope and order.** Record every disagreement you find in `docs/build/PROGRESS.md`.

---

## 1. The product in 12 lines

1. Customers install an AI assistant on their own servers and embed it in their own software.
2. End users ask questions in plain language about operational data: flights, spraying, maintenance, incidents.
3. They get a correct number, a table, a chart, and the exact SQL behind it.
4. The **core** is fixed and the same for every customer.
5. Capabilities are **packs**, plug-ins each with one manifest. The customer turns on only the packs it needs.
6. The **LLM writes specifications, never executable code or SQL.** For data questions it writes a *metric request* (JSON). A deterministic compiler turns that into parameterised SQL using an admin-approved **semantic layer**.
7. The database enforces isolation: a read-only role, row-level security (RLS) and a tenant set per transaction.
8. Similarity may pick *what to do*. It never decides *what the answer is*. There are no cached answers in Milestone 1.
9. Every turn is written to a hash-chained, tamper-evident audit log.
10. Customer data never goes to the LLM. In Milestone 1 the LLM sees only three things: the catalog (metric and dimension names, descriptions, and the allowed values of non-sensitive dimensions such as district or crop, never person names), the question, and the previous request.
11. The first buyers are PDRL's own: AeroGCS Enterprise customers and the IDMS programme. The first pack set is the **Data Assistant** (sql, calc, charts, visualize) plus a **Drone Ops** domain pack.
12. Install must eventually be paste-and-use (`npm i -g @pdrl/wingman && wingman setup`). That is **not** part of Milestone 1.

## 2. Why this is the first thing we build

**Milestone 1 is a walking skeleton.** A question goes in and a correct, auditable answer with a chart comes out. It runs through the real pack contract, against a realistic multi-tenant demo database, and an evaluation harness measures accuracy, coverage and latency.

It comes first because:

- **Answer correctness is the product and the biggest risk.** The installer, widget, caches and plug-in marketplace are worthless if answers are wrong. We must measure accuracy with real local models now.
- **It forces the contracts to exist.** Everything later plugs into them: the pack manifest, metric request, semantic layer, result blocks, audit entry and LLM gateway.
- **The commercial gate depends on it.** At week 18 we need a signed purchase order from an AeroGCS Enterprise customer, and that sale depends on demoing correct answers on their data. Milestone 2 swaps the demo database for the real schema, so Milestone 1 must make that swap a configuration change, not a rewrite.

## 3. Milestone 1 scope

### 3.1 Build now

| # | Deliverable | Spec |
|---|---|---|
| D1 | Monorepo skeleton (pnpm workspaces + Turborepo, TypeScript strict, ESM), CI scripts, `CLAUDE.md` | 01 §1–2, this file §7 |
| D2 | `packages/shared`: result blocks, errors (RFC 9457), IDs (UUIDv7), injectable clock, logger with redaction | 01 §3, §16, §20 |
| D3 | `packages/pack-kit`: manifest TypeScript types, JSON Schema, validator, CLI `wingman pack validate`, conformance test harness | 01 §4–5 |
| D4 | Dev infrastructure: Docker Compose with PostgreSQL. Two databases: `wingman_core` and `demo_ops` | 01 §21, 02 §1 |
| D5 | Demo operations database: DDL, roles, RLS, deterministic seed generator, seed fingerprint | 02 §1–2 |
| D6 | `packages/semantic`: semantic-layer loader and validator (checked against the live catalog), metric-request schema, date resolver, SQL compiler | 01 §6–9, 02 §3 |
| D7 | `packages/broker`: safe read-only query runner, reader-role check, per-tenant allowed-value cache | 01 §10 |
| D8 | `packages/llm`: gateway interface, providers `ollama`, `openai_compat`, `anthropic` (optional), `scripted` (tests) | 01 §11 |
| D9 | `packs/sql`: tools `query_metric`, `list_metrics`; manifest; planner prompt; self-test | 01 §12–13 |
| D10 | `packs/charts`: tool `recommend_chart` (pure, rule-based) producing a Vega-Lite spec bound to a dataset handle | 01 §15 |
| D11 | `apps/core`: Fastify server, agent loop, conversation context (follow-ups), SSE result blocks, dev identity, dev playground page | 01 §13–14, §16–18 |
| D12 | `packages/audit`: hash-chained audit log, `wingman audit verify` | 01 §19 |
| D13 | `apps/cli`: `wingman eval`, `wingman db check-role`, `wingman pack validate`, `wingman audit verify`, `wingman demo seed` | 01 §22, 02 §5–6 |
| D14 | Golden sets: `evals/demo-ops.yaml` (≥ 60 in-scope), `evals/refuse.yaml` (≥ 12), `evals/followups.yaml` (≥ 10 pairs), plus a separate `evals/fewshot.yaml` used by the planner | 02 §4–5 |
| D15 | Tests: unit, integration (Testcontainers PostgreSQL), tenant-isolation suite, SQL-safety suite, API end-to-end with the scripted LLM | 02 §7 |
| D16 | Docs: ADR files 101–113 (short), `docs/build/PROGRESS.md`, `docs/evals/models.md` (results per local model), README quick start | §6 below |

### 3.2 Do **not** build in Milestone 1

Do not write any of these, even as stubs, unless a later step here tells you to.

- The installer, `wingman setup`, `init`, `doctor`, `bundle`, offline bundle, signing.
- The executor process, DuckDB, the calc pack, math.js, maps, PNG/SVG export. *(Milestone 2.)*
- Caches: no plan cache, no result cache, no semantic similarity search. *(Milestone 2.)* The only cache allowed is the per-tenant allowed-values cache in D7.
- The production identity assertion (JWT verification), the console UI, SSO, licensing.
- Assisted (free-form) SQL, libpg_query, MCP servers or clients, connectors, third-party packs, a registry, sandboxing.
- LLM-written summaries of results. Answers use deterministic templates only.
- A React widget. The dev playground is a single static HTML page.
- Kubernetes, Helm, high availability.
- MySQL support. The PostgreSQL design must not block it, but do not implement it.
- Any feature not listed in §3.1.

When you feel the urge to add something, write it under "Ideas for later" in `PROGRESS.md` instead.

## 4. Step 0 — orient before you build (no code changes yet)

1. **Look for the v2.1 code.** Run `git status` and `git log --oneline -20`, then list the repository top two levels. Look for an existing Blueprint v2.1 implementation: folders such as `packages/llm-gateway`, `packages/llm-adapters`, `packages/identity`, `packages/policy`, `packages/secrets`, `packages/license`, `packages/nlu`, `packages/router`, `packages/database`, `apps/customer-runtime`, or a `docs/DECISIONS.md`.
2. **If v2.1 code exists:**
   - Create `docs/audit/keep-kill.md` with one row per package: name, purpose (one line), test status (run its tests), size (lines of code), recommendation (**keep as is / adapt / leave untouched and unused**) and reason.
   - Use 01 §23 for the expected outcome. In short:
     - **Keep:** llm adapters and gateway, secrets, license, identity (later), router (later).
     - **Unused for now:** discovery, app map, ledger, payments, vendor portal.
   - **STOP.** Print the table and ask the human to approve it. Do not modify, move or delete any existing v2.1 file before approval.
   - After approval: if an existing LLM gateway passes its own tests, implement D8 as a thin wrapper over it instead of writing new providers. Keep the `ChatModel` interface from 01 §11 either way.
3. **If no v2.1 code exists:** say so in `PROGRESS.md` and continue with a fresh monorepo.
4. **Create a branch:** `git switch -c wingman/m1-walking-skeleton`.
5. **Check the toolchain** and record exact versions in `PROGRESS.md`:
   - `node -v` must be the current Node.js LTS line. Pin it with `.nvmrc` and `engines`.
   - `pnpm -v`, `docker version`, `docker compose version`.
   - Whether Ollama is reachable: `curl -s $WINGMAN_LLM_BASE_URL/api/tags`.
6. **Look up current stable versions** with `npm view <pkg> version` for every dependency in 01 §2, and pin exact versions in `package.json`. Do not trust version numbers from memory; these files list expected majors only.
7. **Developer machine note.** The team develops on Windows with WSL2 (Ubuntu), Docker Desktop, and Ollama often running on the Windows host.
   - From WSL2, the Windows host is reachable at the gateway IP in `ip route show default | awk '{print $3}'`, or at `localhost` when WSL mirrored networking is on.
   - From containers, it is `host.docker.internal`.
   - Make `WINGMAN_LLM_BASE_URL` configurable and document both cases in the README.
   - The dev laptop GPU has 6 GB VRAM, so the default local models must be small (about 7–8B parameters, quantised).

## 5. Work order, checkpoints and exit checks

Work in this order. After **each** step:

- run `pnpm -w typecheck && pnpm -w lint && pnpm -w test`;
- fix any failures;
- commit with a conventional message (`feat(semantic): …`);
- append a dated entry to `PROGRESS.md`: what was done, the decisions you made, and open questions.

| Step | Build | Done when |
|---|---|---|
| 1 | D1 + D2 + `CLAUDE.md` (copy §7 below verbatim) | Empty packages build; `pnpm -w test` runs; lint and format configured |
| 2 | D4 + D5: Compose, DDL, roles, RLS, seed generator, `wingman demo seed`, seed fingerprint | `docker compose up -d` then `pnpm demo:seed` produces the fingerprint in 02 §2.6; RLS integration tests pass (02 §7.3) |
| 3 | D3 pack-kit + manifest JSON Schema + validator + conformance harness | Both example manifests in 01 §4.4 validate; the 13 invalid fixtures in 01 §4.5 each fail with exactly their own error code |
| 4 | D6 semantic: loader, validator, metric-request schema, date resolver, compiler | Compiler snapshot tests (01 §9.8) and date-resolver table tests (01 §8.3) pass; loading the demo semantic layer against the live catalog succeeds |
| 5 | D7 broker | Role-check tests and SQL-safety suite pass (02 §7.4) |
| 6 | D12 audit | Hash-chain tests pass, including tamper detection |
| 7 | D8 LLM gateway + D9 sql pack + D10 charts pack | `scripted` provider end-to-end: a fixed metric request becomes rows plus a chart spec; pack conformance passes for both packs |
| 8 | D11 core: agent loop, context, SSE, dev identity, playground | `curl` streaming the request in 01 §16.3 yields the events shown; the playground renders q001 with a number, table, chart and SQL |
| **STOP** | **Show the human:** run the playground on q001, q007 and a follow-up. Paste the SSE transcript. Ask for approval of the answer formats before building the eval harness | |
| 9 | D13 CLI + D14 golden sets | Golden SQL written by hand, **not** by the compiler, and marked `reviewed: false`. `wingman eval --provider scripted` scores **100% accuracy and 100% coverage**; any miss is a compiler or broker bug, fix it |
| **STOP** | **Ask the human to review the golden SQL** (sample at least 20 questions) and flip `reviewed: true`. Ask which local models to compare (suggest at least two, one of non-Chinese origin) | |
| 10 | Real-model evaluation | `wingman eval --provider ollama --model <m>` for each chosen model; results in `docs/evals/models.md` (accuracy, coverage, refusal precision, p50/p95 latency, notes on failure patterns). **No target to pass yet: this calibrates the Stage 1 gate** |
| 11 | D15 completion + D16 docs + coverage | Every item in §6 checked |

**Scripted vs real evaluation.** The scripted provider returns the stored correct metric request for each question (`expected.request` in the golden set). It tests everything except the model. Real-model runs test the planner prompt and the model. Keep both reports.

## 6. Milestone 1 definition of done (exit checklist)

- [ ] **Clean start:**
  - Fresh clone, then `pnpm i`, `docker compose -f infrastructure/dev/compose.yml up -d`, `pnpm demo:seed`, `pnpm dev`.
  - The playground at `http://127.0.0.1:8443/dev/playground` answers *"How many flights did we complete last month?"* for tenant `krishi`.
  - The answer shows a sentence, a table, the SQL with its parameters, an "as of" time, and no chart (a single value gets a KPI block).
- [ ] *"Flight hours by district last month"* renders a sorted bar chart. The follow-up *"only Nashik and Jalgaon"* returns a correctly filtered answer. Pune is not a krishi district; asking for it must produce a clarification listing only krishi's districts.
- [ ] **Scripted eval** (`wingman eval --provider scripted`): 100% accuracy, 100% coverage, 100% correct refusals on `refuse.yaml`.
- [ ] **Real-model eval** run for at least 2 local models, results committed in `docs/evals/models.md`.
- [ ] **Tenant-isolation suite** (02 §7.3) passes 100%. The SQL-safety suite (02 §7.4) passes.
- [ ] **Reader-role check:** the service refuses to start when the reader role:
  - is a superuser;
  - has BYPASSRLS;
  - owns a queried table without FORCE ROW LEVEL SECURITY;
  - has any write grant or CREATE;
  - is a member of `pg_read_server_files`, `pg_write_server_files` or `pg_execute_server_program`.
- [ ] `wingman audit verify` passes on a real run and fails after one audit row is edited by hand.
- [ ] `wingman pack validate packs/sql` and `packs/charts` pass, and the conformance harness passes for both.
- [ ] Leak tests pass, using the sentinels seeded in 02 §2.5:
  - No customer row value appears in logs.
  - No fact-row value and no value of a sensitive dimension (pilot names) is ever sent to the LLM. Test this with the scripted provider recording its inputs.
- [ ] `pnpm -w typecheck && pnpm -w lint && pnpm -w test` are green. Line coverage is ≥ 80% in `packages/semantic`, `packages/broker`, `packages/pack-kit` and `packages/audit`.
- [ ] `docs/adr/ADR-101…113.md` exist (one paragraph each, using the titles in 01 §24).
- [ ] The README quick start works as written. `PROGRESS.md` has a final report: what was built, deviations from these files and why, known gaps, and a proposed Milestone 2 task list.

## 7. `CLAUDE.md` for the repository (create it verbatim in step 1)

```markdown
# CLAUDE.md — Wingman (PDRL agent platform)

## What this repo is
A self-hosted AI assistant: a fixed core plus plug-in packs. The LLM writes specifications (metric requests, chart choices); deterministic code validates and executes them. Specs live in docs/build/01-ARCHITECTURE-AND-CONTRACTS.md and docs/build/02-DEMO-DATA-AND-EVALS.md.

## Non-negotiable rules
1. Never let model output become SQL text, identifiers, file paths, URLs or code. Identifiers come only from the approved semantic layer; values are always bind parameters.
2. Every customer-data query runs through packages/broker: read-only transaction, statement_timeout, row cap, tenant set with set_config('app.tenant', $1, true).
3. Never log or send to an LLM any row value from a customer database. Logs carry IDs, counts, digests and timings only.
4. Default deny: unknown tenant, unknown metric, unknown dimension value → refuse or ask, never guess.
5. No new runtime dependency without a line in docs/build/PROGRESS.md (name, version, why, licence).
6. Keep code minimal. No speculative abstractions, no unused options, no "for later" code paths. Three similar lines beat a premature helper.
7. Every package exports a small typed API from src/index.ts; no deep imports across packages.
8. Tests come with the change. Bugs get a failing test first.
9. Errors are RFC 9457 problem objects with stable `code` strings (see packages/shared/src/errors.ts).
10. Time is injected (Clock); never call Date.now() or new Date() outside packages/shared/src/clock.ts.

## Commands
- pnpm i · pnpm -w build · pnpm -w typecheck · pnpm -w lint · pnpm -w test
- docker compose -f infrastructure/dev/compose.yml up -d
- pnpm demo:seed · pnpm dev · pnpm wingman eval --provider scripted

## Conventions
TypeScript strict + noUncheckedIndexedAccess; ESM; named exports; zod is NOT used (TypeBox + Ajv only); UUIDv7 IDs; snake_case in SQL, camelCase in TS; conventional commits.
```

## 8. How to behave while working

- **Ask the human** (and wait) only:
  - at the STOP points;
  - when a spec here is self-contradictory in a way you cannot resolve safely;
  - before deleting or moving any pre-existing file;
  - before adding a dependency not listed in 01 §2.
- **For everything else,** choose the simplest option consistent with these files and log the choice in `PROGRESS.md`.
- **No network in tests.** Use Testcontainers for PostgreSQL and the `scripted` LLM provider. Real-model runs happen only through `wingman eval`, never in `pnpm test`.
- **Read errors fully, fix root causes, never weaken a test to make it pass.** If a test in these files is wrong, say why in `PROGRESS.md` and fix the test, citing the reason.
- **Keep files small:** under about 300 lines per source file; split by responsibility.
- **Final message of the session:** the exit checklist (§6) with each box ticked or explained, the eval numbers, and the top 5 risks you see for Milestone 2.

## 9. Milestone 2 preview (for orientation only — do not build)

- **Real schemas:** connect the AeroGCS Enterprise and IDMS schemas (read replica), draft their semantic layers, collect 100–200 real questions per customer, run evals.
- **Executor process:** a separate container with no network and no secrets, reached over a Unix socket. It holds DuckDB (one in-memory instance per request) and maths.
- **New packs:** the `calc` pack; Vega SVG/PNG export.
- **Drone Ops pack:** spray coverage maths, maps (MapLibre, GeoJSON, client-side).
- **Plan cache:** the v2.1 router tiers T0–T3, per tenant. For SQL, the canonical intent must match exactly. Learned plans go to an admin review queue.
- **Production identity and CLI:**
  - production identity assertion (JWT, ≤ 300 s, single-use);
  - CLI `setup` and `doctor`;
  - embeddable widget (iframe from the core origin).
- **Comparisons and other languages:** period-over-period comparisons (`compareTo`) and Hindi/Marathi evaluation sets.
