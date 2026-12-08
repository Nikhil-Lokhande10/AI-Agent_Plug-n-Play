# Admin API v1: plan cache review queue (T3.11)

For the admin console (T3.13). Role `admin` (from the session's roles; dev: `X-Dev-Roles: member,admin`); every call is limited to the admin's own tenant. Missing role → `403 FORBIDDEN`; another tenant's item → `404 NOT_FOUND`.

| Method | Path | Result |
|---|---|---|
| GET | `/admin/v1/plans?status=pending\|approved\|rejected` (default pending) | `{ plans: [{ id, question, status, sourceId, layerVersion, policyVersion, plannerOutput, hits, fromRun }] }` (≤ 200, newest first) |
| POST | `/admin/v1/plans/:id/approve` | 204; audited `plan.approved` |
| POST | `/admin/v1/plans/:id/reject` | 204; audited `plan.rejected` |
| GET | `/admin/v1/feedback` | `{ feedback: [{ runId, question, outcome, rating, comment, at }] }` |

## How the plan cache works (`apps/core/src/loop/plan-cache.ts`, migration `0005_plan_cache`)

- **Key** = SHA-256 of one canonical JSON array: tenant, source, layer version, policy version, normalised question (lower case, collapsed spaces, no trailing `?.!`), previous request. Any layer or policy change is a new key, so old plans stop applying without a purge.
- A model-made plan that **answered** becomes a **pending** candidate. Only **approved** plans are reused: that turn makes no model call, and the plan is still validated, policy-checked and run live. Results are never cached.
- Audit: `run.finished` carries `planCache: hit | miss | null`.
- Not in this version: semantic candidates via pgvector, the L1 pure-result cache and the opt-in L3 result cache.
