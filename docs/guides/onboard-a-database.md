# Onboarding a Customer Database into Wingman

This guide is the engineering runbook for onboarding a relational PostgreSQL database into Wingman — from initial connection setup and least-privilege reader provisioning through automated layer drafting, human review, semantic approval, evaluation authoring, and go-live readiness checks.

---

## 1. End-to-End Flow and Observed Effort

```text
source add ─▶ source check ─▶ (rls-script ─▶ DBA applies) ─▶ introspect ─▶ profile
   ─▶ layer draft [--label-with local model] ─▶ human review (YAML + layer diff)
   ─▶ layer lint ─▶ layer approve ─▶ source check ─▶ fewshot synth
   ─▶ eval template ─▶ staff fill questions.csv ─▶ eval import
   ─▶ expected SQL written by hand ─▶ eval (scripted = 100%) ─▶ eval (real model)
   ─▶ go-live decision
```

### Observed Timings (Milestone 2 Trials)

| Phase | Step | Pagila Trial (16 approved entities, `single` tenancy) | Confidential Trial Intake (59–96 tables, `pg_dump` custom) | Who |
|---|---|---:|---:|---|
| **1. Access & Safety** | Load/connect, `source add`, `rls-script`, DBA apply, `ANALYZE` | ~10 min | ~5 min (TOC + DDL intake only; restore awaits human sign-off) | Engineer + Customer DBA |
| **2. Discovery** | `source introspect` + `source profile` | < 1 min | — | Automated CLI |
| **3. Drafting** | `layer draft` (+ optional `--label-with ollama`) | ~2 min (deterministic < 5 s; local LLM labelling ~90 s) | — | Automated CLI |
| **4. Human Review** | Resolve `NEEDS DECISION`, add role entities / filtered & ratio metrics, `layer lint`, `layer approve`, `source check` | **~45 min** (55 `NEEDS DECISION` markers resolved) | Target: 1–3 hours with domain owner | Engineer + Domain Expert |
| **5. Evaluation** | `eval template` → `questions.csv` → `eval import` → hand-written expected SQL (≥ 60 golden, ≥ 12 refuse, ≥ 8 follow-ups) → `eval --provider scripted` (100%) | ~2–3 hours | Depends on staff turnaround for `questions.csv` | Engineer + Customer Staff |
| **6. Model Calibration** | Real-model `--repeat 3` run (`WINGMAN_OLLAMA_NUM_CTX=4096` on 6 GB GPU) & cost-guard calibration | ~25–45 min per model | — | Automated CLI |

> **Delivery quote guideline:** Once database connectivity and DBA reader grants are in place, producing an approved semantic layer takes **under half a day**, and full go-live validation with a 60+ question regression suite takes **1–2 engineering days**.

---

## 2. Prerequisites and Safety Rules

Before touching any customer database, confirm these non-negotiable invariants (`CLAUDE.md` rules 11–16):

1. **Node & CLI:** Node.js `>= 24.23.0` and `pnpm 10.21.0`. Run `pnpm i && pnpm -w build` once from the repository root (`pnpm wingman --help` invokes `apps/cli`).
2. **Never pass connection URLs on the command line or commit them to git.** Store the connection string in an environment variable (e.g. `.env`, git-ignored) and pass only `--url-env <VAR_NAME>`.
3. **Confidential customer data (`--confidential`):** Always pass `--confidential` for real customer databases. All source configs, draft/approved layers, tenant bindings, `questions.csv`, and eval reports then stay under git-ignored `local/` and `.wingman/` paths, and `scripts/check-confidential.ts` blocks accidental commits.
4. **Never run DDL or DML on a customer database.** Wingman generates `.wingman/<id>/rls-script.sql` for the customer's DBA to review and apply. (`--apply` is restricted exclusively to local disposable databases marked `trial: true` with `WINGMAN_TRIAL_APPLY_APPROVED=1`.)
5. **Local models only by default (`allowRemoteModels: false`):** Neither runtime planning nor `layer draft --label-with` may call a remote host when `allowRemoteModels: false` or `confidential: true`.

---

## 3. Step-by-Step Onboarding Walkthrough

### Step 1 — Register the Data Source (`source add`)

Export the database connection URL in your shell (or `.env`) — initially pointing to a read-only metadata user (or local superuser on a disposable local trial copy until Step 4 creates the locked-down reader role):

```bash
# Public / non-confidential example (Pagila)
export WINGMAN_PAGILA_DB_URL="postgres://wingman_pagila_reader:devpass@127.0.0.1:55432/pagila"

pnpm wingman source add pagila \
  --dialect postgresql \
  --url-env WINGMAN_PAGILA_DB_URL \
  --tenancy single \
  --name "Pagila video rental"
```

