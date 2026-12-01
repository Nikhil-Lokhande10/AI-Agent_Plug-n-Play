# 10 — Milestone 2: start here

**Milestone 2 = "Any database, real data".** The agent must work for any company's relational database, not only PDRL's drone data. Prove it on two databases that have nothing in common with the Milestone 1 demo:

- **Pagila**, a public DVD-rental database (US time zone, Sunday weeks, July–June fiscal year, US dollars, a single-company database);
- **a real PDRL dump** (IDMS or AeroGCS Enterprise).

Read this file, then `11-M2-CONTRACTS-V2.md` and `12-M2-ONBOARDING-AND-TRIALS.md` in full, then `PROGRESS.md` (the Milestone 1 record). The Milestone 1 briefs `00`–`02` still apply wherever these three files don't change them. **Where they conflict, 10–12 win.** The deviations listed in the Milestone 1 final report of `PROGRESS.md` are accepted; don't revert them.

---

## 1. Why this milestone, and what "dynamic" means here

Milestone 1 proved the pipeline (question → planner spec → validated request → compiled SQL → read-only, row-level-security-scoped query → answer, table, chart and audit) on a database we designed ourselves, with a semantic layer written alongside its questions. That is the easiest possible case. Three things stand between it and "any company can use this":

1. **Hidden assumptions.** The code, prompts, date rules and number formatting may still assume one company: IST, Monday weeks, calendar years, a UUID tenant column on every table, ₹, en-IN, `timestamptz` columns, single-column keys, no soft deletes, no role-playing joins. Each one breaks on a real schema.
2. **Onboarding cost.** Every new company needs a semantic layer. If writing one takes an engineer two weeks, the product doesn't scale beyond a handful of customers. Milestone 2 builds tooling that drafts a layer from the database's own metadata, and a review flow that a human finishes in hours, not weeks. **Measure this effort; it is the business number.**
3. **Real data is messy.** Nulls, codes instead of words, naive timestamps, very large tables, personal data, odd names. Only a real dump shows how accuracy holds up.

**What "dynamic" does not mean.** It does not mean "connect any database and it just works with no human". A wrong number delivered confidently is worse than no answer. Every layer is drafted by the tool, approved by a human, and evaluated against questions with known answers before a company's users see it. This is the honest promise to sell: **"connect your database, review a generated draft for a day, then your team asks questions in plain language and gets correct, auditable answers"**.

Generality lives in data, not code:
- the **semantic layer** (per database);
- **few-shot examples** (synthesized per layer and tenant);
- **eval sets** (per database);
- **packs** (per capability).

The core and the packs must contain **no domain vocabulary**. A test enforces this (11 §9).

## 2. Inputs you will get

| Input | Where | Notes |
|---|---|---|
| The Milestone 1 repo | this repo, branch `wingman/m1-walking-skeleton` (merged or not) | Start Milestone 2 on branch `wingman/m2-any-database` from its tip |
| A PDRL dump (IDMS or Enterprise) | path given in env `WINGMAN_TRIAL_DUMP`, **outside the repo** | May be missing at the start; the trial step waits for it. It may be `pg_dump` custom, directory or plain format, gzipped, or a MySQL dump. Handle all of them per 12 §4 |
| Pagila | download at Step 5 from `https://github.com/xzilla/pagila` at a pinned commit | PostgreSQL License; record the commit hash and licence in `docs/third-party.md` |
| Real questions from PDRL staff | filled-in `questions.csv` (12 §2.11), at STOP C | If the human can't supply them, continue with drafted questions and say so in every report |

## 3. Deliverables (E1–E14)

