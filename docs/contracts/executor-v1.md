# Executor v1 (T3.01)

Owner: Claude. Code: `apps/executor` (`engine.ts` locked DuckDB, `server.ts` socket service, `client.ts`, `protocol.ts`, `main.ts`), image `apps/executor/Dockerfile`, compose service `executor` (profile `executor`) in `infrastructure/dev/compose.yml`. Tests: `apps/executor/test/executor.test.ts`, `container.int.test.ts`. Data path: ADR-126.

Consumers: the calc pack (T3.02), chart export (T3.03), local embeddings (T3.10). The core calls it with `executorQuery(socketPath, request)` from `@wingman/executor`.

## 1. Protocol

One request per connection; each message is a 4-byte big-endian length plus UTF-8 JSON (≤ 16 MiB). The client writes the request and waits; the server answers and closes.

```json
{ "op": "query",
  "tables": [{ "name": "sales", "columns": [{ "name": "day", "type": "DATE" }, { "name": "amount", "type": "DOUBLE" }],
               "rows": [["2026-10-01", 120.5]] }],
  "sql": "SELECT sum(amount) AS total FROM sales",
  "maxRows": 1000 }
```

- Column types: `VARCHAR`, `DOUBLE`, `BIGINT` (safe integers), `DATE`, `TIMESTAMPTZ` (ISO strings). Names `[a-z_][a-z0-9_]{0,62}`. At most 8 tables and 2,000,000 cells.
- `sql` is one SELECT written by the core's deterministic code, never by a model (CLAUDE.md rule 1). `;`, `--` and `/*` are refused; the SQL is wrapped as a subquery, so only a SELECT can run.
- Answer: `{ ok: true, columns, rows, truncated, ms }` with cells string | number | null (large integers and decimals as numbers, booleans and nested values as text), or `{ ok: false, problem }` (RFC 9457). Codes: `INPUT_INVALID`, `LIMIT_EXCEEDED` (frame, cells, memory, busy), `QUERY_TIMEOUT`, `QUERY_FAILED`. DuckDB's messages are never returned or logged (they can quote values); logs carry counts and timings.

## 2. Limits

| Limit | Default | Setting |
|---|---|---|
| Time per request | 10 s, then the query is interrupted | `WINGMAN_EXECUTOR_TIMEOUT_MS` |
| Memory per request | 256 MB (DuckDB `memory_limit`) | `WINGMAN_EXECUTOR_MEMORY` |
| Threads | 1 | — |
| Concurrent requests | 4, then `LIMIT_EXCEEDED` | — |
| Message size | 16 MiB each way | — |

## 3. DuckDB lockdown (per request, before any table exists)

`enable_external_access=false` (no files, no URLs, no ATTACH, no COPY), `autoinstall_known_extensions=false`, `autoload_known_extensions=false`, `allow_community_extensions=false`, `allow_unsigned_extensions=false`, then `lock_configuration=true` so no setting can be changed back. A fresh in-memory database per request; nothing survives between requests.

## 4. Container hardening

| Control | How |
|---|---|
| No network | `network_mode: none` (only `lo`) |
| No secrets | none passed; at start the process refuses any variable that looks like a credential or a database URL |
| Read-only file system | `read_only: true`; only the socket volume `/run/wingman` is writable |
| Own user | uid/gid 10001, no shell login, no home |
| No privileges | `cap_drop: [ALL]`, `no-new-privileges`, Docker's default seccomp profile |
| Resource caps | `pids_limit: 64`, `mem_limit: 1g` |
| Pinned base | `node:24.23.0-alpine` by digest |
| Build context | allowlist `.dockerignore`: only the root manifests, `packages/shared` and `apps/executor` (no `.env`, dumps or `local/` folders can enter an image) |

Escape tests (`container.int.test.ts`) run the real image with these flags and check: uid, zero effective capabilities, NoNewPrivs, read-only paths, no DNS or TCP, only `lo`, no secret variables, DuckDB working inside, `/etc/passwd` unreadable through DuckDB, and refusal to start with a secret in the environment.

## 5. Not in this version

- The core does not call the executor yet; the calc pack (T3.02) is the first consumer.
- The socket's group-only permissions assume the core and executor share a group in production compose (T6.03).
- A custom seccomp profile tighter than Docker's default: revisit with the T6.08 security suites.