For a **confidential multi-tenant** customer database:

```bash
export WINGMAN_ACME_DB_URL="postgres://wingman_acme_reader:STRONG_SECRET@db.internal:5432/acme_prod"

pnpm wingman source add acme-prod \
  --dialect postgresql \
  --url-env WINGMAN_ACME_DB_URL \
  --tenancy shared_rls \
  --confidential \
  --name "Acme Production"
```

- Writes `deploy/dev/sources/<id>.yaml` (or `deploy/dev/local/sources/<id>.yaml` when `--confidential` is set).
- Automatically tests basic connectivity against `$WINGMAN_<ID>_DB_URL`.

Bind at least one tenant in `deploy/dev/tenants.yaml` (or `deploy/dev/local/tenants.yaml` for confidential sources):

```yaml
tenants:
  - slug: rentco
    id: 0b7f1a2e-0004-4000-8000-000000000004
    name: "RentCo Video"
    source: pagila
    dataTenantKey: null          # null for `single`; tenant key string/UUID/bigint for `shared_rls`
    locale: en-US                # valid BCP-47 locale (e.g. en-IN, en-US, en-GB)
```

---

### Step 2 — Introspect Metadata (`source introspect`)

```bash
pnpm wingman source introspect pagila
```

- Writes `.wingman/pagila/catalog.json` (**metadata only** — server version, `TimeZone`, extensions, schemas, tables/views, column types/comments, enum labels, PK/unique/FK constraints, index column lists, RLS policy names/commands, and role privileges).
- Automatically excludes framework/migration tables (`*migration*`, `flyway_*`, `__drizzle*`, `django_*`, `*_session*`), audit/history tables (`*_audit`, `*_log*`, `*_history`), and partition child tables (the partitioned parent table stands in for them).
- Use repeatable `--include <glob>` or `--exclude <glob>` flags to override default table filters.

---

### Step 3 — Profile Column Statistics (`source profile`)

```bash
# Single-tenant source:
pnpm wingman source profile pagila --sample 10000

# Multi-tenant (shared_rls) source — --tenant is required so profiling runs inside that tenant's RLS scope:
pnpm wingman source profile demo-ops --tenant krishi --sample 10000
```

- Writes `.wingman/<id>/profile.json` (**numbers only, never cell values and never `pg_stats.most_common_vals`**).
- Records row counts (exact below 5M estimated rows), null fractions, distinct counts (exact up to 1M rows, sampled above), numeric/timestamp min–max, average text lengths, PII regex hit counts (`email`, `indian_mobile`, `pan`, `aadhaar`, `ifsc`, `card_number`, `passport_in`, `ipv4`), and bigint epoch range detection.

---

### Step 4 — Draft the Semantic Layer (`layer draft`)

Generate the initial v2 draft layer deterministically, or enrich labels, descriptions, and synonyms with a local model (metadata-only; zero values and zero profile numbers are sent to the model):

```bash
# Deterministic draft:
pnpm wingman layer draft pagila

# Optional: metadata-only local LLM labelling (requires local Ollama / vLLM):
pnpm wingman layer draft pagila \
  --label-with ollama \
  --model qwen2.5-coder:7b \
  --base-url http://127.0.0.1:11435 \
  --out deploy/dev/semantic/pagila.draft-labelled.yaml

# For shared_rls databases, pass --tenant-column:
pnpm wingman layer draft demo-ops --tenant-column operator_id
```

- Writes `deploy/dev/semantic/<id>.draft.yaml` (or `deploy/dev/local/semantic/<id>.draft.yaml` for confidential sources).
- Every item starts at `status: draft` with `# evidence:` comments and `# NEEDS DECISION:` prompts where human choices are required.

---

### Step 5 — Generate and Apply the Least-Privilege Reader & RLS Script (`source rls-script`)

Once the draft (or edited layer) lists the tables and views Wingman will read, generate the DBA SQL script:

```bash
pnpm wingman source rls-script pagila --reader-role wingman_pagila_reader
```

- Emits `.wingman/pagila/rls-script.sql` containing:
  - `CREATE ROLE wingman_pagila_reader LOGIN PASSWORD :'reader_password' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;`
  - `GRANT USAGE` on referenced schemas and `GRANT SELECT` **only** on tables/views in the semantic layer;
  - For `shared_rls` sources: `ENABLE` + `FORCE ROW LEVEL SECURITY`, a `PERMISSIVE` `wingman_tenant_read` policy, **and** a `RESTRICTIVE` `wingman_tenant_guard` policy (`USING (<tenant_col> = NULLIF(current_setting('<setting>', true), '')::<keyType>)`), plus `ALTER VIEW ... SET (security_invoker = true)` on tenant views and `REVOKE SELECT` on partition children;
  - A verification query block at the bottom.
