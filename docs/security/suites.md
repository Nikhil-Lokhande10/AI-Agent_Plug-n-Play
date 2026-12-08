# Security suites (T6.08, SEC-09–SEC-15)

| Suite | Where | Runs in |
|---|---|---|
| Tenant isolation, SQL safety, leak (sentinels) | `apps/core/test/core.int.test.ts`, `multi-source.int.test.ts`, `apps/cli/test/eval.int.test.ts`, `packages/broker/test/*` | `pnpm test`, CI |
| SSRF (egress allowlist, redirects, metadata IPs, IP encodings) | `apps/core/test/security.int.test.ts` | `pnpm test`, CI |
| Secret leakage (logs, answers, errors, health; no stacks, no credential URLs) | `apps/core/test/security.int.test.ts` | `pnpm test`, CI |
| Token vault and OAuth (no tokens in DB, audit, logs, pages) | `packages/secrets/test`, `apps/core/test/token-vault.int.test.ts`, `connections.int.test.ts` | `pnpm test`, CI |
| Prompt injection through tool output (taint suspends pre-approvals; writes need confirmation) | `apps/core/test/confirmations.int.test.ts` | `pnpm test`, CI |
| Executor escape (no network, read-only, no capabilities, no secrets, DuckDB sandbox) | `apps/executor/test/*.test.ts` | `pnpm test`, CI (Docker) |
| Identity (assertion forgery, replay, expiry) and policy (default deny) | `packages/identity/test`, `apps/core/test/sessions.int.test.ts`, `policy.int.test.ts` | `pnpm test`, CI |
| Device pairing and channel (forged/replayed hello, revoke) | `apps/core/test/devices.int.test.ts` | `pnpm test`, CI (after merge) |
| Supply chain: dependency audit (high/critical fail the build) | `.github/workflows/ci.yml` | CI |
| Supply chain: SBOM, image scan (Trivy), signing (cosign) | T6.03 | blocked on the signing-key decision |
| Connector security, Google pack against a fake Google API (injection in mail and calendar never sends without a card, even pre-approved; approved recipients exact, header injection and bad addresses refused; pack hosts only, HTTPS, no redirects, own token; tokens absent from logs, prompts, answers, audit, confirmations) | `apps/core/test/connector-security.int.test.ts` (T4.08) | `pnpm test`, CI |
| Same suite on a live Google account and on M365 (mail, Teams chat) | T4.08 follow-up | needs the Google client secret; M365 parked (tenant refused) |
| External pen test | T6.08 | needs a vendor and a date (human) |

Known and accepted: 4 moderate advisories in `glob`/`minimatch` reached only through `testcontainers` in the dev-only demo package (fix needs a major version of a transitive dependency; not shipped).
