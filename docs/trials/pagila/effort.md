# Pagila Onboarding Effort Log (12 §3.3)

- **Source:** `pagila` (pinned `xzilla/pagila` commit `fc7a86771a7ff213597139942f1f57c36125d37d`)
- **Draft files:** [pagila.draft.yaml](file:///d:/PDRL/ai%20agent/deploy/dev/semantic/pagila.draft.yaml) → [pagila.draft-labelled.yaml](file:///d:/PDRL/ai%20agent/deploy/dev/semantic/pagila.draft-labelled.yaml) (`--label-with ollama --model llama3.2:3b`)
- **Approved layer:** [pagila.yaml](file:///d:/PDRL/ai%20agent/deploy/dev/semantic/pagila.yaml) (`version: 2026-12-02.1`)
- **`NEEDS DECISION` markers in draft:** 55
- **`--label-with ollama --model llama3.2:3b` acceptance:** 10 / 26 entities produced valid structured JSON labels from `llama3.2:3b`; 16 / 26 fell back to deterministic heuristic labels. In the approved layer (16 entities total), 5 entity labels (`film`, `film_category`, `inventory`, `payment`, `rental`—covering `legacy.rental`) were written/edited during review while all remaining labels and descriptions were refined/approved from the draft/fallback output.
- **Estimated human/agent review time:** ~45 minutes (excluding initial dump download/load and CLI debugging): ~10 min inspecting schema/views (`public.rental` `tsrange` vs `legacy.rental`, partitioned `public.payment`, PII exclusions), ~20 min wiring role-playing geography entities + filtered/ratio/distinct metrics + `verifyUnique` joins, ~15 min linting, checking `source check`, and verifying cardinality.

## Summary Counts (Draft vs. Approved)

Generated via `wingman layer diff deploy/dev/semantic/pagila.draft.yaml deploy/dev/semantic/pagila.yaml`:

| Kind | Drafted | Kept Unchanged | Edited (`CHANGED`) | Removed | Added | Approved Total |
|---|---:|---:|---:|---:|---:|---:|
| Entities | 26 | 0 | 9 | 17 | 7 | 16 |
| Joins | 19 | 0 | 2 | 17 | 13 | 15 |
| Metrics | 32 | 0 | 4 | 28 | 6 | 10 |
| Dimensions | 30 | 0 | 5 | 25 | 6 | 11 |
| Top-level (`calendar`, `examples`) | 2 | 0 | 2 | 0 | 0 | 2 |
| **Total items (excl. top-level)** | **107** | **0** | **20** | **87** | **32** | **52** |

## Line-by-Line Changes (`layer diff`)

| Kind | Item | Action | Reason |
|---|---|---|---|
| calendar | `calendar` | edited | Set `timezone: America/New_York`, `weekStart: sunday`, `fiscalYearStartMonth: 7`, `fiscalYearLabel: FY{endYear}` (12 §3) |
| examples | `examples` | edited | Added 3 domain-accurate Pagila sample questions |
| entity | `category` | edited | Approved status, description, label, alias `cat` |
| entity | `customer` | edited | Approved status, alias `c`, added `time` column `create_date` (`date`) |
| entity | `film` | edited | Approved status, label, description |
| entity | `film_category` | edited | Approved status, description |
| entity | `inventory` | edited | Approved status, description |
| entity | `language` | edited | Approved status, label, description |
| entity | `payment` | edited | Approved status, composite primaryKey `[payment_id, payment_date]` on partitioned parent |
| entity | `staff` | edited | Approved status, alias `st`, description |
| entity | `store` | edited | Approved status, alias `s`, label, description |
| entity | `rental` | added | Use `legacy.rental` view (`rental_date`, `return_date`) instead of `public.rental` (`rental_period` tsrange) |
| entity | `customer_address` | added | Role-playing entity for customer geography path |
| entity | `customer_city` | added | Role-playing entity for customer city |
| entity | `customer_country` | added | Role-playing entity for customer country |
| entity | `store_address` | added | Role-playing entity for store geography path |
| entity | `store_city` | added | Role-playing entity for store city |
| entity | `store_country` | added | Role-playing entity for store country |
| entity | `actor`, `film_actor` | removed | Out of core rental/revenue scope for Trial 1; prevents fanout ambiguity |
| entity | `address`, `city`, `country` | removed | Replaced by explicit `customer_*` and `store_*` role entities to avoid ambiguous join paths |
| entity | `public_rental`, `legacy_rental` | removed | Unified into single clean `rental` entity pointing to `legacy.rental` |
| entity | `actor_info`, `customer_list`, `family_films`, `film_list`, `films_per_customer_rental`, `rental_report`, `sales_by_film_category`, `sales_by_store`, `sales_top5_by_film_category`, `staff_list` | removed | Legacy reporting/UI views redundant with star joins on base tables |
| join | `inventory_film`, `inventory_store` | edited | Flipped status to approved |
| join | `customer_to_address`, `customer_address_to_city`, `customer_city_to_country` | added | Acyclic customer geography role path |
| join | `store_to_address`, `store_address_to_city`, `store_city_to_country` | added | Acyclic store geography role path |
| join | `payment_rental`, `payment_staff` | added | Payment to `rental` (`verifyUnique: true`) and `staff` |
| join | `rental_customer`, `rental_inventory` | added | Rental to `customer` and `inventory` |
| join | `film_to_film_category`, `film_category_to_category`, `film_language` | added | Film taxonomy (`verifyUnique: true` on `film_to_film_category`) and language lookup |
| join | `address_city`, `city_country`, `customer_address`, `customer_store`, `staff_address`, `staff_store`, `store_address`, `store_staff` | removed | Replaced by role-entity edges; breaks `customer` ↔ `store` cycle |
| join | `film_actor_actor`, `film_actor_film`, `film_category_category`, `film_category_film`, `film_language_language_id`, `film_language_original_language_id` | removed | Replaced by cleaner `film_to_film_category`, `film_category_to_category`, `film_language`; drops ambiguous second language FK |
| join | `public_rental_customer`, `public_rental_inventory`, `public_rental_staff` | removed | Replaced by `rental_customer`, `rental_inventory` on `legacy.rental` |
| metric | `avg_rental_rate`, `film_count`, `inventory_count`, `payment_count` | edited | Added synonyms, USD unit on `avg_rental_rate`, descriptions, approved status |
| metric | `revenue`, `avg_payment`, `rental_count`, `distinct_customers`, `unreturned_rentals`, `total_replacement_cost` | added | Core business KPIs (`SUM(amount)`, `AVG(amount)`, `COUNT(rental)`, `COUNT(DISTINCT customer_id)`, filtered `return_date IS NULL`, `SUM(replacement_cost)`) |
| metric | `length`, `replacement_cost`, `rentals_to_breakeven`, `revenue_projection`, `avg_rental_duration`, + 23 auto `<entity>_count` drafts | removed | Dropped raw/projection draft guesses and unused view/table counts |
| dimension | `category_name`, `customer_active`, `customer_name`, `film_rating`, `language_name` | edited | Added labels, descriptions, synonyms, `valueLabels` (`customer_active`, `film_rating`), marked `customer_name` `sensitive: true` and `category_name`/`language_name` `sensitive: false` |
| dimension | `customer_city`, `customer_country`, `store_city`, `store_country` | added | Role-playing geographic dimensions |
| dimension | `original_language_id`, `store_postal_code` | added | Sparse nullable columns to test `is_null` / `is_not_null` (100% NULL in Pagila `film` and `store.address`) |
| dimension | `activebool`, `address2`, `country_country`, `manager`, `mpaa`, `store`, `staff_active`, `staff_name`, `phone`, `staff_email`, `username`, + 14 view-duplicate dims | removed | Dropped redundant view columns, PII (`phone`, `staff_email`, `username`), and ambiguous shared geography dims |
