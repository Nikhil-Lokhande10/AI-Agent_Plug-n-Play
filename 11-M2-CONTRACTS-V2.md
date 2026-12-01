# 11 — Milestone 2 contracts (v2)

This file changes or extends the Milestone 1 contracts in `01-ARCHITECTURE-AND-CONTRACTS.md`. Anything not mentioned here stays as in 01. Section references like "01 §9" point to the Milestone 1 file.

---

## 1. What changes, at a glance

| Area | Milestone 1 | Milestone 2 |
|---|---|---|
| Semantic layer | One schema, one tenancy style, timestamptz/date time columns, single-column keys, single join path | Schema v2: role entities, composite keys, base filters, value labels, verified-unique joins, six time-column types, item status, fiscal calendar (§2) |
| Calendar | IST, Monday weeks, calendar periods | Any IANA zone (with DST), any week start, fiscal year with labels, locale-aware numbers and date order (§3) |
| Tenancy | Shared database + RLS, UUID keys | `single` or `shared_rls`; uuid/text/bigint keys; global (shared) tables; a data-source registry; tenant → source bindings (§4) |
| SQL generation | PostgreSQL strings inside the compiler | A `Dialect` interface (PostgreSQL implemented), with FILTER and CASE aggregate paths (§5) |
| Questions | Metrics × dimensions × filters × time × grain × order/limit | + compare-to (previous period, same period last year), fiscal tokens/grains, `is_null`/`is_not_null` (§6, §7) |
| Prompt | Whole catalog + hand-written few-shots | Retrieved catalog subset + synthesized per-tenant few-shots, built only from the layer (§7, §8) |
| Code | Some demo assumptions | Zero domain vocabulary, enforced by a test (§9) |
| Safety | Demo data | Confidential sources, remote-model guard, cost guard, report redaction (§10) |

## 2. Semantic layer schema v2

### 2.1 Full shape (TypeBox schema in `packages/semantic/src/schema-v2.ts`; YAML on disk)

```yaml
schemaVersion: 2
id: pagila                         # = the source id; [a-z0-9-]{2,40}
version: "2026-12-03.1"            # bump on every change; eval sets pin it
label: "DVD rental stores"         # shown in help; no domain words ever needed in code
description: "Rentals, payments, films, customers and stores of a DVD rental chain."
dialect: postgresql
status: approved                   # draft | approved   (whole-layer stamp, written by `layer approve`)
approvedBy: null                   # string, written by `layer approve`
approvedAt: null                   # ISO date-time, written by `layer approve`
contentHash: null                  # sha256 of the canonical layer without these four stamp fields; written by `layer approve`

calendar:
  timezone: America/New_York       # any IANA zone; required, no default
  weekStart: sunday                # monday | tuesday | … | sunday; required
  fiscalYearStartMonth: 7          # 1..12; required (1 = calendar year)
  fiscalYearLabel: end_year        # start_end ("FY 2026–27") | end_year ("FY 2027"); default start_end

tenancy:
  mode: single                     # single | shared_rls
  # for shared_rls only:
  # setting: app.tenant            # custom GUC name, [a-z_]+\.[a-z_]+
  # keyType: uuid                  # uuid | text | bigint

entities:
  payments:
    table: { schema: public, name: payment }   # table, partitioned table or view
    alias: pay                     # unique across the layer, [a-z][a-z0-9_]{0,15}
    label: "Payment"
    description: "One customer payment for a rental."
    primaryKey: [payment_id, payment_date]      # one or more columns
    tenantScope: null              # shared_rls only: tenant | global
    tenantColumn: null             # required when tenantScope = tenant
    baseFilters: []                # always-applied predicates, e.g. [{ column: deleted_at, op: is_null }]
    time: { column: payment_date, type: timestamptz }   # or { via: <entity> } or null
    status: approved               # draft | approved
  customer_address:                # a ROLE ENTITY: a second entity over the same table
    table: { schema: public, name: address }
    alias: cadr
    # …

joins:
  - name: payment_customer         # unique, [a-z][a-z0-9_]{0,40}
    from: payments
    to: customers
    on: [{ fromColumn: customer_id, toColumn: customer_id }]   # one or more column pairs
    kind: many_to_one              # many_to_one | one_to_one
    nullable: false                # true → LEFT JOIN; false → INNER JOIN
    verifyUnique: false            # true when the `to` columns are unique in practice but not by constraint (§2.4)
    status: approved

metrics:
  revenue:
    type: aggregate                # aggregate | ratio  (as 01 §6)
    entity: payments
    agg: sum                       # count | count_distinct | sum | avg | min | max
    expr: { column: amount }       # null allowed only for count → count(*)
    filters: []
    scale: null                    # { divideBy: n } | { multiplyBy: n }
    label: "Revenue"
    description: "Total amount paid by customers."
    synonyms: ["sales", "takings", "income", "money made"]
    unit: "$"
    decimals: 2
    timeBased: true
    status: approved

dimensions:
  customer_active:
    entity: customers
    column: active
    dataType: integer              # string | integer | boolean | date
    label: "Customer status"
    description: "Whether the customer account is active."
    synonyms: ["active customers", "inactive customers"]
    sensitive: false
    maxValuesInPrompt: 50
    phrase: "for {value} customers"
    valueLabels: { "1": "Active", "0": "Inactive" }   # optional: raw value (as string) → display label
    nullLabel: "(none)"            # optional, default "(none)"
    status: approved
  customer_name:                   # a MULTI-COLUMN dimension: `columns` + `separator` instead of `column`
    entity: customers
    columns: [first_name, last_name]
    separator: " "                 # bound as a parameter: concat_ws($n::text, c1, c2)
    dataType: string
    label: "Customer"
    sensitive: true
    maxValuesInPrompt: 0
    phrase: "for {value}"
    status: approved

examples:                          # ≥ 3 required for approval; used by help and the playground
  - "Revenue by store last month"
  - "How many rentals were not returned this year?"
  - "Revenue this quarter compared with last quarter"
```

### 2.2 Load rules (all reported together, as in Milestone 1)

Keep every 01 §6.2 rule, adapted to the v2 shape, and add these:

| Code | Rule |
|---|---|
| `SCHEMA_VERSION` | `schemaVersion` must be 2. A v1 file gives this error and tells the user to run `wingman layer migrate` |
| `ALIAS_DUPLICATE` | Entity aliases are unique; names are unique across entities, joins, metrics and dimensions *within their own kind* |
| `TABLE_REUSED_WITHOUT_ROLE` | Two entities over the same table are allowed (role entities) only if each is reached by a different join |
| `JOIN_COLUMNS` | `on` columns exist; types are comparable (same type or both integer-family or both text-family) |
| `JOIN_KIND` | `many_to_one`/`one_to_one` needs the `to` columns to be a primary key or unique constraint (from the live catalog), **or** `verifyUnique: true` |
| `AMBIGUOUS_JOIN_PATH` | Unchanged. The message now says: "create a role entity over <table> for each path" |
| `TIME_TYPE` | The time column's SQL type matches `time.type` (§6.1 table) |
| `COUNT_COMPOSITE` | `count_distinct` on an entity whose primary key is composite, with `expr` null, is an error |
| `BASE_FILTER` | `baseFilters` columns exist; op ∈ eq, in, not_in, is_null, is_not_null; values match the column type |
| `VALUE_LABELS` | Keys parse as the dimension's `dataType`; labels are unique (case-insensitive) within the dimension |
| `TENANCY` | `shared_rls` needs `setting` and `keyType`, and every entity needs `tenantScope`; `tenantScope: tenant` needs `tenantColumn` of a type compatible with `keyType`. In `single` mode, `tenantScope`/`tenantColumn` must be null |
| `GLOBAL_JOIN` | A `global` entity may be joined *to* from tenant entities, never the other way round as the base entity of a tenant metric |
| `DRAFT_REFERENCE` | An approved item may not refer to a draft item (metric → entity, ratio → metrics, dimension → entity, join → entities) |
| `LAYER_NOT_APPROVED` | Outside dev mode, a layer with any `status: draft` item, or without `approvedAt`, refuses to load. In dev mode, draft items are skipped with one warning listing them |
| `EXAMPLES` | ≥ 3 `examples` for approval; each ≤ 200 chars |
| `DIMENSION_COLUMNS` | Exactly one of `column` or `columns` (2–4 text columns of the same entity, with `separator` ≤ 5 chars). `columns` dimensions are `string`, may not have `valueLabels`, and group and filter on the `concat_ws` expression |
| `UNSUPPORTED_TYPE` | Dimensions and metric exprs may not use array, json/jsonb, bytea, tsvector, geometry/geography, xml or composite types. These columns are simply left out; lint lists them as "not used" |

### 2.3 Role entities

A table reachable from a base entity by more than one path (e.g. `address` reached from `customer` and from `store`) is modelled as **one entity per role**: `customer_address` and `store_address`, both over `public.address`, each with its own alias, joined by its own named join. This keeps the Milestone 1 rule "exactly one path from base to any entity", so the compiler stays simple and every answer is unambiguous. Dimensions name the role: `customer_city`, `store_city`.

### 2.4 Verified-unique joins

Some joins are unique in practice but not by constraint. In Pagila, every film has one category, but `film_category`'s primary key is `(film_id, category_id)`. Such a join may be declared `verifyUnique: true`.

- `wingman layer lint` and `wingman source check` run, per bound tenant:

  ```sql
  SELECT 1 FROM <to> GROUP BY <to columns> HAVING count(*) > 1 LIMIT 1
  ```

  under the reader role, with the tenant set, in a read-only transaction, with the source's statement timeout.
- At core boot the same check runs once per (source, tenant). If it finds duplicates, or times out, the join is **disabled** for that tenant: every dimension and metric that needs it becomes unreachable. The core logs `JOIN_UNIQUENESS_VIOLATED` (join name only), `/health` reports `degraded`, and questions needing it are refused with a clear message.
- Never silently fan out. A sum over a fanned-out join is a wrong number.

### 2.5 Value labels

- Datasets keep **raw values**. The pack attaches `valueLabels` to the dataset column metadata, and the table block, answer templates and charts render labels. The grader therefore compares raw values (expected SQL stays plain).
- **The planner sees labels.** Allowed values in the prompt are labels (sorted by raw value). The planner may put a label or a raw value in a filter; validation maps labels to raw values: exact case-insensitive match first, then the Milestone 1 fuzzy rule (Damerau-Levenshtein ≤ 2) over labels. The compiled SQL binds the raw value with the dimension's cast.
- **Dimensions with value labels have a closed value set.** A filter value that matches no label and no raw key → clarification listing the labels.

### 2.6 `layer migrate` (v1 → v2)

`wingman layer migrate <in.yaml> <out.yaml>` is deterministic and writes `schemaVersion: 2`:

| v1 | v2 |
|---|---|
| `entities.x.schema` + `table` | `table: { schema, name }` |
| `primaryKey: id` | `primaryKey: [id]` |
| `tenant: { setting, type }` | `tenancy: { mode: shared_rls, setting, keyType: type }`; every entity gets `tenantScope: tenant` |
| `timezone`, `weekStart` | `calendar.timezone`, `calendar.weekStart`; `fiscalYearStartMonth: 1` unless `--fiscal-start <m>` |
| joins `fromColumn`/`toColumn` | `name: <from>_<to>`, `on: [{ fromColumn, toColumn }]`, `verifyUnique: false` |
| `time: { column, type }` | unchanged (`timestamptz` and `date` keep their names) |
| no `status` | `status: approved` on every item; top-level `status: draft` (a human runs `layer approve`) |
| no `examples` | `examples: []`; lint then requires ≥ 3 before approval |
| no `label`/`description` on entities | entity name title-cased as the label; empty description (lint warning) |

**Migrate `deploy/dev/semantic/demo-ops.yaml` with `--fiscal-start 4`** (Indian financial year), then:
- add `label`, `description` and 3 `examples`;
- approve it with `layer approve`.

The Milestone 1 scripted eval must stay at 100%.

## 3. Calendar and locale

### 3.1 Resolved ranges carry their kind

`resolveTimeRange()` (01 §8) now returns `{ from, toExclusive, label, kind }`, where `kind` is one of:

