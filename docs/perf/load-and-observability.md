# Observability, Performance & Install Matrix (T6.07)

## OpenTelemetry & Redaction (`NFR-02`)
- `packages/shared/src/observability.ts` exports `RedactingTracer`, `RedactingMemoryExporter`, and `redactAttributes`.
- Sensitive keys (`authorization`, `secret`, `token`, `password`, `db_url`, `connectionString`, `api_key`) and credential substrings (`Bearer ...`, Postgres URLs with passwords, `sk-...`, `wms_...`) are replaced with `[REDACTED]` before span export.
- Every active span generates a W3C `traceparent` (`00-<traceId>-<spanId>-01`) for correlation with `wingman.runs` and audit logs.

## Prometheus Metrics (`NFR-03`)
- `MetricsRegistry` exposes Prometheus text-format exposition (`# HELP`, `# TYPE`, counters, gauges, histograms):
  - `wingman_runs_total`
  - `wingman_cached_plan_duration_ms`
  - `wingman_process_resident_memory_bytes`

## Load Target & Memory Footprint (`NFR-04, NFR-05, NFR-15`)
- k6 reference workload: `bench/load/k6-100-sessions.js` (`vus: 100`, `duration: 60s`, `p(95) < 500 ms`, `< 1%` errors).
- Reference-node RSS memory budget: `<= 4 GB` (`4,294,967,296` bytes), verified under 100 concurrent simulated sessions in `packages/shared/test/observability.test.ts`.