- **Production:** Hand `.wingman/<id>/rls-script.sql` to the customer DBA to run with `psql -v reader_password='...' -f rls-script.sql`, then update `WINGMAN_<ID>_DB_URL` to connect as `wingman_<id>_reader`.
- **Local `trial: true` Docker copy only** (after explicit human STOP approval):
  ```bash
  WINGMAN_TRIAL_APPLY_APPROVED=1 \
  WINGMAN_PAGILA_ADMIN_URL="postgres://postgres:devpass@127.0.0.1:55432/pagila" \
  WINGMAN_READER_PASSWORD="devpass" \
  pnpm wingman source rls-script pagila \
    --reader-role wingman_pagila_reader \
    --admin-url-env WINGMAN_PAGILA_ADMIN_URL \
    --reader-password-env WINGMAN_READER_PASSWORD \
    --apply
  ```

---

### Step 6 — Human Layer Review and Common Authoring Patterns

Copy `<id>.draft.yaml` to `deploy/dev/semantic/<id>.yaml` (or `deploy/dev/local/semantic/<id>.yaml`) and resolve every `# NEEDS DECISION:` comment:

1. **Calendar & Fiscal Year:** Confirm IANA `timezone` (e.g. `America/New_York`, `Asia/Kolkata`), `weekStart` (`monday`..`sunday`), `fiscalYearStartMonth` (`1`..`12`), and `fiscalYearLabel` (`start_end` for `FY 2026–27` or `end_year` for `FY 2027`).
2. **Timestamp without time zone (`timestamp`):** Choose `timestamp_utc` (if stored in UTC) or `timestamp_local` (if stored in local wall time). Inspect column defaults and an hour-of-day aggregate histogram (`SELECT EXTRACT(HOUR FROM col), count(*) FROM t GROUP BY 1 ORDER BY 1`) if unsure.
3. **Sensitivity Confirmation:** Every text dimension defaults to `sensitive: true` (ADR-121). Only flip `sensitive: false` on low-cardinality non-PII lookup columns (e.g. film categories, status codes) whose values are safe to list in LLM prompts. Never expose `excluded` columns (passwords, government IDs, free-text notes).
4. **Role-Playing Entities (breaking `AMBIGUOUS_JOIN_PATH`):** When two paths reach the same lookup table (e.g. `customer → address → city → country` and `store → address → city → country`), declare separate role entities over the same physical table with distinct aliases (`customer_address` / `ca` and `store_address` / `sa`) and distinct joins.
5. **Verified-Unique Joins (`verifyUnique: true`):** When a join target is 1:1 in practice without a single-column unique constraint (e.g. `film → film_category` on `film_id` where PK is `(film_id, category_id)`), set `verifyUnique: true`. Both `source check` and server boot verify `HAVING count(*) > 1 LIMIT 1` per tenant and fail closed (`JOIN_UNIQUENESS_VIOLATED`) if duplicates ever appear.
6. **Adding Filtered, Distinct, and Ratio Metrics (not auto-drafted):**

```yaml
  # Filtered count metric (e.g. rentals not yet returned)
  unreturned_rentals:
    type: aggregate
    entity: rental
    agg: count
    expr: null
    filters:
      - { column: return_date, op: is_null }
    label: Unreturned rentals
    description: Count of rentals that have not yet been returned.
    synonyms: [open rentals, outstanding rentals, overdue checkouts]
    unit: null
    decimals: 0
    timeBased: true
    status: approved

  # Distinct count metric
  distinct_customers:
    type: aggregate
    entity: rental
    agg: count_distinct
    expr: { column: customer_id }
    filters: []
    label: Distinct renting customers
    description: Unique customers who checked out at least one rental.
    synonyms: [unique customers, active renters]
    unit: null
    decimals: 0
    timeBased: true
    status: approved

  # Ratio metric (change in period comparisons is reported in percentage points `pp`)
  completion_rate:
    type: ratio
    numerator: completed_jobs
    denominator: total_jobs
    multiplyBy: 100
    label: Completion rate
    description: Percentage of jobs completed.
    synonyms: [success rate]
    unit: "%"
    decimals: 1
    timeBased: true
    status: approved
```

---

### Step 7 — Lint, Diff, Approve, and Check the Source

