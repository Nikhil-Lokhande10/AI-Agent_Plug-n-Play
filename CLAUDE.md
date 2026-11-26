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
