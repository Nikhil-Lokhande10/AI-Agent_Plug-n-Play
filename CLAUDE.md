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
11. No domain vocabulary in apps/, packages/ (except packages/demo) or packs/. Domain knowledge lives only in semantic layers, few-shot files, eval sets and demo data. `pnpm test` runs the vocabulary check (docs/build/11 §9).
12. Real customer data is confidential. Never commit it, a dump, a profile, a confidential layer, a confidential eval set or a confidential report. Never print or log row values from a confidential source except aggregates (counts, sums, min/max of non-sensitive numeric columns). Never SELECT raw values of a column marked sensitive or matching a personal-data pattern. Inspect real data with aggregate queries only; to see distinct values of a non-sensitive, low-cardinality column, use `SELECT col, count(*) ... GROUP BY col LIMIT 50`.
13. Never run DDL or DML on a customer data source. Generate scripts (`wingman source rls-script`) for the customer's DBA. The only exception is a source with `trial: true` in its config, after the human approved it at a STOP point (record the approval in PROGRESS.md).
14. Never send customer data to a model that runs outside the machine (`allowRemoteModels: false`, the default). Layer drafting sends metadata only (identifiers, types, comments, foreign keys), never values or profile statistics, to any model.
15. Every semantic-layer change goes through `wingman layer lint` and `wingman layer diff`. Eval sets pin the layer version; a version change needs a re-run and a PROGRESS note.
16. A wrong answer is worse than a clarification or a refusal. When a change trades coverage for accuracy, prefer accuracy, and report both.

## Commands
- pnpm i · pnpm -w build · pnpm -w typecheck · pnpm -w lint · pnpm -w test
- docker compose -f infrastructure/dev/compose.yml up -d
- pnpm demo:seed · pnpm dev · pnpm wingman eval --provider scripted

## Conventions
TypeScript strict + noUncheckedIndexedAccess; ESM; named exports; zod is NOT used (TypeBox + Ajv only); UUIDv7 IDs; snake_case in SQL, camelCase in TS; conventional commits.