| # | Deliverable | Spec |
|---|---|---|
| E1 | Toolchain on Node 24 LTS and Testcontainers 12; all Milestone 1 tests green | §5 Step 0 |
| E2 | Semantic layer schema v2: loader, `layer migrate` (v1 → v2), the demo layer migrated | 11 §2 |
| E3 | Calendar and locale: any IANA time zone (including DST), week start, fiscal year, fiscal labels, locale number formatting | 11 §3 |
| E4 | Tenancy modes (`single`, `shared_rls`), a data-source registry, tenant bindings, reader-role check v2 (views, materialized views, global tables) | 11 §4 |
| E5 | `Dialect` interface with the PostgreSQL implementation, including the `aggregateFilter: false` (CASE) path | 11 §5 |
| E6 | Compiler v2: time-column types, role entities, composite keys, base filters, uniqueness-verified joins, `is_null`/`is_not_null`, compare-to, fiscal and week-start grains, value labels | 11 §6 |
| E7 | Planner v2: schema, a layer-only prompt, catalog retrieval, per-tenant synthesized few-shots, one full-catalog retry | 11 §7–8 |
| E8 | Domain-free core: a vocabulary test, and layer-driven examples and help | 11 §9 |
| E9 | Onboarding CLI: `source add/introspect/profile/check/rls-script`, `layer draft/lint/diff/approve/migrate`, `fewshot synth`, `eval template/import` | 12 §2 |
| E10 | Real-data safety: confidential sources, a remote-model guard, a cost guard, report redaction, dump hygiene | 11 §10, 12 §4 |
| E11 | Trial 1, Pagila: source, approved layer, golden/refuse/follow-up sets, evals, an onboarding-effort report | 12 §3 |
| E12 | Trial 2, the PDRL dump: intake report, restore scripts, approved layer, question sets (with real questions), evals, data-quality notes | 12 §4 |
| E13 | Model comparison on all three datasets: ≥ 3 local models including ≥ 2 not of Chinese origin, with licence notes | 12 §6 |
| E14 | ADR-114…124, `docs/guides/onboard-a-database.md` (the guide a PDRL engineer follows for a new customer), PROGRESS entries, final report | §8 |

### Do NOT build in Milestone 2

- Installer, `wingman setup`, `wingman doctor`, signed images.
- Production identity (JWT), core-database RLS, multi-instance state (run lock and dataset cache stay in memory).
- An embeddable widget, or UI beyond the dev playground.
- The executor process, DuckDB, the calc pack, chart image export.
- The plan cache.
- An admin UI for layers (YAML + CLI is the review flow).
- A MySQL or SQL Server dialect implementation, unless STOP A decides otherwise (12 §4.2).
- More than one data source per tenant (designed in ADR-115, not built).
- Write actions of any kind, document/RAG packs, non-English question sets, a cloud model provider for confidential sources.

## 4. Additions to CLAUDE.md (append verbatim as rules 11–16)

```markdown
11. No domain vocabulary in apps/, packages/ (except packages/demo) or packs/. Domain knowledge lives only in semantic layers, few-shot files, eval sets and demo data. `pnpm test` runs the vocabulary check (docs/build/11 §9).
12. Real customer data is confidential. Never commit it, a dump, a profile, a confidential layer, a confidential eval set or a confidential report. Never print or log row values from a confidential source except aggregates (counts, sums, min/max of non-sensitive numeric columns). Never SELECT raw values of a column marked sensitive or matching a personal-data pattern. Inspect real data with aggregate queries only; to see distinct values of a non-sensitive, low-cardinality column, use `SELECT col, count(*) ... GROUP BY col LIMIT 50`.
13. Never run DDL or DML on a customer data source. Generate scripts (`wingman source rls-script`) for the customer's DBA. The only exception is a source with `trial: true` in its config, after the human approved it at a STOP point (record the approval in PROGRESS.md).
14. Never send customer data to a model that runs outside the machine (`allowRemoteModels: false`, the default). Layer drafting sends metadata only (identifiers, types, comments, foreign keys), never values or profile statistics, to any model.
15. Every semantic-layer change goes through `wingman layer lint` and `wingman layer diff`. Eval sets pin the layer version; a version change needs a re-run and a PROGRESS note.
16. A wrong answer is worse than a clarification or a refusal. When a change trades coverage for accuracy, prefer accuracy, and report both.
```

## 5. Work order

Commit after every numbered sub-step that leaves the tree green. Use conventional commits (`feat(semantic): …`). Append to `PROGRESS.md` at the end of every step: what changed, decisions, deviations, open questions. Keep the Milestone 1 sections; add a `Milestone 2` heading.

