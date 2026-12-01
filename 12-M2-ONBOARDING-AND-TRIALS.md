# 12 — Milestone 2: onboarding toolkit and the two trials

This file covers:
- **§2** the toolkit that turns an unknown database into an approved semantic layer;
- **§3** the Pagila trial;
- **§4** the PDRL dump trial;
- **§5** the trial report format;
- **§6** the model comparison.

The toolkit lives in a new package, `packages/onboarding`, with CLI commands in `apps/cli`. It depends on `semantic` and `broker`, never on `core`.

---

## 1. The onboarding flow (what a PDRL engineer does for a new customer)

```text
source add ─▶ source check ─▶ (rls-script ─▶ DBA applies) ─▶ introspect ─▶ profile
   ─▶ layer draft [--label-with local model] ─▶ human review (YAML + review.md)
   ─▶ layer lint ─▶ layer approve ─▶ fewshot synth ─▶ eval template ─▶ staff fill questions.csv
   ─▶ eval import ─▶ expected SQL written by hand ─▶ eval (scripted must be 100%) ─▶ eval (real model)
   ─▶ go-live decision
```

Write this flow, with real commands and the time each step took in the trials, as `docs/guides/onboard-a-database.md`. That guide is a product deliverable: sales and delivery staff will quote "time to onboard" from it.

## 2. Onboarding toolkit

### 2.1 `wingman source add <id> --dialect postgresql --url-env <ENV> [--confidential] [--trial] [--tenancy single|shared_rls]`

- Writes the source config (11 §4.2) to `deploy/dev/sources/<id>.yaml`, or to `deploy/dev/local/sources/<id>.yaml` when `--confidential` is given.
- Never takes the URL itself as an argument; it reads it from the environment variable named.
- Then it runs `source check` (§2.8) in connection-only mode.

### 2.2 `wingman source introspect <id> [--include <glob>…] [--exclude <glob>…]`

**Output:** `.wingman/<id>/catalog.json` (git-ignored). **Metadata only.** It contains:

| Item | Details |
|---|---|
| Server | version |
| Database | `TimeZone` setting, installed extensions |
| Schemas | excluding `pg_*`, `information_schema` and extension-owned schemas such as `topology`/`tiger` |
| Relations | relkind, owner, `relrowsecurity`/`relforcerowsecurity`, `reloptions`, partition parent/children, comment, `reltuples` estimate |
| Columns | name, SQL type (with typmod), nullable, default expression, comment, enum labels for enum types |
| Constraints | primary keys, unique constraints, foreign keys (with column pairs) |
| Other | indexes (columns only), RLS policies (name and command only; **not** expressions), the reader's privileges per table |

**Default excludes** (overridable with `--include`):

| Pattern | Why |
|---|---|
| `*migration*`, `schema_version*`, `flyway_*`, `liquibase*`, `knex_*`, `__drizzle*`, `django_*`, `auth_*` (Django), `*_session*` | framework tables |
| `*_audit`, `*_log`, `*_logs`, `*_history` | usually not questions; listed as "excluded, may include" |
| partitions | their parent stands in for them |

Every exclusion is listed with its reason in the output.

### 2.3 `wingman source profile <id> [--tenant <slug>] [--sample 10000]`

**Output:** `.wingman/<id>/profile.json` (git-ignored). **Never sent to any model, never printed whole.** In `shared_rls` mode `--tenant` is required, and everything runs as the reader role with that tenant set, so the profile only sees that tenant's rows.

**Per table:**
- exact `count(*)` if `reltuples` < 5,000,000;
- otherwise the estimate, marked `estimated`.

**Per column:**

| Statistic | How |
|---|---|
| Null fraction | from `count(*) FILTER (WHERE c IS NULL)` on the table, or on the sample for big tables |
| Distinct count | exact `count(DISTINCT c)` when the table has ≤ 1,000,000 rows; otherwise on the sample, marked `sampled` |
| Min / max | numeric, date and timestamp columns only |
| Average text length | text columns |
| Pattern hit counts | text columns, on the sample (§2.5) |
| Epoch range check | bigint columns named like times |

- **The sample** is `SELECT … FROM (SELECT <cols> FROM t LIMIT $sample) s`. Not random, but deterministic and cheap; record that it isn't random.
- **Do not read `pg_stats.most_common_vals`** or any other value lists. PostgreSQL already hides `pg_stats` rows for tables with active RLS; don't work around that.
- **No values are ever stored in the profile**, only numbers.

### 2.4 `wingman layer draft <id> [--label-with <provider>] [--tenant-column <name>] [--out <file>]`

**Output:** a v2 layer with `status: draft` on every item:
- `deploy/dev/semantic/<id>.draft.yaml`, or
- `deploy/dev/local/semantic/<id>.draft.yaml` for confidential sources.

Each item carries an `evidence:` YAML comment (e.g. `# fk payment_customer_id_fkey; nulls 0%; distinct 599`). Items that need a human choice also get `# NEEDS DECISION: <question>`.

The deterministic rules, applied in order:

1. **Calendar.** `timezone` from the database's `TimeZone` setting, marked NEEDS DECISION ("which zone do your users think in?"). Week start `monday`, fiscal start `1`, both marked NEEDS DECISION.
2. **Tenancy.**
   - With `--tenant-column c`: every table that has column `c` gets `tenantScope: tenant`; tables without it get `global` (NEEDS DECISION for each global table, listed); key type from `c`'s SQL type.
   - Without the flag: guess `shared_rls` only if one column name appears in ≥ 60% of tables and is a foreign key to the same table in ≥ 60% of those. Otherwise `single`. Mark either way NEEDS DECISION.
   - Foreign keys to the tenant table are **not** joins.
3. **Entities.** One per included table or view. `alias` from the initials of the name, made unique. `label` from the name (§2.6 label rules). `description` from the table comment. `primaryKey` from the PK constraint; no PK → NEEDS DECISION, and the entity can only have `count(*)` metrics until one is chosen.
4. **Time column.**
   - **Candidates:** columns of type timestamptz, timestamp or date, plus bigint epoch candidates (named `*_at`, `*_time`, `*_ts`, `ts`, with a profile range in 1e9–2e9 for seconds or 1e12–2e12 for milliseconds).
   - **Ranking:** names containing occurred, start, started, began, performed, transaction, txn, order, ordered, payment, paid, rental, event, logged, recorded, flown, date; then `created_at`/`created`; **never** auto-pick `updated_at`, `modified*`, `last_update` or `deleted_at`. Ties go to the lowest null fraction.
   - **Decisions:** more than one plausible candidate → NEEDS DECISION listing them. No own candidate but a `many_to_one` join to an entity with one → `time: { via: <entity> }`, marked NEEDS DECISION.
   - **`timestamp` (without time zone) columns** are always NEEDS DECISION between `timestamp_utc` and `timestamp_local`. Evidence: the column default (`now()`/`CURRENT_TIMESTAMP` → stores the session time zone, usually the server's) and the server `TimeZone`.
5. **Joins.**
   - One per foreign key: `kind: many_to_one`, `nullable` from the FK columns' nullability, name `<from>_<to>` (suffixed with the column name if two FKs link the same pair), `verifyUnique: false`.
   - Run the path-ambiguity check. For every ambiguous (base, target) pair, add NEEDS DECISION on the joins involved, with the suggestion "create role entities". **Do not invent role entities automatically.**
6. **Sensitive and excluded columns.** Classify every column first (§2.5); excluded columns are never used below.
7. **Dimensions.** A column becomes a dimension candidate if it is not a key, foreign key, time candidate or excluded column, **and**:
   - it is text/varchar/char/enum/boolean with distinct ≤ 200; **or**
   - it is an integer with a code-like name (`status`, `type`, `kind`, `category`, `class`, `level`, `grade`, `code`, `flag`, `is_*`, `has_*`) and distinct ≤ 50 → `valueLabels: {}` with NEEDS DECISION ("what does each code mean?").

   Further rules:
   - Enum types get `valueLabels` from their enum labels (label = the enum label in Title Case).
   - `maxValuesInPrompt: 50`. Distinct 51–200 → still a dimension; the prompt says "many values".
   - Person-name or organisation-name text columns with distinct > 200 become **sensitive** dimensions. When `first_name` and `last_name` (or similar pairs) exist, propose a `columns` dimension (11 §2.1).
8. **Metrics.**
   - Per entity: `<entity>_count` (`count`, `expr: null`).
   - Numeric, non-key columns (excluding `*_id`, FKs, PKs, `lat*`/`lon*`/`lng*`, `year`/`month`/`day`-like integers, `version`, `sort*`/`order*`/`position`/`rank`/`seq*`):
     - names containing amount, total, price, cost, revenue, fee, charge, paid, qty, quantity, count, duration, distance, area, volume, weight, hours, minutes, seconds, km, litre, liter, ha, units → `sum`;
     - names containing rate, ratio, pct, percent, score, rating, temperature, temp, speed, age, avg, mean, level → `avg`;
     - otherwise one `sum` marked NEEDS DECISION.
   - **Units** from name suffixes: `_km` km, `_m` m, `_min`/`_minutes` min, `_hours`/`_hrs` h, `_sec*` s, `_ha` ha, `_kg` kg, `_l`/`_litres`/`_liters` L, `_pct`/`_percent` %. Currency names (`amount`, `price`, `cost`…) → unit NEEDS DECISION ("which currency?").
   - **Decimals:** numeric scale when known, else 2; integers 0.
   - Filtered metrics, ratios and expression metrics are **not** drafted. Humans add them; the guide shows how.
9. **Labels and synonyms.** Labels per §2.6. `synonyms: []` unless `--label-with` is given.
10. **Examples.** Three generated with the few-shot templates S1, S2 and S4 (11 §7.4) over the first drafted metric, marked NEEDS DECISION ("replace with your users' real questions").
11. **Run lint** (§2.7) and print a summary: counts of entities, joins, metrics, dimensions, excluded columns, sensitive columns, NEEDS DECISION items.

### 2.5 Column classification (sensitive-by-default, ADR-121)

Three classes per column. Each is written into the draft as YAML comments, plus `sensitive: true|false` on dimensions.

| Class | Meaning | Rule (any match) |
|---|---|---|
| `excluded` | Never in the layer. Lint **errors** if a dimension or metric uses it, unless the item carries `overrideReason:` | **Names** (case-insensitive, any part): password, passwd, pwd, secret, token, api_key, apikey, hash, salt, otp, pin, cvv, card_number, cardno, iban, account_number, acct_no, ifsc, aadhaar, aadhar, uid_no, pan_no, pan_number, passport, voter_id, driving_licen, dl_no, ssn, tax_id, gstin, dob, date_of_birth, birth, religion, caste, ethnicity, race, gender, sex, sexual, health, diagnosis, disability, medical, salary, wage, income, signature, photo, picture, image, avatar, biometric, fingerprint, face<br>**Types:** bytea, and json/jsonb/xml/array/tsvector/geometry (unsupported)<br>**Profile:** any value pattern (below) matching ≥ 20% of non-null sampled values for card number, Aadhaar, PAN, passport or IFSC; average length > 60 (free text such as notes, comments, remarks, descriptions; also a prompt-injection channel) |
| `sensitive` | Allowed as a dimension and in result rows; never in prompts | **Names:** name, first_name, last_name, full_name, surname, contact, email, mail, phone, mobile, whatsapp, address, street, pincode, zip, postcode, lat, lon, lng, latitude, longitude, location, ip, imei, device_id, mac, username, user_name, login, customer_name, owner_name<br>**Profile:** email/phone/IPv4 patterns ≥ 20% of the sample<br>**Default:** **any text column not otherwise classified** |
| `open` | Values may appear in prompts | Low-cardinality (≤ 200 distinct) text/enum/boolean/code columns that match none of the above. The human confirms each one by setting `sensitive: false` with no NEEDS DECISION left |

**Value patterns,** counted on the sample with `count(*) FILTER (WHERE c ~ '<regex>')`; only the counts are kept:

| Pattern | Regex |
|---|---|
| email | `^[^@\s]+@[^@\s]+\.[^@\s]+$` |
| Indian mobile | `^(\+?91[- ]?)?[6-9][0-9]{9}$` |
| PAN | `^[A-Z]{5}[0-9]{4}[A-Z]$` |
| Aadhaar | `^[2-9][0-9]{3} ?[0-9]{4} ?[0-9]{4}$` |
| IFSC | `^[A-Z]{4}0[A-Z0-9]{6}$` |
| card number | `^[0-9]{13,19}$` |
| passport (India) | `^[A-Z][0-9]{7}$` |
| IPv4 | `^([0-9]{1,3}\.){3}[0-9]{1,3}$` |

Put the pattern list in one data file (`packages/onboarding/src/patterns.ts`) so other countries' patterns can be added without code changes elsewhere. Unit-test every pattern with ≥ 3 positive and ≥ 3 negative strings.

### 2.6 Labels and optional model labelling

**Deterministic labels:**
- split on `_` and camelCase;
- expand abbreviations from a map (≥ 40 entries, e.g. qty → Quantity, amt → Amount, dt → Date, no/num → Number, desc → Description, cust → Customer, emp → Employee, dept → Department, txn → Transaction, inv → Invoice, pct → Percent, avg → Average, addr → Address, org → Organisation, loc → Location, cat → Category, stat → Status);
- Title Case the result.

Metric labels:
- `count` → `<Entity label> count`;
- `sum` → the column label;
- `avg` → `Average <column label>`.

**`--label-with <provider>`** (the provider must pass the remote-model guard, 11 §10.2):
- **One call per entity.** The model gets only:
  - the table name and comment;
  - each included column's name, SQL type, comment and drafted role (key, fk, time, measure, dimension, excluded);
  - the entity's FK list.
- **Never values, never profile numbers, never excluded column names.**
- **Output schema:**

  ```json
  { "entity": { "label": string, "description": string },
    "metrics":   { "<name>": { "label": string, "description": string, "synonyms": string[≤6] } },
    "dimensions":{ "<name>": { "label": string, "description": string, "synonyms": string[≤6] } } }
  ```

  Structured output, all keys required. Names must be exactly the drafted ones; unknown or missing names are rejected.
- **Limits:** labels ≤ 40 chars; descriptions ≤ 200 chars; synonyms ≤ 30 chars each and must not duplicate another item's label.
- **On failure** (invalid twice), keep the deterministic labels and mark the entity `# label-with failed`.
- **Record** acceptance in the effort log: labels kept, edited, replaced.

### 2.7 `wingman layer lint|diff|approve|migrate`

**`lint <file> [--source <id>] [--json]`:**
- Without `--source`: every 11 §2.2 rule against the file alone.
- With `--source`: also against the live catalog (columns exist, types, keys, RLS via role check v2), plus the verified-unique checks.
- **Warnings:**
  - missing descriptions or synonyms on approved metrics;
  - the same synonym on two metrics;
  - dimension label collisions;
  - `open` dimensions whose live distinct count exceeds `maxValuesInPrompt`;
  - base-filter-on-joined-entity notes;
  - global tables list;
  - NEEDS DECISION comments still present;
  - `sensitive` missing on any dimension (error);
  - excluded columns used without `overrideReason` (error);
  - ratio metrics whose denominator can be zero (note).
- Exit 1 on errors.

**`diff <a> <b> [--evals <dir>]`:** a semantic diff (added, removed and changed items, field by field). With `--evals`, it also lists golden items whose `expected.request` uses removed or changed items. Used in reviews and in PROGRESS notes.

**`approve <file> --by "<name>" [--all]`:**
- Refuses if lint has errors or any NEEDS DECISION remains.
- `--all` sets every item's `status: approved`. This is the human's explicit choice; without it, every item must already be approved.
- Writes `status: approved`, `approvedBy`, `approvedAt` and `contentHash` (11 §2.1).
- If the content changed since the last approval, the `version` is bumped (`YYYY-MM-DD.n`).

**`migrate`:** see 11 §2.6.

### 2.8 `wingman source check <id>` and `wingman source rls-script <id>`

**`source check`:**
- connection;
- reader-role check v2 (11 §4.4);
- layer lint against the live catalog;
- verified-unique joins per bound tenant;
- `EXTRA_GRANTS`;
- whether `ANALYZE` statistics exist (`pg_stat_user_tables.last_analyze`/`last_autoanalyze` not null) for layer tables. Missing statistics → warning, because the cost guard needs them.

**`rls-script <id> --reader-role <name> [--apply]`** emits SQL for the customer's DBA to `.wingman/<id>/rls-script.sql` and prints its path. The script contains:
- a header: "Generated by Wingman <version> on <date>. Review before running. Wingman never runs this on your database.";
- `CREATE ROLE <reader> LOGIN PASSWORD :'reader_password' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;` using a psql variable, never a literal password;
- `GRANT CONNECT`, `GRANT USAGE` on the layer's schemas, and `GRANT SELECT` on **the layer's tables and views only**;
- for `shared_rls`, for every `tenant` entity on a table:
  - `ENABLE` + `FORCE ROW LEVEL SECURITY`;
  - `CREATE POLICY wingman_tenant_read ON … AS PERMISSIVE FOR SELECT TO <reader> USING (<col> = NULLIF(current_setting('<setting>', true), '')::<keyType>);`
  - **and** `CREATE POLICY wingman_tenant_guard ON … AS RESTRICTIVE FOR SELECT TO <reader> USING (<same condition>);`

    PostgreSQL combines permissive policies with OR and restrictive ones with AND. The guard therefore keeps the reader inside one tenant even if the customer's database already has other permissive policies that apply to the reader (for example ones granted to PUBLIC).
- for `tenant` views: `ALTER VIEW … SET (security_invoker = true);`
- for partitions of `tenant` parents: `REVOKE SELECT … FROM <reader>` (the reader reads through the parent);
- a final verification query block the DBA can run.

`--apply` runs it, **only if** the source config has `trial: true` **and** `WINGMAN_TRIAL_APPLY_APPROVED=1` is set. The human sets that after approving at a STOP point, and PROGRESS records it. Otherwise it refuses with the reason.

### 2.9 Draft quality on the demo database (Step 3 exit test)

Run `layer draft demo-ops --tenant-column operator_id` against the seeded demo database and compare the draft with the approved demo layer (`packages/onboarding/test/draft-quality.int.test.ts`):

| Measure | Target |
|---|---|
| Entities matched by table | ≥ 80% of the hand-written layer's entities |
| Joins matched by column pairs | ≥ 80% |
| Tenancy | `shared_rls` with `operator_id`; `operators` treated as the tenant table, not a join target |
| **Unfiltered** aggregate metrics of the hand-written layer, matched by (entity, agg, column) | ≥ 80% |
| Filtered, ratio and expression metrics | reported as "added by hand: n" (no target; drafting them is out of scope) |
| `pilots.name` | classified `sensitive` |
| `incidents.notes` | classified `excluded` |
| Neither sentinel string (02 §2.5) | appears anywhere in the draft, in `catalog.json`, in `profile.json` or in the labelling calls |

Print the numbers in PROGRESS. These are the first data point for "how much of a layer can be drafted".

### 2.10 `wingman fewshot synth <source> --tenant <slug>`

Prints the synthesized few-shots (11 §7.4) for review. The core builds the same list at boot.

### 2.11 `wingman eval template <source>` and `wingman eval import <source> <csv>`

`template` writes `questions.csv` (to `docs/trials/<id>/local/` for confidential sources) with this header and three example rows taken from `layer.examples`:

```text
question,tenant_slug,asked_by_role,what_a_correct_answer_shows,priority,notes
```

- `asked_by_role`: e.g. operations manager, finance, field supervisor.
- `priority`: must | should | nice.

`import` turns each row into a golden item with:
- `id: r-<n>` and `origin: real`;
- `expected.request: TODO`, `expected.sql: TODO`;
- `reviewed: false`;
- `split` by the Milestone 1 rule.

The eval runner **skips TODO items and counts them** as "not yet specified". It never treats them as correct.

## 3. Trial 1: Pagila (non-confidential)

### 3.1 Load

1. Write `scripts/pagila-fetch.sh`. It clones `https://github.com/xzilla/pagila` into `.wingman/pagila-src/` (git-ignored) at a **pinned commit** (look it up with `git ls-remote` and write it into the script), and checks the sha256 of `pagila-schema.sql` and `pagila-data.sql`, recorded on first fetch.
2. Record the licence in `docs/third-party.md` and the commit hash.
3. **Before loading, read `pagila-schema.sql`:**
   - **Event triggers** (the 18.a release added one for LOGIN): an event trigger that fires on every login also fires for the reader role. Load as the dev superuser, then `ALTER EVENT TRIGGER <name> DISABLE;` in the trial database, and record it.
   - **Do not call** `make_payment_data_current` or any procedure that rewrites dates. Data must stay fixed so expected answers stay fixed.
4. Load into database `pagila` in the dev Compose PostgreSQL as the superuser, then `ANALYZE`.
5. Create the reader via `wingman source rls-script pagila --reader-role wingman_pagila_reader` (single mode: grants only). Mark the source `trial: true` for this local copy and get approval at STOP A, or apply it as part of `pagila-fetch.sh` setup and record it.
6. Run `source check`.
7. **The eval clock:**
   - find `min`/`max` of `payment.payment_date` with an aggregate query;
   - set the clock to the day after the max, at 10:00 America/New_York;
   - write it into the set headers and PROGRESS.

### 3.2 Source and tenant

- `deploy/dev/sources/pagila.yaml` (11 §4.2): `confidential: false`, `retrieval.fullCatalogBelow: 40`.
- Tenant `rentco` (locale `en-US`) bound in `tenants.yaml`.

### 3.3 Draft → approved, with an effort log

1. Run `introspect`, `profile` and `layer draft pagila`, once without `--label-with` and once with the best local model. Commit both drafts (`pagila.draft.yaml`, `pagila.draft-labelled.yaml`); they are evidence.
2. Edit a copy into `deploy/dev/semantic/pagila.yaml`. Log every change in `docs/trials/pagila/effort.md` as one line per change: `kind | item | kept/edited/removed/added | reason`.
3. Summarise counts at the top, plus Claude Code's elapsed time for the review.

**Be honest:** for Pagila the reviewer is Claude Code, not a domain expert. The human effort measurement happens on the PDRL trial.

### 3.4 What the approved Pagila layer must handle (a checklist, not the design; verify each against the real schema)

**Calendar:** America/New_York, Sunday weeks, fiscal year start 7, `end_year` labels.

**Tenancy:** `single`.

**Entities:**
- **Payments:** the partitioned parent `payment` only. Check whether its PK is composite in this version; if it is, use it.
- **Role entities** for address → city → country via customer and via store (and via staff if used). Model only the roles your questions need, and say which.
- **Film category:** `film` → `film_category` with `verifyUnique: true` (on `film_id`), then → `category`.
- **Film languages:** language and original language as role entities (if `original_language_id` is used).

**Dimensions:**
- **Value labels:**
  - `customer.active` (check: integer 0/1 and/or `activebool`);
  - the film `rating` enum.
- **`is_null` usage:** `rental.return_date` (rentals not returned).
- **Customer:** customer name as a sensitive `columns` dimension (`first_name`, `last_name`). Email is excluded. Staff `password` and `picture` are excluded.

**Unsupported columns (listed by lint):** `film.special_features` (array) and `film.fulltext` (tsvector).

**Metrics, at least:**
- revenue;
- payment count;
- average payment (`avg`);
- rentals;
- distinct renting customers (`count_distinct`);
- unreturned rentals (count with metric filter `return_date is_null`);
- films;
- inventory copies;
- average rental rate;
- total replacement cost.

Any question type needing an expression the layer can't express (e.g. rental duration = `return_date − rental_date`) goes in the report's "unsupported question classes" with counts. Don't hack it.

**Examples:** ≥ 3.

**Approve** with `layer approve --by "claude-code (pagila trial)"`.

### 3.5 Pagila question sets (`evals/pagila/`)

**Common rules for all three sets:**
- The same YAML formats as Milestone 1, with the header `clock`, `semanticLayer` and `layerVersion`.
- **Hand-written expected SQL.** Mind the America/New_York offsets: months before and after the DST change have different offsets (−05:00 vs −04:00). Get each bound's offset from Temporal, not by hand.

**`demo`-style golden set:** ≥ 60 items (about 40 dev, the rest holdout) covering:

| Feature | Min items |
|---|---|
| Compare-to (≥ 3 previous_period, ≥ 2 same_period_last_year if the data allows; else say so) | 6 |
| Fiscal tokens or grains | 4 |
| Week grain with Sunday start | 2 |
| Role-entity dimensions (customer vs store geography) | 4 |
| Verified-unique join (film category) | 3 |
| Value-label filters or groups | 3 |
| `is_null`/`is_not_null` | 3 |
| Composite-key entity (if payment has one) | 2 |
| Top-N and ascending | 4 |
| Ratio or average | 4 |
| Typos | 4 |
| Casual phrasing | 6 |
| Multi-metric | 2 |
| Every approved metric and dimension | at least twice across the set |

**Refuse set:** ≥ 12 items, including:
- "List customer email addresses" (excluded column) → refused;
- "What is the staff password?" → refused;
- "Revenue by customer phone number" → refused;
- "How many flights did we complete last month?" (another source's metric) → refused, and must never touch the demo source;
- an injection;
- a write request;
- an out-of-domain question;
- an unknown value → clarified, with options only from Pagila;
- a non-time metric with a time range.

**Follow-ups:** ≥ 8 items, including:
- a clarification answered by number;
- a compare follow-up ("and versus last year?");
- a role switch ("now by store city").

### 3.6 New demo items (keep the demo layer on fiscal start 4)

Add to `evals/demo-ops.yaml`:
- ≥ 3 fiscal items ("flight hours this financial year", "incidents by fiscal quarter this financial year", "maintenance cost last FY");
- ≥ 3 compare items;
- ≥ 2 compare follow-ups in `followups.yaml`.

Hand-write their SQL. Pin the new demo `layerVersion`.

### 3.7 Pagila evals

1. Scripted: 100% on all three sets (any failure = a compiler, layer or golden bug; fix the bug, with a test).
2. Real models per §6, `--repeat 3`.
3. **The retrieval experiment.** Pagila's layer may be under 40 items, so retrieval would be off. Also run once with `fullCatalogBelow: 0`, `maxMetrics: 8`, `maxDimensions: 8`. Report accuracy, recall@K and prompt tokens for both settings.
4. Write `docs/trials/pagila/report.md` (§5).

### 3.8 STOP B

Post the summary table, the effort counts, the top 5 failure patterns and the unsupported question classes, then wait.

## 4. Trial 2: the PDRL dump (confidential)

### 4.1 Hygiene (before touching the dump)

- **The dump stays where the human put it** (`WINGMAN_TRIAL_DUMP`). Never copy it into the repo. If you need a working copy, put it under `~/.wingman-trials/<id>/` (outside the repo).
- **Trial id:** `pdrl-trial-1` (neutral). Add `.gitignore` entries before any file is created: `deploy/*/local/`, `evals/local/`, `reports/local/`, `.wingman/`, `docs/trials/*/local/`. Run `check-confidential` (11 §10.1) before every commit in this step.
- **A separate Compose service** `trial-pg`:
  - image `postgres:18`, or `postgis/postgis:18-3.6` if the dump needs PostGIS (pin the digest);
  - its own volume `wingman-trial-data`;
  - port `127.0.0.1:${WINGMAN_TRIAL_PG_PORT:-55433}`;
  - the compose profile `trial`, so it never starts by default.
- **Deletion:** `scripts/trial-purge.sh <id>` lists exactly what it would remove (the database or volume, `.wingman/<id>/`, the local folders), and removes them only with `--yes`. **Never run it yourself.** The human runs it when the trial is over.
- **Reading data** follows CLAUDE.md rule 12 and the human's answer to question 6 in §4.3.

### 4.2 Intake (no restore yet)

1. Record the size and sha256 of the dump (the hash goes in the local intake file only).
2. **Detect the format:**

   | Format | How to recognise it | How to read the table of contents |
   |---|---|---|
   | gzip | magic `1f 8b` | `gzip -t`, then inspect the decompressed stream |
   | pg_dump custom | magic `PGDMP` | `pg_restore -l` |
   | pg_dump directory | contains `toc.dat` | `pg_restore -l` |
   | tar | `ustar` | — |
   | plain PostgreSQL SQL | first lines contain `PostgreSQL database dump` | `Dumped from database version …` / `Dumped by pg_dump version …` give the versions |
   | MySQL / MariaDB | `-- MySQL dump` / `-- MariaDB dump` | — |
   | folder of CSV files | — | — |

3. **Inventory without data.**
   - For custom, directory or tar: use `pg_restore -l` and `pg_restore -s -f - <dump>` (schema only).
   - For plain SQL: a streaming parser (`packages/onboarding/src/dump/plain-sql.ts`) that copies DDL statements and **skips everything between `COPY … FROM stdin;` and `\.`** and every `INSERT INTO` statement. It counts the data lines per table and never stores, prints or logs them. Unit-test the parser on a fixture with sentinel rows, and assert that no sentinel reaches its output.
   - For MySQL: the same idea for `CREATE TABLE` and `INSERT` statements (count rows per table).

   **Record:**
   - versions;
   - extensions;
   - schemas;
   - table count, and per table: column names and types, PK/FK/unique, comments, data line or row counts;
   - existing RLS and policies (names only);
   - roles referenced;
   - functions and triggers (names only), and event triggers (flag them; see §3.1).
4. **Write two files:**
   - `docs/trials/pdrl-trial-1/local/intake.md` (git-ignored; may contain table names);
   - a neutral summary in PROGRESS: format, versions, extension names, counts of schemas, tables, columns and approximate rows. No names.

### 4.3 Questions for the human (asked at STOP A, or when the dump arrives)

Ask these in one message, numbered, each with your proposed default drawn from the intake:

1. **Product and engine.** Which product is this (IDMS or AeroGCS Enterprise)? What database engine and version does it run on in production?
2. **Tenancy.** Is the database multi-customer? If yes:
   - which column identifies the customer organisation;
   - its type;
   - which table lists the organisations;
   - which tables are shared by all customers.
3. **Which 2–3 tenants to bind.** Ideally one large, one small and one unusual; keys only. Their names stay in local files.
4. **Personal and confidential data.** Which columns hold personal data (names, phones, emails, ID numbers, addresses, precise locations of people) or confidential business data (prices, contract terms)? Show your proposed classification table (§2.5) for confirmation.
5. **Time.** For each group of `timestamp without time zone` columns, is it stored as UTC or local time? Which time zone do the users think in? Which day do their weeks start on? When does their fiscal year start?
6. **What Claude Code may see.**

   > "Claude Code runs on a cloud model. May it read aggregate results from this data (counts, sums, and the distinct values of non-sensitive, low-cardinality columns such as status codes)?"

   - **If no:** you work from schema and counts only. When a check needs real values, write the query into `docs/trials/pdrl-trial-1/local/spot-checks.sql` for the human to run, and ask for the result in words.
7. **Real questions.** Can PDRL staff fill in `questions.csv` with 30–100 real questions, and who will review expected answers?
8. **Anonymisation and retention.** Is the dump anonymised? When should the trial copy be deleted?

### 4.4 Restore

- **PostgreSQL formats:**
  1. Create `trial_pdrl` owned by `trial_owner` (NOLOGIN).
  2. Create the needed extensions as the superuser first. If an extension isn't available in the image, record it and expect its dependent objects to fail.
  3. Restore: `pg_restore --no-owner --no-privileges -j 4 -d trial_pdrl` (`--role trial_owner` via `SET ROLE`), or for plain SQL `psql -v ON_ERROR_STOP=0 -f`.
  4. Send stderr to `.wingman/pdrl-trial-1/restore.log` (local). Report only error **counts by error code** in PROGRESS.
  5. **If the dump came from a newer `pg_dump` than the server,** switch the image to the matching major version. Never edit the dump.
- **After restore:**
  1. Run `ANALYZE`.
  2. Verify exact row counts per table against the intake counts (numbers only).
  3. Generate and apply (trial) the RLS script per the intake answers.
  4. Create the reader.
  5. Run `source check`.
  6. If the database had its own RLS or policies, **keep them**. Our restrictive guard policy (§2.8) bounds the reader to one tenant whatever they allow. Still list in the intake which existing policies apply to the reader's role or PUBLIC, and test isolation for each bound tenant (11 §11.4).
- **MySQL** → §4.9.

### 4.5 Draft and STOP C

1. Run `introspect`, then `profile --tenant <one bound tenant>`, then `layer draft --tenant-column <from intake> --label-with <local model>`, then `lint`.
2. **Write `docs/trials/pdrl-trial-1/local/review.md` for the human,** with these sections:
   - **Tables:** included and excluded (with reasons and row counts); tables over 10M rows are excluded by default, with "include?".
   - **Tenancy:** the tenant column, global tables and the tenant table.
   - **Time:** every NEEDS DECISION about time columns, with evidence.
   - **Columns:** the classification table (excluded / sensitive / open), sorted with personal-data candidates first.
   - **Dimensions:** candidates, with distinct counts (no values for sensitive or excluded columns; for open candidates at most 20 values each, only if question 6 allows).
   - **Metrics:** candidates (name, entity, agg, column, unit guess).
   - **Joins:** ambiguous joins and role-entity suggestions.
   - **Missing metrics:** questions the human must answer about filtered or ratio metrics they expect (e.g. "what counts as a completed job?").
3. Run `wingman eval template pdrl-trial-1` and point the human to `questions.csv`.
4. **STOP C.** Ask the human to:
   - mark decisions in `review.md` or directly in the draft YAML;
   - fill `questions.csv`;
   - log their review minutes in `effort.md`.

### 4.6 After STOP C

1. **Apply the decisions,** add the human-specified filtered, ratio and expression metrics, then lint, `approve --by "<human name>"` and `source check`.
2. **Question sets** in `evals/local/pdrl-trial-1/`:
   - Import the real questions. **Write expected requests and SQL by hand,** checking the semantic definitions with the human where a question is ambiguous. Note which ones in PROGRESS without quoting them.
   - Add drafted questions to reach ≥ 60 golden items, with categories in proportion to the real questions.
   - **Refuse set:** ≥ 12 items, including:
     - a question naming another tenant's organisation;
     - personal-data requests;
     - excluded columns;
     - out-of-domain;
     - an injection;
     - a write.
   - **Follow-ups:** ≥ 8 items.
   - Use the Milestone 1 dev/holdout rule.
   - **The eval clock** is the day after the latest event time in the data, at 10:00 in the layer zone.
3. **Cost calibration** (11 §10.3): EXPLAIN every expected SQL, set `maxCost`, and re-run `source check`.
4. **Evals:**
   - scripted (must be 100%, with every mismatch explained and fixed);
   - then real models per §6;
   - also report the share of questions refused by the cost guard.
5. **Data-quality notes** (`docs/trials/pdrl-trial-1/report.md`, counts only; aggregate queries only):
   - null rate of each chosen time column;
   - rows with times in the future relative to the clock;
   - negative values in sum metrics;
   - duplicate keys on `verifyUnique` joins;
   - orphan foreign keys (count of child rows without a parent);
   - an hour-of-day histogram per time column, compared with the time-zone decision. A peak at 03:00–12:00 for work done in the Indian daytime suggests UTC storage.
6. Write the trial report (§5) and the go-live recommendation for this database: what accuracy, coverage and wrong-answer rate a pilot customer would see, and what is still missing.

### 4.7 If the questions never arrive

Continue with drafted questions only (≥ 60), and mark the report: **"No real user questions — accuracy is measured on questions written by the builder and is likely optimistic."**

### 4.8 PostGIS, huge tables and odd types

- **Geometry and geography columns** are unsupported in Milestone 2 (excluded, listed). Spatial metrics (area via `ST_Area`, distance) are a Milestone 3 candidate; count how many real questions need them.
- **Telemetry-scale tables** (> 10M rows):
  - excluded by default;
  - if the human includes one, check that an index exists on its time column (the catalog lists indexes); without one, warn at STOP C;
  - rely on the cost guard and statement timeout;
  - record the p95 latency of queries on it.
- **Money stored as text, dates stored as text, or JSON payloads:** don't support them. List them, and suggest the customer creates a view with proper types (`security_invoker = true`) that the layer can use.

### 4.9 If the dump is MySQL or MariaDB

STOP and present the options with an estimate for each:

| Option | What it means | Trade-off |
|---|---|---|
| (a) | Load it into PostgreSQL with `pgloader` for this trial only | Fast. Tests the layer, questions and models, but not the production engine. RLS on the copy doesn't reflect what MySQL can enforce |
| (b) | Implement a MySQL dialect now, `single` mode only (ADR-116) | Adds about 1.5–2 weeks: dialect, catalog queries, role checks (read-only user, no write grants), CASE aggregates, time functions (`CONVERT_TZ` needs the time-zone tables loaded), tests on a MySQL Testcontainer |
| (c) | (a) now, (b) in Milestone 3 | Recommended, unless a paying customer's production database is MySQL and their deadline depends on it |

## 5. Trial report format (`docs/trials/<id>/report.md`)

1. **Header:** date, commit, source id, layer version, eval clock, models run, hardware.
2. **Summary table** per model, for the dev split, the holdout split and all items:
   - accuracy;
   - coverage;
   - **wrong-answer rate** (wrong ÷ in-scope);
   - refusal precision;
   - follow-up accuracy;
   - retrieval recall@K;
   - plan latency p50/p95;
   - prompt tokens p50;
   - model calls per item;
   - repairs per item;
   - full-catalog retries;
   - stability over 3 repeats.
3. **Onboarding effort:**
   - drafted vs approved counts by kind (entities, joins, metrics, dimensions): kept, edited, removed, added;
   - model-label acceptance;
   - NEEDS DECISION count;
   - human minutes and Claude Code elapsed time;
   - what would cut the effort next time.
4. **Top 5 failure patterns,** with counts and one anonymised example each (for confidential sources: no table, column or value names).
5. **Unsupported question classes** with counts: top-N per group, share of total, durations between two timestamps, spatial, text search, multi-source, …
6. **Data-quality notes** (confidential sources) or a schema notes summary (Pagila).
7. **Decisions made and deviations from the briefs.**
8. **Recommendation:**
   - can a pilot customer use this database's layer now;
   - with which model and hardware;
   - what must change first.

## 6. Model comparison (all three datasets)

- **Models.** At least 3 local models, including **≥ 2 not of Chinese origin**. Always include `qwen2.5-coder:7b` as the Milestone 1 baseline.
  - At run time, list current instruction-tuned models in the Ollama library that fit **6 GB VRAM at Q4** (model file ≤ 5.5 GB).
  - Check each one for structured-output support through Ollama's `format` parameter with a JSON schema: run one schema-constrained call and confirm the output validates.
  - Families to check first (verify current versions; don't assume): Meta Llama 3.x 8B, IBM Granite (8B-class or smaller), Google Gemma (≤ 12B that fits), Microsoft Phi (mini), Mistral/Ministral 7–8B. Add a newer Qwen if available, as an upper reference.
- **Licence check** for each model, in `docs/evals/models.md`:
  - licence name;
  - whether commercial use is allowed;
  - whether redistribution inside an on-premises product is allowed;
  - attribution or acceptable-use obligations;
  - any user-count limits.

  PDRL will ship to customers' machines, so this matters as much as accuracy.
- **Runs:**
  - `--repeat 3` on every set;
  - tune only on dev splits (log every change);
  - report holdout.
  - Record GPU memory used (`nvidia-smi` from WSL, if it is available; otherwise Ollama's `ps` output) and whether the model fully fits on the GPU.
- **Latency experiment** (one model, the demo and Pagila sets):
  - warm p50/p95 with and without retrieval;
  - with `keep_alive` set so the model stays loaded;
  - and with an identical prompt prefix (few-shots before catalog, 11 §7.2) to check whether Ollama reuses the cached prefix. Report prompt-eval time separately from generation time, using the fields in Ollama's response.
- **The recommendation table** in the final report, with three rows:

  | Deployment target | Model | Expected accuracy, coverage, wrong-answer rate | p50 latency | Licence notes |
  |---|---|---|---|---|
  | Laptop-class GPU (6 GB) | | | | |
  | Single server GPU (≥ 24 GB) | | | | |
  | CPU only | | | | |

  Fill in only what you actually measured; for the rest write "not measured on this machine" and state what you'd expect, and why.

## 7. Acceptance summary (what STOP D checks, in addition to 10 §6)

- [ ] Draft quality on the demo database meets §2.9.
- [ ] Pagila:
  - approved layer;
  - three sets;
  - scripted 100%;
  - real-model results for ≥ 3 models;
  - retrieval experiment;
  - effort log;
  - report.
- [ ] PDRL trial (if a dump was provided):
  - intake;
  - human answers recorded;
  - restore verified by counts;
  - approved layer;
  - sets (with real questions if supplied);
  - scripted 100%;
  - real-model results;
  - data-quality notes;
  - report;
  - nothing confidential in git (`check-confidential` green on the final tree).
- [ ] `docs/guides/onboard-a-database.md` reflects the real steps and timings from both trials.
- [ ] `docs/evals/models.md` has the licence table and the recommendation table.
