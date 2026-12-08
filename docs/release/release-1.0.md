# Wingman v1.0 Release Notes & Go-Live Checklist

## Release Highlights
- **Core Runtime & Semantic Analytics:** Default-deny policy engine, AST/EXPLAIN SQL cost guard, verified-unique joins, period comparisons, sensitivity isolation, and plan approval cache.
- **Web Chat, Embed Widget & Console:** Accessible React UI (`apps/web`, `apps/console`), `<wingman-widget>` web component (`packages/onboarding/src/init.ts`), and confirmation cards for write tools.
- **Connectors & Desktop Agent:** OAuth 2.0 + PKCE token vault, Google Workspace connector (`packs/google`, `pdrl.google`), and Ed25519-paired `apps/desktop-agent` (`ADR-127`, `ADR-128`).
- **Geospatial Bundle (`T6.06`):** Domain-free WGS84 geometry & coverage pack (`packs/geo`, `pdrl.geo`) paired with `bundles/drone-ops/layer.yaml` & `evals/drone-ops-geo.yaml`.
- **Operations, Security & Observability:** `wingman setup|packs|agent install|doctor|backup|bundle`, SSRF/secret-leak security suites, W3C redacted tracing, Prometheus metrics, and 100-session reference load verification.

## Go-Live Checklist Rehearsal
| Check | Owner | Status |
|---|---|---|
| Full workspace `build`, `typecheck`, `lint`, `test` | Core + UI | Verified |
| `vocab-check` & `check-confidential` (0 violations) | CI Gate | Verified |
| 30-item routing eval & 60-task tool-use eval on local GPU (`qwen2.5-coder:7b`) | Eval Gate | Verified (`30/30` routing, `46/60` tool-use) |
| Redacting OTel traces + Prometheus metrics + 100-session memory budget (`<= 4 GB`) | Ops | Verified |
| Google Workspace connector client ID configured (`T4.06`) | Human + Pack | Verified (`docs/guides/google-connector.md`) |
| Production release-signing & licence-signing key ceremony (`T6.03`/`T6.05`) | Human | Pending production key ceremony |
| External vendor pen test (`T6.08`) | Human | Pending external engagement |
| M365 connector (`T4.05`) & Windows VM computer-use eval (`T5.06`) | Deferred | Parked per user direction |
