# Policy v1: who may use which pack, tool and metric (T3.05)

Owner: Claude. Code: `packages/policy` (schema, checks, decisions), `apps/core/src/sources.ts` (loading), `apps/core/src/boot.ts` (name checks), `apps/core/src/loop/loop.ts` (enforcement, audit). Tests: `packages/policy/test/policy.test.ts`, `apps/core/test/policy.int.test.ts`. Built on T3.04 (roles come from the session).

## 1. Rules

- **Default deny.** A user may do only what at least one of their roles grants. No roles, unknown roles or a missing grant → denied.
- **Roles come from the identity:** the host's assertion (`roles` claim, `identity-v1.md`), or `X-Dev-Roles` (comma-separated, default `member`) with the dev resolver.
- **Roles combine:** a grant from any role counts; metrics may be granted by different roles.
- **Every decision is explained and audited:** each has a subject, allow/deny, the granting role and a one-line reason (no values). All decisions of a run go into its `run.finished` audit entry.

## 2. The policy file

`deploy/<env>/policy.yaml`; for confidential sources `deploy/<env>/local/policy.yaml` (git-ignored) replaces it. **No policy file, no start** (`CONFIG_INVALID`).

```yaml
policyVersion: "2026-12-07.1"      # bump on every change; it is recorded with each decision
roles:
  analyst:
    tools: ["pdrl.sql/*", "pdrl.charts/recommend_chart"]   # pack/tool, or pack/* for every tool of a pack
    metrics:
      demo-ops: "*"                 # every metric of that source's layer
      pagila: [revenue, rental_count]
  viewer:
    tools: ["pdrl.sql/query_metric"]
    metrics:
      demo-ops: [flight_count]
```

At startup every named pack, tool, source and metric must exist; a typo refuses to start rather than silently denying.

## 3. Where it is enforced

| Step | Check | On deny |
|---|---|---|
| Before planning | the data pack's `query_metric` tool | refusal block, outcome `refused`, **no model call** |
| A `help` answer | `list_metrics` | refusal |
| A planned query (also a clarification answer) | every requested metric on the tenant's source | refusal naming the metrics: "You don't have access to …" |
| A chart | the visualizer's `recommend_chart` | the chart is left out; the answer stands |

Audit (`run.finished` payload):

```json
"policy": {
  "version": "2026-12-07.1",
  "decision": "deny",
  "decisions": [
    { "subject": "tool pdrl.sql/query_metric", "allow": true, "role": "viewer", "reason": "role \"viewer\" grants pdrl.sql/query_metric" },
    { "subject": "metrics on demo-ops", "allow": false, "role": null, "reason": "no role of the user (\"viewer\") grants flight_hours on demo-ops", "denied": ["flight_hours"] }
  ]
}
```

## 4. Not in this version

- The planner still sees every metric of the layer; a metric the user may not use is refused after planning. Hiding it from the catalog is a follow-up (better answers for restricted roles, no change in what is allowed).
- Dimension-level and row-level rules (per-user `app.user_*` settings in RLS) — Milestone 3 preview.
- Editing policies in the admin console (T3.13), per-tenant policy files, and the plan cache's policy epoch (T3.11).
