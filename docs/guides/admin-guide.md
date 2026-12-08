# Wingman Administrator Guide (v1.0)

## 1. Installation & Setup (`T6.01`)
- Interactive wizard: `wingman setup` prompts for licence tier, deployment target (`local` | `docker` | `hybrid`), model endpoint, database URL env var, and enabled packs.
- Scripted & CI mode: `wingman setup --config setup.yaml --secrets-file secrets.env -y --json`.
- **Secret hygiene:** Passing raw credentials or inline DB passwords via CLI flags (`--secret`, `--api-key`, `--password`, `--token`, `--db-url=...`) is refused. Secrets are stored strictly in `local/secrets.env` with owner-only `0600` permissions.
- **Coding-agent skills:** Run `wingman agent install` to install Ed25519-signed Wingman skill files (with diff preview before overwrite and `--status`/`--check` drift verification).

## 2. Managing Packs & Geospatial Bundles
- Inspect and update packs without re-running full setup:
  - `wingman packs list`
  - `wingman packs add pdrl.google --config '{"connector":"google"}'`
  - `wingman packs remove pdrl.google`
- Domain vocabulary belongs strictly in semantic layers (`layer.yaml`) and `evals/` data files (`bundles/drone-ops/layer.yaml`, `evals/drone-ops-geo.yaml`), never inside core packages or generic packs (`packs/geo`).

## 3. Semantic Layers & Policy Enforcement
- Onboard sources via `wingman source add`, `wingman source introspect`, `wingman layer draft`, `wingman layer lint`, and admin approval in the Console (`apps/console`).
- Default-deny role policies (`policy.yaml`) control pack, tool, source, and metric access per role (`member`, `admin`, etc.).

## 4. Operations, Licensing & Sovereign Builds
- Health & diagnostics: `wingman doctor --json`
- Core backup/restore: `wingman backup <file>` / `wingman restore <file>`
- Offline & sovereign deployments: `wingman bundle manifest` / `wingman bundle verify` (sovereign builds reject non-local model hosts and external connectors).
- Observability: W3C `RedactingTracer` + Prometheus `MetricsRegistry` (`../perf/load-and-observability.md`).
