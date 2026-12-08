# Operations v1 (T6.02): doctor, backup, restore, upgrade, audit export, retention, support bundle

Code: `apps/cli/src/ops.ts`, `ops-commands.ts`. Tests: `apps/cli/test/ops.int.test.ts`. Antigravity's `wingman setup` (T6.01) and the runbooks (T6.09) build on these.

| Command | What it does |
|---|---|
| `wingman doctor [--json]` | Node version, core DB reachable, migrations applied vs shipped, clock skew with the DB (NTP), audit chain, every source reachable, model server, executor, licence (days left), keyring, HTTPS proxy. Each problem has a `fix`. Exit 1 on any `fail` |
| `wingman backup <file>` | One read-only snapshot of every core table (a table unknown to the backup makes it fail, so nothing is skipped silently). Customer data sources are never backed up. File mode 0600: it holds question text and sealed tokens; the vault keyring is **not** in it — back that up separately |
| `wingman restore <file>` | Into a migrated, empty core database at the same migration; verifies the audit chain afterwards; refuses a non-empty database |
| `wingman upgrade --backup <file>` | Backup, then pending migrations in one transaction (a failure leaves the database unchanged). Image signature checks and image rollback come with T6.03 (blocked on signing keys) |
| `wingman audit export [--since <instant>] [--format jsonl\|syslog] [--out <file>]` | Verifies the chain first (refuses if broken), then JSON lines or RFC 5424 syslog lines for a SIEM |
| `wingman retention purge --days <n> [--yes]` | n ≥ 180. Dry run unless `--yes`. Removes conversations soft-deleted more than n days ago with their runs, feedback, context and confirmations; expired sessions and sign-in states. **Never the audit log** |
| `wingman support-bundle <file>` | Doctor results, versions and settings; every value that could hold a secret or a URL is withheld |

Restore drill (tested): backup → new database → migrate → restore → row-for-row identical `runs`, `conversations`, `audit_log`, valid chain.

## Production images and stack (T6.03, unsigned part)

- Images: `apps/core/Dockerfile` (uid 10002, read-only root works, packs' manifests/schemas under `/app/packs`, healthcheck on `/health`) and `apps/executor/Dockerfile`. Both use the digest-pinned `node:24.23.0-alpine`; the root `.dockerignore` is an allowlist (no `.env`, `local/`, evals, dumps or keyrings can enter a build).
- `deploy/prod/compose.yml`: core (read-only, no capabilities, port 8443 on loopback for your TLS proxy), executor (no network), core database on an internal network; configuration via `deploy/prod/.env` (from `env.example`) and mounted `deploy/` and `secrets/` folders.
- CI job `images`: builds both, smoke-tests the core image (all packs load; refuses to start unconfigured), writes an SPDX SBOM, and fails on critical CVEs with fixes (Trivy).
- **Waiting on the release-key decision:** cosign signing in CI, signature verification in `wingman upgrade` and `wingman bundle verify`, signed `.deb`/`.rpm`/single-file CLI.