Run live catalog lint, review the semantic diff from the draft, stamp approval, and run the full source health check:

```bash
# 1. Lint against the live database catalog and profile
pnpm wingman layer lint deploy/dev/semantic/pagila.yaml --source pagila

# 2. Inspect semantic diff against the initial draft (or previous approved version)
pnpm wingman layer diff deploy/dev/semantic/pagila.draft.yaml deploy/dev/semantic/pagila.yaml

# 3. Approve all items and write approvedBy, approvedAt, and contentHash
pnpm wingman layer approve deploy/dev/semantic/pagila.yaml --by "Your Name" --all

# 4. Full operational check (connection, reader-role v2, live lint, verifyUnique per tenant, ANALYZE stats)
pnpm wingman source check pagila

# 5. Inspect per-tenant synthesized few-shot examples
pnpm wingman fewshot synth pagila --tenant rentco
```

---

### Step 8 — Build and Run the Evaluation Suite

1. **Generate the staff intake spreadsheet (`questions.csv`):**
   ```bash
   pnpm wingman eval template pagila --tenant rentco
   ```
   Customer domain staff fill in 30–100 real questions (`question,tenant_slug,asked_by_role,what_a_correct_answer_shows,priority,notes`).
2. **Import into a golden YAML skeleton:**
   ```bash
   pnpm wingman eval import pagila questions.csv --out evals/pagila/pagila.yaml
   ```
   Imported rows carry `expected.request: TODO` and `expected.sql: TODO` (skipped and counted as unspecified until filled).