- `{ type: 'to_date', unit }`, for today, this_week, this_month, this_quarter, this_year, this_fiscal_quarter and this_fiscal_year;
- `{ type: 'whole', unit, count }`, for whole aligned periods: yesterday, last_week, last_month, last_quarter, last_year, the last fiscal tokens, absolute ranges that are exactly whole aligned months/quarters/years, and `last_n_months` if 01 §8.2 defines it as whole months (keep 01's definition; just tag it correctly);
- `{ type: 'days', count }`, for everything else.

All arithmetic uses Temporal `PlainDate` in the layer time zone. Instants for bounds come from `PlainDate.toZonedDateTime({ timeZone, plainTime: '00:00' })` with `disambiguation: 'compatible'`, so DST gaps move forward.

### 3.2 Week start

- `this_week` and `last_week` start on `calendar.weekStart`.
- Week grain truncation (§6.3) uses an offset of `o = (8 − isoDayNumber(weekStart)) mod 7`, where Monday = 1 … Sunday = 7. So Monday → 0, Sunday → 1, Saturday → 2.

### 3.3 Fiscal tokens and grains

With start month `s`:
- a fiscal year runs from `s`/1 to the day before `s`/1 of the next year;
- fiscal quarters are 3-month blocks from `s`.

**New tokens:** `this_fiscal_quarter`, `last_fiscal_quarter`, `this_fiscal_year`, `last_fiscal_year`.

**New grains:** `fiscal_quarter`, `fiscal_year`.

With `s = 1`, the fiscal values equal the calendar ones, but their labels still say "FY".

**Labels.** A fiscal year is named by the calendar year it starts in (Y) and the year it ends in (Y+1, or Y itself when s = 1):
- `start_end` → `FY 2026–27` (two-digit end; en dash). When s = 1: `FY 2026`.
- `end_year` → `FY 2027`.
- Quarter: `Q3 FY 2026–27`.
- To-date ranges append ` (to date)`.

### 3.4 Required test rows (add to the date-resolver table tests)

**Clock `2026-11-15T10:00:00+05:30`, Asia/Kolkata, Monday weeks, s = 4, start_end:**

| Token | from | toExclusive | label |
|---|---|---|---|
| this_fiscal_year | 2026-04-01 | 2026-11-16 | FY 2026–27 (to date) |
| last_fiscal_year | 2025-04-01 | 2026-04-01 | FY 2025–26 |
| this_fiscal_quarter | 2026-10-01 | 2026-11-16 | Q3 FY 2026–27 (to date) |
| last_fiscal_quarter | 2026-07-01 | 2026-10-01 | Q2 FY 2026–27 |

**Clock `2026-03-10T09:00:00-04:00`, America/New_York (DST began 2026-03-08), Sunday weeks, s = 7, end_year:**

| Token | from | toExclusive | label / check |
|---|---|---|---|
| this_week | 2026-03-08 | 2026-03-11 | — |
| last_week | 2026-03-01 | 2026-03-08 | — |
| this_fiscal_year | 2025-07-01 | 2026-03-11 | FY 2026 (to date) |
| last_fiscal_quarter | 2025-10-01 | 2026-01-01 | Q2 FY 2026 |
| yesterday | 2026-03-09 | 2026-03-10 | the instant of `from` is 2026-03-09T00:00-04:00 (EDT) |
| this_week | — | — | `from` is 2026-03-08T00:00-05:00 (EST) and `toExclusive` is 2026-03-11T00:00-04:00 (EDT): **one range, two offsets** |

**Same clock, s = 1:** this_fiscal_year = [2026-01-01, 2026-03-11), label `FY 2026 (to date)`.

### 3.5 Previous period and same period last year (for compare, §6.5)

`previousPeriod(range)`:

1. `to_date` with unit U:
   - `prev.from` = start of the U before `range.from`;
   - `prev.toExclusive` = `min(prev.from + days(range), range.from)`.
2. `whole` with unit U and count n: shift both bounds back by n × U. Quarters count as 3 months and fiscal units as their calendar equivalents.
3. `days` with count n: shift both bounds back by n days.

`samePeriodLastYear(range)`: subtract one year from both bounds with `PlainDate.subtract({ years: 1 })` (Feb 29 → Feb 28).

**Test rows (clock 2026-11-15, Asia/Kolkata):**

| Current | Previous period | Same period last year |
|---|---|---|
| this_month [11-01, 11-16) | [10-01, 10-16) | [2025-11-01, 2025-11-16) |
| last_month [10-01, 11-01) | [09-01, 10-01) | [2025-10-01, 2025-11-01) |
| this_quarter [10-01, 11-16) | [07-01, 08-16) | [2025-10-01, 2025-11-16) |
| this_week [11-09, 11-16) | [11-02, 11-09) | [2025-11-09, 2025-11-16) |
| last_n_days 30 [10-17, 11-16) | [09-17, 10-17) | [2025-10-17, 2025-11-16) |
| absolute 2026-10-05..2026-10-11 | [09-28, 10-05) | [2025-10-05, 2025-10-12) |
| absolute 2026-01-01..2026-03-31 | [2025-10-01, 2026-01-01) | [2025-01-01, 2025-04-01) |
| this_year [01-01, 11-16) | [2025-01-01, 2025-11-16) | same as previous |

**Plus:**
- today on 2024-03-31 with this_month → previous [2024-02-01, 2024-03-01), clamped by the `min`;
- today on 2024-02-29 with same period last year → [2023-02-28, 2023-03-01).

### 3.6 Locale

- **Locale is per tenant** (`tenants.yaml`, §4.3), required, no default (e.g. `en-IN`, `en-US`, `en-GB`).
- **Numbers:** `Intl.NumberFormat(locale, { minimumFractionDigits: d, maximumFractionDigits: d })`. en-IN gives `1,23,456.7`; en-US gives `123,456.7`.
- **Dates:** keep Milestone 1's fixed English month map. Date order: `mdy` for `en-US`, else `dmy`.

  | Order | Single day | Same-year range | Cross-year range |
  |---|---|---|---|
  | dmy | `15 Nov 2026` | `1 Oct–15 Nov 2026` | `1 Dec 2025–15 Jan 2026` |
  | mdy | `Nov 15, 2026` | `Oct 1–Nov 15, 2026` | `Dec 1, 2025–Jan 15, 2026` |

  Weeks: `Week of 9 Nov 2026` / `Week of Nov 9, 2026`. Months: `Nov 2026`. Quarters: `Q4 2026`.
- **Units** come only from metric `unit`. A currency symbol is just a unit string (`₹`, `$`, `€`). Prefix symbols `₹ $ € £ ¥`; suffix everything else with a space (`12.5 h`, `3.4 ha`, `12 L/ha`). Percent: no space (`4.2%`).

## 4. Tenancy, data sources and bindings

### 4.1 Modes

- **`single`:** the database belongs to one customer. Isolation = one source per customer, bound to exactly one core tenant. The broker sets no tenant setting. The reader role must still be read-only and non-privileged, but RLS is not required.
- **`shared_rls`:** one database holds many customers' rows. This is Milestone 1's model, generalised:
  - key types uuid/text/bigint;
  - the RLS policy pattern `tenant_col = NULLIF(current_setting('<setting>', true), '')::<keyType>`;
  - global tables allowed (`tenantScope: global`, no RLS required).
  - The broker runs `set_config($setting, $key, true)` exactly as 01 §10.2, with the setting name taken from the layer and validated against `^[a-z_]+\.[a-z_]+$` at load.

### 4.2 Source config (`deploy/<env>/sources/<id>.yaml`; confidential ones under `deploy/<env>/local/`, git-ignored)

```yaml
id: pagila
name: "Pagila sample (DVD rental)"
dialect: postgresql
connection: { urlEnv: WINGMAN_SRC_PAGILA_URL }   # reader-role URL; the URL itself is never in a file in git
semanticLayer: deploy/dev/semantic/pagila.yaml
fewshot: null                                    # optional curated few-shot file (§7.4)
confidential: false                              # true for any real customer data (§10)
trial: false                                     # true only for local copies of dumps (CLAUDE.md rule 13)
allowRemoteModels: false                         # §10.2
limits: { statementTimeoutMs: 8000, rowCap: 1000, maxCost: null }   # §10.3
retrieval: { maxMetrics: 15, maxDimensions: 15, fullCatalogBelow: 40 }   # §8
```

- **One pg pool per source**, created lazily, with `max` from `WINGMAN_SOURCE_POOL_MAX` (default 5).
- **`SOURCE_UNAVAILABLE`** (a new problem code, 503) when the pool can't connect. `/health` lists each source with `ok | degraded | down` and the layer version.
- **The allowed-values cache key** becomes `(sourceId, tenantKey ?? '-', dimension)`.

### 4.3 Tenant bindings (`deploy/<env>/tenants.yaml`; confidential bindings in `deploy/<env>/local/tenants.yaml`, merged at load)

```yaml
tenants:
  - { slug: krishi,   id: 0b7f1a2e-0001-4000-8000-000000000001, name: "Krishi Drone Services", source: demo-ops, dataTenantKey: "0b7f1a2e-0001-4000-8000-000000000001", locale: en-IN }
  - { slug: sahyadri, id: 0b7f1a2e-0002-4000-8000-000000000002, name: "Sahyadri Aerial",       source: demo-ops, dataTenantKey: "0b7f1a2e-0002-4000-8000-000000000002", locale: en-IN }
  - { slug: vidarbha, id: 0b7f1a2e-0003-4000-8000-000000000003, name: "Vidarbha AgriTech",     source: demo-ops, dataTenantKey: "0b7f1a2e-0003-4000-8000-000000000003", locale: en-IN }
  - { slug: rentco,   id: <uuidv7 fixed in file>,               name: "RentCo",                source: pagila,   dataTenantKey: null,                                   locale: en-US }
```

**Binding rules** (config validation, `TENANCY_BINDING_INVALID`):
- slugs and ids are unique;
- the source exists;
- `shared_rls` → `dataTenantKey` is non-null and parses as `keyType`;
- `single` → `dataTenantKey` is null, and **no other tenant is bound to that source**;
- `locale` is a valid BCP-47 tag supported by `Intl`.

In dev mode, the core upserts these tenants at boot (replacing Milestone 1's hard-coded upsert).

**Every conversation belongs to a tenant, so it reaches exactly one source.** Provenance blocks and audit entries add `sourceId`, `layerId` and `layerVersion`.

### 4.4 Reader-role check v2 (`checkReaderRole(source, layer)`)

Keep every 01 §10.3 check. Add these, evaluated only for tables and views the layer uses:

| Code | Condition (PostgreSQL) |
|---|---|
| `RLS_MISSING` | `shared_rls` and a `tenant` entity on relkind `r`/`p` without `relrowsecurity` **and** `relforcerowsecurity` |
| `VIEW_BYPASSES_RLS` | `shared_rls` and a `tenant` entity on a view (relkind `v`) whose `reloptions` lacks `security_invoker=true` (or `on`/`1`) |
| `MATVIEW_TENANT_DATA` | `shared_rls` and a `tenant` entity on a materialized view (relkind `m`). Materialized views can't carry RLS |
| `PARTITION_EXPOSED` | `shared_rls` and a partition of a `tenant` partitioned table on which the reader has SELECT while the partition lacks forced RLS. Querying a partition directly uses the partition's own policies, not the parent's |
| `UNSUPPORTED_RELATION` | Foreign tables (`f`) and other relkinds |
| `GLOBAL_TABLE_UNDECLARED` | `shared_rls` and a table without RLS that the layer uses but that isn't marked `global` |
| (warning) `GUARD_POLICY_MISSING` | `shared_rls` and a `tenant` table without a RESTRICTIVE SELECT policy that applies to the reader (12 §2.8). Customers may enforce isolation another way, so this is a warning, but isolation tests must still pass |
| (warning) `EXTRA_GRANTS` | The reader can SELECT tables the layer doesn't use. Report them in `source check`; don't block |

In `single` mode, the RLS rows are skipped. The privilege and dangerous-membership checks remain.

## 5. Dialect interface (`packages/semantic/src/dialect/`)

```ts
export interface Dialect {
  readonly id: 'postgresql';
  readonly capabilities: {
    aggregateFilter: boolean;        // FILTER (WHERE …) supported
    rowLevelSecurity: boolean;
    transactionReadOnly: boolean;
    explainJson: boolean;
  };
  ident(name: string): string;                          // quoted identifier; rejects names failing the layer identifier regex
  table(schema: string | null, name: string): string;
  param(index: number, cast: Cast): string;             // "$3::timestamptz"
  localTime(col: string, t: TimeColumnType, tzParam: string): string;      // §6.1
  rangeBound(t: TimeColumnType, instantOrDate: ResolvedBound): BoundValue; // value + cast for a param
  truncate(grain: Grain, localExpr: string, cal: CalendarSpec): string;    // §6.3, returns a date-typed expression
  aggregate(agg: Agg, expr: string | null, condition: string | null, distinct: boolean): string; // §6.4
  safeDivide(num: string, den: string, multiplyBy: number): string;        // "(num) * k / NULLIF(den, 0)"
  limit(param: string): string;
  // broker side
  beginReadOnly(): string;                                // "BEGIN TRANSACTION READ ONLY"
  setTenant(settingParam: string, keyParam: string): string;
  statementTimeout(msParam: string): string;
  explain(sql: string): string;                           // "EXPLAIN (FORMAT JSON) " + sql
  catalogQueries: CatalogQueries;                         // introspection (12 §2.2)
  roleCheckQueries: RoleCheckQueries;
}
```

- **Move every PostgreSQL-specific string** out of the compiler, broker, catalog reader and role check into `PostgresDialect`. The compiler takes a `Dialect`.
- **The `aggregateFilter: false` path must exist and be tested** (§6.4), because MySQL and SQL Server lack `FILTER`. Test both paths against PostgreSQL (§11.2).
- **ADR-116 records the MySQL position.** MySQL has no RLS, and views can't read session variables. `shared_rls` therefore can't be offered on MySQL with the same guarantee. Options: `single` mode only; or per-tenant views + per-tenant DB users; or compiler-only predicates (weaker; must be labelled as such). Recommend `single` mode first.

## 6. Compiler v2

Keep 01 §9 (column order, WHERE vs FILTER placement, ORDER BY tie-breakers, `LIMIT $n::int`, params everywhere), plus the following.

### 6.1 Time-column types

| `time.type` | SQL column type | Range predicate (sargable; bounds as params) | `localTime` expression |
|---|---|---|---|
| `timestamptz` | timestamptz | `col >= $a::timestamptz AND col < $b::timestamptz` (ISO instants with offset) | `(col AT TIME ZONE $tz::text)` |
| `timestamp_local` | timestamp | `col >= $a::timestamp AND col < $b::timestamp` (local wall time `YYYY-MM-DD HH:MM:SS`) | `col` |
| `timestamp_utc` | timestamp | same, bounds = UTC wall time of the local-midnight instants | `((col AT TIME ZONE 'UTC') AT TIME ZONE $tz::text)` |
| `date` | date | `col >= $a::date AND col < $b::date` | `col::timestamp` |
| `epoch_s` | bigint/integer | `col >= $a::bigint AND col < $b::bigint` (epoch seconds) | `(to_timestamp(col) AT TIME ZONE $tz::text)` |
| `epoch_ms` | bigint | same, milliseconds | `(to_timestamp(col / 1000.0) AT TIME ZONE $tz::text)` |

Never wrap the column in a function in WHERE; only bounds change. `'UTC'` is the one literal allowed here; it is fixed in the dialect, not taken from input.

### 6.2 Joins, keys and base filters

- **Join conditions:** `ON a.c1 = b.c1 AND a.c2 = b.c2` (composite). `nullable: true` → `LEFT JOIN`.
- **Base filters** of every entity in the query (base and joined) go into the WHERE clause. They're ANDed, use params for values, and come before request filters. `is_null` → `col IS NULL`; `is_not_null` → `col IS NOT NULL`.

  Lint warns: "a base filter on a joined, non-nullable entity drops base rows whose referenced row is filtered". That is correct behaviour; it's just stated.
- **count with `expr: null`** → `count(*)`, or under a condition `count(*) FILTER (WHERE c)` / `count(CASE WHEN c THEN 1 END)`.

### 6.3 Grain truncation (`truncate`, PostgreSQL)

`L` is the `localTime` expression.

| Grain | Expression |
|---|---|
| day | `date_trunc('day', L)::date` |
| week, offset o = 0 | `date_trunc('week', L)::date` |
| week, o > 0 | `(date_trunc('week', L + interval 'o days') - interval 'o days')::date` |
| month / quarter / year | `date_trunc('<g>', L)::date` |
| fiscal_quarter, k = s − 1 > 0 | `(date_trunc('quarter', L - interval 'k months') + interval 'k months')::date` |
| fiscal_year, k > 0 | `(date_trunc('year', L - interval 'k months') + interval 'k months')::date` |
| fiscal_*, k = 0 | same as quarter / year |

The interval strings come from **fixed lookup tables** keyed by the validated enum (7 week offsets, 12 month offsets), never from input text. Period labels are made in TypeScript from the returned date (§3.3, §3.6).

### 6.4 Conditional aggregates

| agg | `aggregateFilter: true` | `aggregateFilter: false` |
|---|---|---|
| count(*) | `count(*) FILTER (WHERE c)` | `count(CASE WHEN c THEN 1 END)` |
| count(x) | `count(x) FILTER (WHERE c)` | `count(CASE WHEN c THEN x END)` |
| count_distinct(x) | `count(DISTINCT x) FILTER (WHERE c)` | `count(DISTINCT CASE WHEN c THEN x END)` |
| sum / avg / min / max (x) | `sum(x) FILTER (WHERE c)` | `sum(CASE WHEN c THEN x END)` |

### 6.5 Compare-to

Request field `compare: null | { type: 'previous_period' | 'same_period_last_year' }`.

**Validity** (otherwise repair, then refuse):
- `timeRange` is non-null;
- every metric is time-based;
- `timeGrain` is null.

**SQL.** Current window C = [c1, c2), previous window P = [p1, p2). The time predicate in WHERE becomes `((t >= c1 AND t < c2) OR (t >= p1 AND t < p2))`. Each metric m yields two aggregates: m's own condition AND the window. The compiler wraps the query to add the change column:

```sql
SELECT <dims>, cur_m, prev_m, (cur_m - prev_m) * 100.0 / NULLIF(prev_m, 0) AS chg_m
FROM ( SELECT <dims>, <agg m in C> AS cur_m, <agg m in P> AS prev_m
       FROM … WHERE <base filters> AND <request filters> AND <window OR>
       GROUP BY <dims> ) q
ORDER BY …
```

- **Column order:** dimensions, then for each metric in request order: `m`, `m__previous`, `m__change`.
- **What `m__change` means:**
  - aggregate metrics: percent change, `(cur − prev) × 100 / NULLIF(prev, 0)`;
  - ratio metrics: difference in points, `cur − prev`;
  - the dataset column metadata says which (`changeKind: 'percent' | 'points'`).
- **Ordering:** if `orderBy` is the metric, order by `cur_m`.
- **Answer template:** "Revenue in Jul 2022: $12,345.67, up 4.2% from $11,848.05 in Jun 2022." (illustrative numbers)
  - `prev` = 0 and `cur` > 0 → "up from 0 in <label>" (no percentage);
  - `prev` null (no rows) → "no data for <label>";
  - a change between −0.05 and 0.05 → "about the same as".
- **KPI block** gains an optional `delta: { previous, change, changeKind, previousLabel }`.
- **Chart rule:** compare with ≤ 12 groups → grouped bar chart (current vs previous); no dimensions → KPI only.

### 6.6 Snapshot tests to add (keep all 15 from 01 §9.4)

20 new snapshots:

| # | Case |
|---|---|
| 1–6 | each time type with a month grain, in a non-IST zone |
| 7–8 | week grain with Sunday start and with Saturday start |
| 9–10 | fiscal_quarter and fiscal_year with s = 4 |
| 11 | role-entity path (two role entities over the same table in one layer; the query uses one) |
| 12 | composite-key join |
| 13 | verified-unique join |
| 14 | base filter on a joined entity |
| 15 | `is_null` filter |
| 16 | value-label filter (label in, raw value bound) |
| 17 | compare previous_period, no dimensions |
| 18 | compare with a dimension and top-N |
| 19 | compare on a ratio metric |
| 20 | the CASE path of #18 |

**Property test (500 random requests, now including compare, fiscal and the time types):**
- the parameter count equals the number of placeholders;
- no `;`, `--` or `/*` appears;
- every identifier comes from the layer.

## 7. Planner v2 (sql pack)

### 7.1 Schema changes (flat, all fields required and nullable; OpenAI strict mode compatible)

In the planner output schema (01 §7):
- `query.timeRange.token` enum += `this_fiscal_quarter`, `last_fiscal_quarter`, `this_fiscal_year`, `last_fiscal_year`.
- `query.timeGrain` enum: `day`, `week`, `month`, `quarter`, `year`, `fiscal_quarter`, `fiscal_year` (or null).
- `query.filters[].op` enum += `is_null`, `is_not_null`. For these, `values` must be `[]`.
- New required property `query.compare`:

```json
"compare": { "anyOf": [ { "type": "null" },
  { "type": "object", "additionalProperties": false, "required": ["type"],
    "properties": { "type": { "enum": ["previous_period", "same_period_last_year"] } } } ] }
```

Update `padQuery`/`padOutput`, the scripted provider keys and every golden `expected.request` (padding fills `compare: null`).

### 7.2 Prompt structure (in this order, so the stable prefix comes first)

1. **Generic system text.** No domain words. Keep the 01 §12 rules, plus:
   - compare rules;
   - fiscal tokens ("this financial year", "FY", "fiscal quarter" → fiscal tokens);
   - the unknown-value rule: "if the user names a value you don't see in the listed values, still put their words in the filter; the system checks it". Keep it if Milestone 1 already added it.
2. **Context:** today's date in the layer zone with its weekday; which day weeks start on; "The fiscal year starts in <Month name>"; the layer label and description.
3. **Few-shots** (§7.4), stable per tenant.
4. **Catalog subset** (§8). The format is 01 §12.2's, plus:
   - for value-labelled dimensions, the labels;
   - for sensitive dimensions: `(sensitive: values are not shown; use the user's words)`;
   - for open dimensions over `maxValuesInPrompt`: `(many values; use the user's words)`.
5. **Previous request** (canonical JSON, as in Milestone 1).
6. **The question.**

Record `prompt_eval_count` (or the provider's equivalent) per call in the run row as `promptTokens`. Eval reports show its p50/p95.

### 7.3 Validation additions (sql pack `validate()`)

- compare validity (§6.5);
- `is_null`/`is_not_null` with non-empty `values` → repair;
- value labels (§2.5);
- metrics or dimensions made unreachable by a disabled verified-unique join (§2.4) → refuse, with "This needs <dimension label>, which is unavailable right now";
- fiscal tokens are always valid (s = 1 included).

### 7.4 Few-shot synthesis (`packages/semantic/src/fewshot/`, also `wingman fewshot synth`)

Few-shots are built **per (layer version, tenant)** at core boot and cached:
1. Curated ones from the source's `fewshot` file come first. Their values must be fictional or global; the loader rejects any value found in a tenant's allowed values of another tenant (the Milestone 1 late finding, generalised).
2. Synthesized ones fill the list up to 8.

**Templates** (English; the metric and dimension text is the item's label, lower-cased except proper nouns):

| # | Question template | Output |
|---|---|---|
| S1 | `{metric} last month` | metrics [m], last_month |
| S2 | `{metric} by {dimension} this year` | [m], dims [d], this_year |
| S3 | `Which 3 {dimension} values had the highest {metric} in the last 30 days?` | [m], [d], last_n_days 30, orderBy m desc, limit 3 |
| S4 | `{metric} per month this year` | [m], grain month, this_year |
| S5 | `{metric} for {value} last quarter` | [m], filter d eq [value], last_quarter |
| S6 | `{metric} this month compared with last month` | [m], this_month, compare previous_period |
| S7 | `What will the weather be tomorrow?` | cannot_answer, reason "That isn't in this data. I can answer questions about {entity labels of the first 3 metrics' entities}." |
| S8 | `How much did we do last week?` | clarify, options = labels of the first 3 time-based metrics in layer order |

**Deterministic choice:**
- m cycles through approved time-based metrics in layer order;
- d is the first reachable, non-sensitive dimension of m's entity (layer order) that has ≤ `maxValuesInPrompt` values;
- **value** = the asking tenant's own first allowed value of d (sorted). If none exists, skip S5.

Values come only from the asking tenant, so nothing crosses tenants.

**Tests:**
- every synthesized `query` passes validation and compiles;
- no synthesized question has similarity ≥ 0.8 with any graded question of that source (the eval preflight check, per tenant);
- the output is stable across runs.

### 7.5 Full-catalog retry

If the catalog subset was truncated and the planner answers `cannot_answer`, retry **once** with the full catalog. This counts toward the 3-call limit of 01 §13. Record `retrievalRetry: true` in the run row. Report its frequency in evals.

## 8. Catalog retrieval (`packages/semantic/src/retrieval/`)

### 8.1 When

If (approved metrics + approved dimensions) ≤ `retrieval.fullCatalogBelow`, send everything (the demo layer stays as it is). Otherwise select the top `maxMetrics` metrics and top `maxDimensions` dimensions.

### 8.2 Scoring (deterministic, no model)

- **Normalisation:** lower-case; split on non-alphanumerics; drop a small fixed English stop-word list (≤ 60 words, in code); strip the suffixes `ies→y`, `es`, `s`, `ing`, `ed` when the remaining stem is ≥ 3 characters.
- **Item document:**
  - the name split on `_`;
  - the label;
  - the synonyms;
  - the description;
  - its entity's label;
  - for metrics, additionally the labels of dimensions reachable from it (weight 0.3).
- **Score** = BM25 (k1 = 1.2, b = 0.75) over item documents, plus:
  - +3.0 if any synonym or the label appears as a whole phrase in the normalised question;
  - for each question token with no exact match, the best character-trigram Jaccard ≥ 0.5 against item tokens adds 0.5 × that BM25 weight (typos such as "flite", "sugercane");
  - dimensions get +4.0 if the question contains one of the asking tenant's allowed values of that dimension (whole word, case-insensitive, Damerau-Levenshtein ≤ 1 for tokens ≥ 5 chars). Sensitive dimensions are matched the same way against the server-side value index, and the value never enters the prompt (01 rules plus Milestone 1 `promptSafe()`).
- **Always included, regardless of score:**
  - metrics and dimensions in the previous request;
  - every metric referenced by a selected ratio metric;
  - for each selected metric, its entity's first time dimension if it has one.
- **Ties** are broken by layer order.

### 8.3 Output

`{ metrics: string[], dimensions: string[], truncated: boolean }`. This goes into the provenance block and the audit entry.

### 8.4 Measurement

The eval reports **retrieval recall@K** per set: the share of in-scope items whose `expected.request` metrics and dimensions are all in the selection for the final question. **Target ≥ 98%.** Below that, fix synonyms/descriptions in the layer (data) or the scorer (code, with a test), and log it in `docs/evals/models.md`.

## 9. Domain-free core

`scripts/vocab-check.ts` (run in `pnpm test` through a Vitest wrapper):

- **Scope:** files under `apps/*/src`, `packages/*/src` (except `packages/demo`), `packs/*/src` and `packs/*/manifest*`, plus the playground HTML/JS.
- **Out of scope:** tests, fixtures, `evals/`, `deploy/`, `infrastructure/`, `docs/`.
- **Deny-list** (case-insensitive, whole word):

  > flight, flights, drone, drones, pilot, pilots, spray, sprayed, spraying, hectare, hectares, crop, crops, agri, agriculture, sortie, uav, mission, idms, aerogcs, bhumeet, krishi, sahyadri, vidarbha, nashik, pune, satara, nagpur, wardha, jalgaon, ahmednagar, maharashtra, ops.flights

  Plus these hard-coded defaults: `Asia/Kolkata`, `en-IN`, `INR`, `₹`, `lakh`. Time zone, locale and units come only from layer and tenant config.
- **Allowed:** the vendor namespace `pdrl` in pack ids (`pdrl.sql`) and the package scope.
- **Output:** file:line for every hit. Zero hits are required at STOP D.
- **Layer-driven pieces** that replace hard-coded ones:
  - the playground's example questions come from `layer.examples`;
  - the help answer (01 §12) is built from the layer `label`, `description`, metric labels and `examples`;
  - the playground's tenant picker lists the tenants from `tenants.yaml`.

## 10. Real-data safety

### 10.1 Confidential sources (`confidential: true`)

- Layer, few-shot file, eval sets, reports, profiles and intake answers live under git-ignored paths:
  - `deploy/<env>/local/`
  - `evals/local/<source>/`
  - `reports/local/<source>/`
  - `.wingman/<source>/`
  - `docs/trials/<id>/local/`
- **`scripts/check-confidential.ts`** runs in `pnpm test`. It fails if any tracked file:
  - is larger than 5 MB;
  - has a dump-like extension (`.dump .backup .bak .sql.gz .tar .gz .zip .csv`, excluding a committed allow-list of fixture files);
  - matches a confidential source's id inside a non-ignored path;
  - is a `deploy/*/sources/*.yaml` with `confidential: true` outside `local/`.
- **Committed artefacts about a confidential source** are limited to numbers in `docs/evals/models.md`, under a neutral id (`pdrl-trial-1`), and `docs/trials/<id>/report.md`. The report must contain no table, column, customer or value names; it uses counts and categories.

### 10.2 Remote-model guard

- **A provider base URL is local** if its host is loopback, an RFC 1918 private address, link-local, `host.docker.internal`, ends in `.local` or `.internal`, or is listed in `WINGMAN_LOCAL_MODEL_HOSTS`. Anything else is remote.
- If any tenant's source has `allowRemoteModels: false` and the configured provider is remote, **startup fails** with `REMOTE_MODEL_FORBIDDEN` (config validation). The runtime check also runs before each model call (defence in depth).
- `wingman layer draft --label-with <provider>` applies the same guard. For confidential sources it requires a local provider even though it sends metadata only, because table and column names can be confidential too.

### 10.3 Cost guard

- If `limits.maxCost` is set, the broker runs `EXPLAIN (FORMAT JSON) <sql>` **with the same params, inside the same read-only, tenant-scoped transaction**, before executing.
- If parameters aren't accepted by EXPLAIN in your driver path, use `EXPLAIN (GENERIC_PLAN, FORMAT JSON)` (PostgreSQL 16+) and record which in ADR-122.
- Read `Plan["Total Cost"]`. If it exceeds `maxCost`, return `QUERY_TOO_EXPENSIVE` (422): "This question would read too much data. Try a shorter period or add a filter." Always store the cost in the run row (`explainCost`).
- **Calibration** (12 §4.6): run the golden set, take the max cost of the expected-SQL plans, and set `maxCost = 10 ×` that value, rounded up. Write it into the trial source config and record it in the report.
- The statement timeout stays the last line of defence.

### 10.4 Report redaction

For a confidential source, eval reports go to `reports/local/<source>/`. The failure blocks show:
- question text;
- the request diff;
- outcome and problem code;
- compiled SQL **with `$n` placeholders and param types only**;
- expected and actual row counts and column names;
- the number of differing cells.

They show **no cell values**. `models.md` gets numbers only.

## 11. Tests to add (in addition to all Milestone 1 tests)

### 11.1 Unit

| Area | Cases |
|---|---|
| Schema v2 loader | Each §2.2 code from a fixture; the migrated demo layer loads; role entities resolve paths; `DRAFT_REFERENCE`; dev-mode skipping of draft items |
| `layer migrate` | The demo v1 → v2 output matches a committed snapshot; idempotent on v2 input (error `SCHEMA_VERSION` explains) |
| Calendar | Every row of §3.4 and §3.5; labels for both orders and both fiscal styles; Feb 29 cases; a DST-gap day for a zone whose midnight is skipped (use `America/Havana` 2026-03-08 or another zone with a midnight transition; verify with Temporal and record which) |
| Locale | en-IN, en-US, en-GB numbers; currency prefix/suffix; percent |
| Compiler v2 | The 20 snapshots of §6.6; the property test |
| Planner schema v2 | Ajv accepts every padded golden request; strict-mode compatibility test (every property required, nullable) |
| Retrieval | Hand-made layer of 80 metrics/60 dimensions: 30 questions with expected selections; typo cases; value-hit boost; always-included rules; determinism |
| Few-shot synthesis | Validity, similarity rule, per-tenant values, S5 skip, curated-value rejection |
| Vocab check | A fixture tree with one hit per deny-list class fails with the right file:line; the real tree passes at STOP D |
| Config | Binding rules (§4.3); remote-host classification table (≥ 15 hosts); confidential path rules |

### 11.2 Integration (Testcontainers, `postgis/postgis:18-3.6` only where a test needs PostGIS, otherwise `postgres:18`)

- **Time types fixture.** A table with one column of each of the six types storing the same 200 instants, spread over 2026-02-20..2026-03-20 and 2026-10-20..2026-11-20 (both US DST changes). For zones America/New_York, Asia/Kolkata and UTC, and grains day/week(sunday)/month: the counts per period from the six columns are identical, and equal counts computed in TypeScript with Temporal.
- **CASE vs FILTER equivalence.** 300 random demo requests compiled with each path; results are equal row by row.
- **Week and fiscal truncation.** For every day of 2024–2026, the SQL truncation equals the TypeScript truncation for every week start and every s in 1..12 (one query per setting, using `generate_series`).
- **Role check v2.** Each §4.4 code from a throwaway database: view without `security_invoker`, materialized view, exposed partition, undeclared global, foreign table (skip if `postgres_fdw` is unavailable; record it).
- **Verified-unique join.** Passes on unique data; after inserting a duplicate, boot disables the join, `/health` is degraded and the question is refused.
- **Cost guard.** A query over a fixture with `maxCost` = 1 → `QUERY_TOO_EXPENSIVE`; with null → runs; the cost is stored in the run row.
- **Multi-source.** The demo source and a second tiny `single` source in two databases; tenants bound to each.

### 11.3 End to end (Fastify inject, scripted provider)

- A tenant on the single source gets its answers.
- The same question text asked by a demo tenant gets the demo answer.
- The provenance block shows the right `sourceId`/`layerVersion`.
- Health lists both sources.
- **Compare, through SSE:** KPI with `delta`; grouped bar for the dimension case.

### 11.4 Isolation additions (must pass 100%)

- A tenant bound to source A can never get rows, allowed values, few-shot values or clarification options from source B. Each surface is tested.
- A `single` source bound to two tenants → the config is refused.
- A `shared_rls` binding with a key of the wrong type → refused.
- Milestone 1 02 §7.3 items 1–9 re-run on the v2 layer.

### 11.5 SQL-safety additions

- Value labels: a label containing `'` and `--` (fixture) is bound as a parameter.
- `is_null` with values → repair.
- Compare with an injected type string → schema rejection.
- A role-entity alias with an invalid identifier fails load.

### 11.6 Leak additions

- `layer draft --label-with scripted` on the demo database: the recorded `calls[]` contain only identifiers, types, comments and FK lists. Neither sentinel appears; no profile number appears.
- Synthesized few-shots for krishi contain no sahyadri/vidarbha-only value (Satara, Pune, Nagpur, Wardha).
- A confidential-source eval report contains no cell values (scan the report for every value of a seeded sentinel column).

## 12. ADRs to write (Context, Decision, Alternatives, Consequences; ≤ 1 page each)

| ADR | Title |
|---|---|
| 114 | Semantic layer schema v2: role entities, composite keys, base filters, value labels, verified-unique joins, item status |
| 115 | Tenancy modes and data-source bindings; one source per tenant in Milestone 2, and the path to multi-source tenants |
| 116 | Dialect interface, and the position on MySQL and SQL Server (isolation trade-offs) |
| 117 | Deterministic lexical catalog retrieval with a full-catalog retry |
| 118 | Calendar, fiscal year and locale as layer/tenant configuration |
| 119 | Period comparison semantics (previous period, same period last year, to-date clamping, percent vs points) |
| 120 | Layer drafting from database metadata; model labelling limited to metadata |
| 121 | Sensitive-by-default column classification |
| 122 | Query cost guard (EXPLAIN-based) and its calibration |
| 123 | Confidential sources: storage, reports and model locality |
| 124 | Per-tenant synthesized few-shots |