| Step | What | Ends with |
|---|---|---|
| 0 | Orientation, toolchain upgrade, vocabulary baseline, dump intake (if present) | **STOP A** |
| 1 | Contracts v2: layer schema v2 + migrate, calendar/locale, tenancy + source registry, Dialect, role check v2, domain-free core | Demo scripted eval still 100% |
| 2 | Query capabilities v2: compiler v2, planner schema v2, catalog retrieval, synthesized few-shots, compare-to, fiscal tokens | Demo scripted eval 100%, plus new demo items |
| 3 | Onboarding toolkit (12 §2) | Toolkit tests green; `layer draft` on the demo database meets the draft-quality targets in 12 §2.9 |
| 4 | Real-data safety (11 §10, 12 §4.1) | Safety tests green |
| 5 | Trial 1, Pagila (12 §3) | **STOP B** |
| 6 | Trial 2, the PDRL dump (12 §4): restore, draft, **STOP C** (layer + questions), golden sets, evals | |
| 7 | Model comparison across the three datasets (12 §6), docs, ADRs, final report | **STOP D** |

### Step 0 in detail

1. Read 10, 11, 12, `PROGRESS.md`, `CLAUDE.md` and 00–02. Create branch `wingman/m2-any-database`.
2. **Milestone 1 open items.**
   - If any golden item in `evals/` still has `reviewed: false`, write `docs/review/m1-golden-review.md`: a checklist with each item's question, expected request and expected SQL, so the human can tick them off. Don't block on it, but no question set counts as frozen until it is reviewed.
   - Note in PROGRESS which Milestone 1 "known gaps" this milestone closes.
3. **Upgrade to Node 24 LTS.**
   - Check the current 24.x with `npm view node` or nodejs.org; don't assume a version.
   - Update `.nvmrc` and `engines`.
   - Upgrade `testcontainers` and `@testcontainers/postgresql` to the current 12.x.
   - Re-check every pinned dependency with `npm view`, and upgrade patch/minor versions only.
   - Run `pnpm i`, `build`, `typecheck`, `lint` and `test`.
   - Use one commit for the upgrade alone. If anything fails, fix it inside this commit or revert it and record why.
   - **If Node 24 isn't installed** on the machine, tell the human the install command and STOP for that only.
4. **Vocabulary baseline.**
   - Write `scripts/vocab-check.ts` per 11 §9 and run it in report mode.
   - Record the count of hits per file in PROGRESS. These are what Step 1 removes.
5. **Dump intake (only if `WINGMAN_TRIAL_DUMP` is set).** Run 12 §4.2 steps 1–4: detect the format, run a TOC-only inspection, and write `docs/trials/<trial-id>/intake.md`. Do not restore yet.
6. **STOP A.** Post a summary to the human:
   - the upgrade result;
   - the vocabulary baseline;
   - the golden-review checklist location;
   - if a dump exists, the intake report and the questions in 12 §4.3.

   Wait for answers. The human writes them in `docs/trials/<trial-id>/intake-answers.md` (git-ignored if they name customers; see 12 §4.1), or replies in chat and you record them.

**If no dump exists at STOP A:** continue through Steps 1–5. Step 6 begins when the dump arrives; run its intake then and stop for the answers.

### Steps 1–4

Follow 11 and 12 §2 in this order:

1. 11 §2 layer v2 + migrate;
2. 11 §3 calendar;
3. 11 §4 tenancy and sources;
4. 11 §5 Dialect;
5. 11 §6 compiler;
6. 11 §7–8 planner and retrieval;
7. 11 §9 domain-free;
8. 12 §2 toolkit;
9. 11 §10 safety.

After each of 11 §2, §4, §6 and §7, the **Milestone 1 scripted eval must still be 100%** with zero cross-tenant options, and every Milestone 1 test must stay green (update tests only where a contract change requires it, and list each such change in PROGRESS).

### Steps 5–7

Follow 12 §3, §4 and §6. Each trial gets `docs/trials/<id>/report.md` (format in 12 §5).

### Points where you must STOP and wait

