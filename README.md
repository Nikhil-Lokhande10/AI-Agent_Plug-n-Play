# Wingman — PDRL's plug-and-play AI agent platform (Milestone 1)

Ask plain-language questions about operational data (flights, spraying, incidents, maintenance) and get a correct number, a table, a chart and the exact SQL behind it. The model writes a *metric request*, never SQL; a deterministic compiler turns it into parameterised SQL over an admin-approved semantic layer, and PostgreSQL row-level security keeps every tenant's data apart.

Specs: [`docs/build/`](docs/build/) · decisions: [`docs/adr/`](docs/adr/) · progress and deviations: [`docs/build/PROGRESS.md`](docs/build/PROGRESS.md) · model results: [`docs/evals/models.md`](docs/evals/models.md).

## Quick start

Needs Node.js 22.14+ (`.nvmrc`), pnpm 10, Docker (Desktop on Windows), and optionally [Ollama](https://ollama.com) with a ~7B model.

```bash
pnpm i
cp .env.example .env                                   # dev-only defaults
docker compose -f infrastructure/dev/compose.yml up -d # PostgreSQL 18 on 127.0.0.1:5432
pnpm demo:seed                                         # demo database + fingerprint
pnpm dev                                               # core on http://127.0.0.1:8443
```

Open **http://127.0.0.1:8443/dev/playground**, pick tenant `krishi`, and ask *"How many flights did we complete last month?"*.

**Port 5432 already taken** (for example by a local PostgreSQL service): create `infrastructure/dev/.env` with `WINGMAN_PG_PORT=55432`, run the `docker compose … up -d` command again, and change `5432` to `55432` in the three database URLs in `.env`.

### Choosing the model

Set `WINGMAN_LLM_PROVIDER`, `WINGMAN_LLM_MODEL` and `WINGMAN_LLM_BASE_URL` in `.env`:

| Where Ollama runs | `WINGMAN_LLM_BASE_URL` |
|---|---|
| Same machine as the core (Windows or Linux) | `http://localhost:11434` |
| Windows host, core inside WSL2 | `http://<gateway>:11434`, where `<gateway>` is `ip route show default \| awk '{print $3}'` (or `localhost` with WSL mirrored networking) |
| Inside a container | `http://host.docker.internal:11434` |
| Compose profile (`docker compose -f infrastructure/dev/compose.yml --profile ollama up -d`) | `http://localhost:11434` |

The dev laptop GPU has 6 GB of VRAM, so use quantised models of about 7–8B parameters. `WINGMAN_LLM_PROVIDER=openai_compat` works with vLLM, LM Studio or OpenAI (`WINGMAN_LLM_STRUCTURED=json_schema` or `json_object`). `scripted` needs no model and is what the tests use.

### Try it from a shell

```bash
CID=$(curl -s -X POST localhost:8443/runtime/v1/conversations -H 'X-Dev-Tenant: krishi' -H 'X-Dev-User: dev1' -H 'content-type: application/json' -d '{}' | jq -r .conversationId)
curl -N -X POST localhost:8443/runtime/v1/conversations/$CID/messages \
  -H 'Accept: text/event-stream' -H 'X-Dev-Tenant: krishi' -H 'X-Dev-User: dev1' \
  -H 'content-type: application/json' -d '{"text":"Flight hours by district last month"}'
```

## Commands

| Command | What it does |
|---|---|
| `pnpm -w build` · `pnpm -w typecheck` · `pnpm -w lint` · `pnpm -w test` | Build, type-check, lint (Biome) and test everything. Tests start PostgreSQL with Testcontainers, so Docker must be running. |
| `pnpm demo:seed` | Recreate the demo database (`wingman demo seed [--seed N] [--scale X]`), seed the core's demo tenants, print the fingerprint. Dev mode only. |
| `pnpm dev` | Run the core with the playground (migrates the core database on boot). |
| `pnpm wingman db check-role [--json]` | Check that the reader role cannot bypass isolation or write (the core runs the same check at boot and refuses to start on failure). |
| `pnpm wingman pack validate packs/sql packs/charts` | Validate pack manifests and the pack set. |
| `pnpm wingman audit verify` | Recompute the hash-chained audit log; exit 1 on the first broken entry. |
| `pnpm wingman eval --provider scripted` | Golden sets through the core loop in-process; must score 100%. |
| `pnpm wingman eval --provider ollama --model qwen2.5-coder:7b --repeat 3` | Real-model calibration run; reports go to `reports/`. |
| `pnpm gen:schemas` | Regenerate pack JSON Schemas from the TypeBox sources. |

## Layout

```text
apps/core      Fastify server, agent loop, context, SSE, dev identity, playground
apps/cli       the `wingman` binary (demo, db, pack, audit, eval)
packages/      shared · pack-kit · semantic · broker · llm · audit · demo (dev data + Testcontainers helper)
packs/         sql (Database Q&A) · charts
deploy/dev/sources/*.yaml           data sources: layer, few-shot file, limits, the env var holding the URL
deploy/dev/tenants.yaml             tenant → source bindings (data tenant key, locale)
deploy/dev/semantic/demo-ops.yaml   the demo semantic layer (deployment config, not pack code)
infrastructure/dev/                 Compose, role/database init, demo DDL, RLS, grants
evals/         golden sets: demo-ops, refuse, followups, fewshot
```

## Data sources and tenants

The core reads its data sources from `$WINGMAN_DEPLOY_DIR/sources/*.yaml` (default `deploy/dev`) and its tenants from `tenants.yaml` beside them; files under `deploy/*/local/` are merged in and never committed. A source names the environment variable that holds its connection URL (`connection.urlEnv`, `WINGMAN_DATA_DB_URL` for the demo), never the URL itself, and carries its own statement timeout, row cap and plan-cost limit. A bad binding (unknown source, wrong key type, two tenants on a single-tenant source) refuses to start with `TENANCY_BINDING_INVALID`. `/health` reports every source with its status and layer version.

## Data protection

`WINGMAN_STORE_QUESTION_TEXT` (default `true` in dev) controls whether the user's question text is stored on run rows for evaluation and support. Logs carry digests, counts and timings only; no row values or question text are ever logged or sent to the model.
