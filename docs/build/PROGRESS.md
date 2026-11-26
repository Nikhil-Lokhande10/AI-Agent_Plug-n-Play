# PROGRESS — Milestone 1 (walking skeleton)

## Step 0 — orientation (2026-11-26)

- **No Blueprint v2.1 code exists.** The folder held only the three build briefs and the SDLC plan (`.docx`); it was not a git repository. Started a fresh monorepo: `git init`, branch `wingman/m1-walking-skeleton`. No keep/kill table was needed.
- Briefs copied into `docs/build/` (the originals at the repo root were left in place, untouched).
- **Toolchain** (exact):
  - Node.js v22.14.0 (installed). Note: Node 24 is the *Active* LTS line in Nov 2026; 22 is Maintenance LTS. `.nvmrc` = 22 and `engines.node >=22.14.0` match what is installed. **Open question:** move to Node 24 before Milestone 2.
  - pnpm 10.21.0, npm 10.9.2, git 2.50.1, Docker Compose v5.3.1, Docker Desktop (daemon was stopped; started during the session).
  - Ollama reachable at `http://localhost:11434` (Windows host). Models present: `qwen2.5-coder:7b` (Q4_K_M), `llama3.2:3b` (Q4_K_M).
  - GPU: NVIDIA GeForce RTX 4050 Laptop, 6 GB.
- **Dependency versions** checked with `npm view` on 2026-11-26 and pinned exactly:

| Package | Version | Licence | Why |
|---|---|---|---|
| typescript | 7.0.2 | Apache-2.0 | language (7.x is the native compiler; strict flags unchanged) |
| turbo | 2.11.13 | MIT | monorepo tasks |
| @biomejs/biome | 2.6.9 | MIT | lint/format (no existing linter) |
| vitest, @vitest/coverage-v8 | 5.1.2 | MIT | tests and coverage |
| tsx | 4.23.15 | MIT | dev runner (`--conditions=source`) |
| typebox | 1.4.7 | MIT | schemas. This is the successor package name of `@sinclair/typebox` (0.34.x is the legacy line) |
| ajv | 8.20.0 / ajv-formats 3.0.1 | MIT | JSON Schema 2020-12 validation |
| pino | 10.4.0 | MIT | logging (major 10 ≥ the expected 9+) |
| uuidv7 | 1.2.1 | Apache-2.0 | IDs |
| @js-temporal/polyfill | 0.5.1 | ISC | Temporal; Node 22 does not ship Temporal unflagged |

## Decisions

- **Workspace resolution:** every package `exports` a `source` condition (→ `src/index.ts`) plus `types`/`default` (→ `dist`). Type-checking, tests (Vitest `resolve.conditions`) and dev runs (`tsx --conditions=source`) use sources, so no build is needed to iterate; `pnpm -w build` emits `dist/` in dependency order through Turborepo.
- **Package scope:** internal packages are `@wingman/*` (private). The public `@pdrl/wingman` name belongs to the Milestone 3 installer.
- `pnpm -w test` runs packages one at a time (`--concurrency=1`) because several packages start Testcontainers PostgreSQL.

## Disagreements between the briefs

(none yet)

## Ideas for later

(none yet)