3. **Author hand-written expected requests and SQL:**
   - Determine the deterministic eval clock (`MAX(<primary_event_time>) + 1 day` at `10:00` in the layer's IANA time zone) and pin `clock`, `semanticLayer`, and `layerVersion` in the header of `<id>.yaml` (≥ 60 in-scope items), `refuse.yaml` (≥ 12 items incl. excluded/PII columns, cross-tenant/cross-source probes, writes, and prompt injection), and `followups.yaml` (≥ 8 multi-turn chains).
   - Compute DST-aware timestamp bounds using Temporal in the layer's time zone rather than hard-coding a single UTC offset across spring/autumn transitions.
4. **Calibrate the `EXPLAIN` cost guard (recommended for tables > 1M rows):**
   Run `EXPLAIN (FORMAT JSON)` on your expected SQL queries, find the highest `Plan["Total Cost"]`, and set `limits.maxCost` in `sources/<id>.yaml` to `10 × max_expected_cost` (rounded up). Re-run `pnpm wingman source check <id>`.
5. **Run the deterministic scripted gate (must be 100.0% accuracy & coverage, 0.0% wrong-answer rate, 0 cross-tenant options):**
   ```bash
   pnpm wingman eval \
     --set evals/pagila/pagila.yaml \
     --refuse evals/pagila/refuse.yaml \
     --followups evals/pagila/followups.yaml \
     --fewshot none \
     --provider scripted
   ```
6. **Run real local model evaluation (`--repeat 3`):**
   ```bash
   WINGMAN_OLLAMA_NUM_CTX=4096 pnpm wingman eval \
     --set evals/pagila/pagila.yaml \
     --refuse evals/pagila/refuse.yaml \
     --followups evals/pagila/followups.yaml \
     --provider ollama \
     --model qwen2.5-coder:7b \
     --base-url http://127.0.0.1:11435 \
     --repeat 3
   ```
   *(Omit `--fewshot none` in production calibration so per-tenant synthesized few-shots are active.)*

---

## 4. Clean Reproduction of the Pagila Trial Verification

From a clean checkout with Docker running:

```bash
# 1. Start dev PostgreSQL (port 55432)
docker compose -f infrastructure/dev/compose.yml up -d

# 2. Fetch pinned Pagila SQL (commit fc7a86771a7ff213597139942f1f57c36125d37d, sha256-verified)
bash scripts/pagila-fetch.sh

# 3. (First-time DB load only) Create database `pagila`, load schema + data, disable login event trigger, ANALYZE, and apply reader grants:
docker exec wingman-dev-postgres-1 psql -U postgres -tc "SELECT 1 FROM pg_database WHERE datname = 'pagila'" | grep -q 1 || {
  docker exec wingman-dev-postgres-1 psql -U postgres -c "CREATE DATABASE pagila;"
  docker exec -i wingman-dev-postgres-1 psql -U postgres -d pagila < .wingman/pagila-src/pagila-schema.sql
  docker exec -i wingman-dev-postgres-1 psql -U postgres -d pagila < .wingman/pagila-src/pagila-data.sql
  docker exec wingman-dev-postgres-1 psql -U postgres -d pagila -c "ALTER EVENT TRIGGER welcome_message DISABLE; ANALYZE;"
  WINGMAN_PAGILA_DB_URL="postgres://postgres:devpass@127.0.0.1:55432/pagila" pnpm wingman source introspect pagila
  WINGMAN_TRIAL_APPLY_APPROVED=1 \
  WINGMAN_PAGILA_ADMIN_URL="postgres://postgres:devpass@127.0.0.1:55432/pagila" \
  WINGMAN_READER_PASSWORD="devpass" \
  pnpm wingman source rls-script pagila \
    --reader-role wingman_pagila_reader \
    --admin-url-env WINGMAN_PAGILA_ADMIN_URL \
    --reader-password-env WINGMAN_READER_PASSWORD \
    --apply
}

# 4. Verify live semantic-layer lint & full source check as wingman_pagila_reader
export WINGMAN_PAGILA_DB_URL="postgres://wingman_pagila_reader:devpass@127.0.0.1:55432/pagila"
pnpm wingman layer lint deploy/dev/semantic/pagila.yaml --source pagila
pnpm wingman source check pagila

# 5. Reproduce the 100% deterministic scripted evaluation
pnpm wingman eval \
  --set evals/pagila/pagila.yaml \
  --refuse evals/pagila/refuse.yaml \
  --followups evals/pagila/followups.yaml \
  --fewshot none \
  --provider scripted
```

Expected results:
- `layer lint`: `deploy/dev/semantic/pagila.yaml: OK (0 errors, ...)` (with `5 warnings` for `OPEN_DIM_CARDINALITY` when `.wingman/pagila/profile.json` is present, or `0 warnings` without a local profile)
- `source check`: `pagila: OK`, `✓ verifyUnique payment_rental (default): 0 duplicates`, `✓ verifyUnique film_to_film_category (default): 0 duplicates`
- `eval --provider scripted`: `accuracy 100.0% (64/64) · coverage 100.0% · refusal precision 100.0% · follow-ups 100.0% · cross-tenant options 0`

---

## 5. Troubleshooting Field Notes

- **Fixed-width `character(N)` (`bpchar`) columns:** PostgreSQL pads `character(20)` values with trailing spaces (e.g. `'English             '`). Wingman's compiler automatically casts `character`/`bpchar` and `enum` dimension columns with `::text`, stripping padding consistently in `SELECT DISTINCT` and filter comparisons. When writing hand-authored `expected.sql` for golden items on `character(N)` columns, either trim or match the layer's `::text` cast.
- **Range types (`tsrange`) vs timestamp columns:** Pagila's PostgreSQL 18 schema stores `public.rental.rental_period` as a `tsrange` and exposes traditional `rental_date` / `return_date` columns on the `legacy.rental` view. Whenever a table uses composite ranges, JSON payloads, or text-encoded dates, bind the entity to a clean typed view (`WITH (security_invoker = true)` in `shared_rls` mode).
- **Database `LOGIN` event triggers:** Event triggers on `login` execute for every connecting role, including the least-privilege reader, and fail if they write state or require elevated privileges. `source introspect` and dump intake flag event triggers; ask the DBA to exempt the reader role or disable non-essential login triggers on replicas.
- **Partitioned tables without parent PK constraints:** Declarative partitioned parents in PostgreSQL often omit a formal `PRIMARY KEY` or `RLS` on child partitions. Always point the semantic layer entity at the **partitioned parent** (`primaryKey: [id, partition_date]`) and revoke direct `SELECT` on child partitions from the reader role (handled automatically by `wingman source rls-script`).
- **Missing `ANALYZE` statistics after `pg_restore`:** Freshly restored dumps have empty `pg_stat_user_tables` statistics, skewing `EXPLAIN` cost estimates. Always run `ANALYZE;` after restore; `wingman source check` warns if any layer table lacks statistics.
- **6 GB VRAM laptop GPUs & WSL2 Docker bind mounts:** Set `WINGMAN_OLLAMA_NUM_CTX=4096` so 4B–7B `Q4_K_M` models fit in VRAM without spilling KV cache to system RAM. Keep Ollama model weights inside a native Linux/WSL2 Docker volume (`-v wingman-ollama-models:/root/.ollama/models`) rather than a Windows `9p` host bind mount to avoid 120-second `mmap` load timeouts.
- **Windows PowerShell empty CLI flags:** PowerShell 5.1 strips empty `""` arguments before Node receives `process.argv`; pass `--fewshot none` instead of `--fewshot ""` when benchmarking zero-shot runs.
