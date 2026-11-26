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

1. **Date labels:** 01 §8.1 says to build labels with `Intl.DateTimeFormat('en-IN')`, but ICU's en-IN prints "Sept" and puts spaces around the range dash, while the §8.3 table expects "30 Sep" and "1 Oct–15 Nov". The table wins: labels use a fixed English month map.
2. **demo_owner login:** 01 §21 lists demo_owner as LOGIN; 02 §1.3 says NOLOGIN. Chose NOLOGIN (safer; seeding uses SET ROLE).
3. **Maintenance volume:** 02 §2.4 expects 800–1,100 maintenance events, but the §2.3 rules give about 430 (21 drones × 12 inspections + ~84 services + ~90 repairs). Followed the rules; actual counts: 6,453 flights, 3,683 spray jobs, 281 incidents, 426 maintenance events.
4. **Test seed scale:** 02 §7.2 says `--scale 0.1`, but the §2.3 rule `floor(count × scale)` gives vidarbha and sahyadri zero flights at 0.1. Integration tests use 0.2 (krishi 463, sahyadri 233, vidarbha 148 flights).

## Further decisions (2026-11-26)

- **Node 22.14 vs Testcontainers 12:** Testcontainers 12 needs undici 8, which needs Node ≥ 22.19. Pinned `testcontainers`/`@testcontainers/postgresql` 11.14.0 (undici 7). **Open:** upgrade Node to 24 LTS, then move to 12.x.
- **Port 5432 taken** by a native PostgreSQL service on this machine: Compose host port is `${WINGMAN_PG_PORT:-5432}`; this machine uses 55432 via `infrastructure/dev/.env` (git-ignored).
- **New dev-only package `@wingman/demo`** (`packages/demo`): seed generator, fingerprint, Testcontainers helper (`@wingman/demo/testing`). Not in the 01 §1 layout; it keeps seed code importable by the CLI and by every integration test.
- **Role init is a shell script** (`00-roles.sh`, not `.sql`) so passwords come from the environment.
- **sql pack config** gains `fewShotPath` (the manifest's configSchema is `additionalProperties: false`).
- **PlannerContribution.validate()** added so the core's repair loop stays generic while semantic validation lives in the sql pack.
- **LLM gateway:** the Anthropic provider is skipped (no v2.1 gateway exists); selecting it gives CONFIG_INVALID.
- Dependencies added since Step 0: pg 8.23.1 (MIT), @types/pg 8.23.1, yaml 2.9.1 (ISC), testcontainers + @testcontainers/postgresql 11.14.0 (MIT).

## Ideas for later

(none yet)