| STOP | When | What you show | What you need back |
|---|---|---|---|
| A | End of Step 0 | Upgrade result, vocabulary baseline, golden-review checklist, dump intake report + questions | Answers to 12 §4.3, or "no dump yet, continue" |
| B | End of Step 5 | Pagila trial report: draft-vs-approved effort, scripted eval, real-model results, failure patterns | "Continue", or changes |
| C | Step 6, after `layer draft` and before any planner/LLM run on the dump | The draft layer for review (sensitive flags, metrics, joins, tenancy), the lint output, the `questions.csv` template | The approved layer edits and the filled `questions.csv` |
| D | End of Step 7 | Final report | Sign-off |

Also stop and ask, anywhere, when:
- a decision can't be undone;
- a contract in 11 is impossible as written;
- a dump contains a kind of data not covered in 12 §4;
- something would require breaking rules 11–16.

Use one short message with the options and your recommendation.

## 6. Definition of done (all must be true at STOP D)

- [ ] Node 24 LTS and Testcontainers 12; clean clone → `pnpm i --frozen-lockfile && pnpm -w build && pnpm -w typecheck && pnpm -w lint && pnpm -w test` green.
- [ ] The demo layer is on schema v2, and its scripted eval is 100% (accuracy, coverage, refusal precision, follow-ups; 0 cross-tenant options), including the new demo items from 12 §3.6.
- [ ] Pagila: approved v2 layer; ≥ 60 golden, ≥ 12 refuse, ≥ 8 follow-up items; scripted eval 100%; real-model results committed.
- [ ] PDRL trial (if a dump was provided): intake, restore, approved layer, ≥ 60 golden items (≥ 30 from real staff questions, if supplied), scripted eval 100%, real-model results, data-quality notes, all confidential files outside git.
- [ ] Vocabulary check passes with zero hits (allow-list only for packages/demo, evals, deploy, infrastructure, docs, fixtures).
- [ ] Catalog retrieval: recall@K ≥ 98% on every golden set (11 §8.4); prompt size per question reported.
- [ ] Every 11 §11 test list passes. Line coverage ≥ 85% for semantic, broker, pack-kit, audit and the new onboarding module.
- [ ] Tenant isolation, SQL safety and leak suites from Milestone 1 pass, plus their Milestone 2 extensions (11 §11.4–11.6).
- [ ] `docs/guides/onboard-a-database.md` exists. Following it from a clean machine on Pagila reproduces the approved layer's lint result and the scripted eval.
- [ ] ADR-114…124 exist (titles in 11 §12).
- [ ] The final report in PROGRESS.md uses the same structure as Milestone 1's, plus: onboarding effort per trial, wrong-answer rate per model and dataset, and a recommendation on which model to ship with and on what hardware.

## 7. How to behave

- **Same rules as Milestone 1** (00 §7): verify before claiming, small commits, tests first for bugs, no new dependency without `npm view` + licence + reason in PROGRESS, and no silent spec changes.
- **When the spec and the real data disagree,** the data wins for facts, the spec wins for safety. Record every such case.
- **Don't tune the prompt or the layer against holdout items.** Every prompt or layer change for quality goes in `docs/evals/models.md` with dev-split numbers before and after.
- **Report wrong-answer rate** (wrong ÷ in-scope) next to accuracy and coverage everywhere. It's the number customers care about.
- **Be honest about limits.** If Pagila shows a class of questions the design can't express (e.g. "top N per group", "share of total"), list it in the report with counts. Don't hack it in.

## 8. Milestone 3 preview (do not build)

- The installer: `npm i -g @pdrl/wingman` + `wingman setup` + `wingman doctor`, signed images, upgrade path.
- Production identity: short-lived JWT, per-user row rules from user attributes (`app.user_*` settings in the RLS policies).
- Core-database RLS; run lock and dataset cache in the core database.
- The embeddable widget; an admin UI for layer review and the question queue.
- The plan cache with a review queue.
- The executor + DuckDB + the calc pack.
- A second dialect, chosen at STOP A (MySQL most likely).
- Multi-source tenants.
- Hindi/Marathi evaluation sets.
