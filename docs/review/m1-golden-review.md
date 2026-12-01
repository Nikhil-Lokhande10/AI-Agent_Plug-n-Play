# Milestone 1 golden-set review checklist

Every item below is still `reviewed: false`. Check that the **expected SQL** answers the **question** under the semantic definitions in `deploy/dev/semantic/demo-ops.yaml` (02 §4.1), then tick the box and set `reviewed: true` on that item in the YAML. No question set counts as frozen until it is reviewed. The brief asks for at least 20.

Clock: `2026-11-15T10:00:00+05:30` (Sunday) · timezone Asia/Kolkata · all time bounds are half-open `[from, to)`.

## evals/demo-ops.yaml

### [ ] q001 — How many flights did we complete last month?

tenant `krishi` · single_value · dev · ordered: False

Request: `{"metrics": ["flight_count"], "timeRange": {"type": "relative", "token": "last_month"}}`

```sql
SELECT count(*) FROM ops.flights WHERE status = 'completed' AND started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-01 00:00:00+05:30'
```

### [ ] q002 — What were our total flight hours in October 2026?

tenant `krishi` · single_value · dev · ordered: False

Request: `{"metrics": ["flight_hours"], "timeRange": {"type": "absolute", "from": "2026-10-01", "to": "2026-10-31"}}`

```sql
SELECT sum(duration_min) / 60.0 FROM ops.flights WHERE status = 'completed' AND started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-01 00:00:00+05:30'
```

### [ ] q003 — Flight hours by district last month

tenant `krishi` · group · holdout · ordered: False

Request: `{"metrics": ["flight_hours"], "dimensions": ["district"], "timeRange": {"type": "relative", "token": "last_month"}}`

```sql
SELECT district, sum(duration_min) / 60.0 FROM ops.flights
WHERE status = 'completed' AND started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-01 00:00:00+05:30' GROUP BY district
```

### [ ] q004 — Which 5 pilots flew the most hours this year?

tenant `krishi` · top_n · dev · ordered: True

Request: `{"metrics": ["flight_hours"], "dimensions": ["pilot_name"], "timeRange": {"type": "relative", "token": "this_year"}, "orderBy": {"by": "metric", "name": "flight_hours", "direction": "desc"}, "limit": 5}`

```sql
SELECT p.name, sum(f.duration_min) / 60.0 AS h FROM ops.flights f JOIN ops.pilots p ON p.id = f.pilot_id
WHERE f.status = 'completed' AND f.started_at >= '2026-01-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30'
GROUP BY p.name ORDER BY h DESC, p.name ASC LIMIT 5
```

### [ ] q005 — How many spray flights did we complete in Nashik last week?

tenant `krishi` · filter · holdout · ordered: False

Request: `{"metrics": ["flight_count"], "filters": [{"dimension": "mission_type", "op": "eq", "values": ["spray"]}, {"dimension": "district", "op": "eq", "values": ["Nashik"]}], "timeRange": {"type": "relative", "token": "last_week"}}`

```sql
SELECT count(*) FROM ops.flights
WHERE status = 'completed' AND mission_type = 'spray' AND district = 'Nashik' AND started_at >= '2026-11-02 00:00:00+05:30' AND started_at < '2026-11-09 00:00:00+05:30'
```

### [ ] q006 — What was the total sprayed area last quarter?

tenant `krishi` · via_time · dev · ordered: False

Request: `{"metrics": ["sprayed_area_ha"], "timeRange": {"type": "relative", "token": "last_quarter"}}`

```sql
SELECT sum(s.sprayed_area_ha) FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-07-01 00:00:00+05:30' AND f.started_at < '2026-10-01 00:00:00+05:30'
```

### [ ] q007 — Spray coverage percentage by crop this year

tenant `krishi` · ratio_group · dev · ordered: False

Request: `{"metrics": ["spray_coverage_pct"], "dimensions": ["crop"], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT s.crop, sum(s.sprayed_area_ha - s.overlap_area_ha) * 100.0 / NULLIF(sum(s.planned_area_ha), 0)
FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-01-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30' GROUP BY s.crop
```

### [ ] q008 — How many litres of chemical did we use each month this year?

tenant `krishi` · series · holdout · ordered: True

Request: `{"metrics": ["litres_used"], "timeGrain": "month", "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT date_trunc('month', f.started_at AT TIME ZONE 'Asia/Kolkata')::date AS period, sum(s.litres_used)
FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-01-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30' GROUP BY 1 ORDER BY 1
```

### [ ] q009 — Incidents by severity in the last 90 days

tenant `krishi` · group · dev · ordered: False

Request: `{"metrics": ["incident_count"], "dimensions": ["incident_severity"], "timeRange": {"type": "relative", "token": "last_n_days", "n": 90}}`

```sql
SELECT severity, count(*) FROM ops.incidents WHERE occurred_at >= '2026-08-18 00:00:00+05:30' AND occurred_at < '2026-11-16 00:00:00+05:30' GROUP BY severity
```

### [ ] q010 — How many major or critical incidents happened in September?

tenant `krishi` · filter_in · holdout · ordered: False

Request: `{"metrics": ["incident_count"], "filters": [{"dimension": "incident_severity", "op": "in", "values": ["major", "critical"]}], "timeRange": {"type": "absolute", "from": "2026-09-01", "to": "2026-09-30"}}`

```sql
SELECT count(*) FROM ops.incidents WHERE severity IN ('major', 'critical') AND occurred_at >= '2026-09-01 00:00:00+05:30' AND occurred_at < '2026-10-01 00:00:00+05:30'
```

### [ ] q011 — Maintenance cost by drone model this year

tenant `krishi` · join_group · dev · ordered: False

Request: `{"metrics": ["maintenance_cost_inr"], "dimensions": ["drone_model"], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT d.model, sum(m.cost_inr) FROM ops.maintenance_events m JOIN ops.drones d ON d.id = m.drone_id
WHERE m.performed_on >= DATE '2026-01-01' AND m.performed_on < DATE '2026-11-16' GROUP BY d.model
```

### [ ] q012 — Average flight duration in minutes by mission type last month

tenant `krishi` · group · dev · ordered: False

Request: `{"metrics": ["avg_flight_duration_min"], "dimensions": ["mission_type"], "timeRange": {"type": "relative", "token": "last_month"}}`

```sql
SELECT mission_type, avg(duration_min) FROM ops.flights
WHERE status = 'completed' AND started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-01 00:00:00+05:30' GROUP BY mission_type
```

### [ ] q013 — Completed flights per week in October

tenant `krishi` · series · holdout · ordered: True

Request: `{"metrics": ["flight_count"], "timeGrain": "week", "timeRange": {"type": "absolute", "from": "2026-10-01", "to": "2026-10-31"}}`

```sql
SELECT date_trunc('week', started_at AT TIME ZONE 'Asia/Kolkata')::date AS period, count(*) FROM ops.flights
WHERE status = 'completed' AND started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-01 00:00:00+05:30' GROUP BY 1 ORDER BY 1
```

### [ ] q014 — Which district had the most aborted flights this year?

tenant `krishi` · top_n · dev · ordered: True

Request: `{"metrics": ["aborted_flight_count"], "dimensions": ["district"], "timeRange": {"type": "relative", "token": "this_year"}, "orderBy": {"by": "metric", "name": "aborted_flight_count", "direction": "desc"}, "limit": 1}`

```sql
SELECT district, count(*) AS n FROM ops.flights
WHERE status = 'aborted' AND started_at >= '2026-01-01 00:00:00+05:30' AND started_at < '2026-11-16 00:00:00+05:30'
GROUP BY district ORDER BY n DESC, district ASC LIMIT 1
```

### [ ] q015 — How many pilots flew last month?

tenant `krishi` · distinct · holdout · ordered: False

Request: `{"metrics": ["pilot_count"], "timeRange": {"type": "relative", "token": "last_month"}}`

```sql
SELECT count(DISTINCT pilot_id) FROM ops.flights WHERE status = 'completed' AND started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-01 00:00:00+05:30'
```

### [ ] q016 — Total distance flown by agri drones this year

tenant `krishi` · join_filter · dev · ordered: False

Request: `{"metrics": ["distance_km"], "filters": [{"dimension": "drone_category", "op": "eq", "values": ["agri"]}], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT sum(f.distance_km) FROM ops.flights f JOIN ops.drones d ON d.id = f.drone_id
WHERE f.status = 'completed' AND d.category = 'agri' AND f.started_at >= '2026-01-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30'
```

### [ ] q017 — How many hours of downtime did repairs cause this year?

tenant `krishi` · date_column · dev · ordered: False

Request: `{"metrics": ["downtime_hours"], "filters": [{"dimension": "maintenance_kind", "op": "eq", "values": ["repair"]}], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT sum(downtime_hours) FROM ops.maintenance_events
WHERE kind = 'repair' AND performed_on >= DATE '2026-01-01' AND performed_on < DATE '2026-11-16'
```

### [ ] q018 — Flight hours per drone model in Satara this quarter

tenant `sahyadri` · join_group_filter · holdout · ordered: False

Request: `{"metrics": ["flight_hours"], "dimensions": ["drone_model"], "filters": [{"dimension": "district", "op": "eq", "values": ["Satara"]}], "timeRange": {"type": "relative", "token": "this_quarter"}}`

```sql
SELECT d.model, sum(f.duration_min) / 60.0 FROM ops.flights f JOIN ops.drones d ON d.id = f.drone_id
WHERE f.status = 'completed' AND f.district = 'Satara' AND f.started_at >= '2026-10-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30' GROUP BY d.model
```

### [ ] q019 — How many flights did we complete yesterday?

tenant `krishi` · single_value · dev · ordered: False

Request: `{"metrics": ["flight_count"], "timeRange": {"type": "relative", "token": "yesterday"}}`

```sql
SELECT count(*) FROM ops.flights WHERE status = 'completed' AND started_at >= '2026-11-14 00:00:00+05:30' AND started_at < '2026-11-15 00:00:00+05:30'
```

### [ ] q020 — What was our spray coverage in Nashik in October?

tenant `krishi` · ratio_filter · holdout · ordered: False

Request: `{"metrics": ["spray_coverage_pct"], "filters": [{"dimension": "district", "op": "eq", "values": ["Nashik"]}], "timeRange": {"type": "absolute", "from": "2026-10-01", "to": "2026-10-31"}}`

```sql
SELECT sum(s.sprayed_area_ha - s.overlap_area_ha) * 100.0 / NULLIF(sum(s.planned_area_ha), 0)
FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.district = 'Nashik' AND f.started_at >= '2026-10-01 00:00:00+05:30' AND f.started_at < '2026-11-01 00:00:00+05:30'
```

### [ ] q021 — How many hectares did we miss while spraying last month?

tenant `krishi` · expr · dev · ordered: False

Request: `{"metrics": ["missed_area_ha"], "timeRange": {"type": "relative", "token": "last_month"}}`

```sql
SELECT sum(s.planned_area_ha - (s.sprayed_area_ha - s.overlap_area_ha))
FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-10-01 00:00:00+05:30' AND f.started_at < '2026-11-01 00:00:00+05:30'
```

### [ ] q022 — Top 10 pilots by overlap area this year

tenant `krishi` · two_hop_top_n · dev · ordered: True

Request: `{"metrics": ["overlap_area_ha"], "dimensions": ["pilot_name"], "timeRange": {"type": "relative", "token": "this_year"}, "orderBy": {"by": "metric", "name": "overlap_area_ha", "direction": "desc"}, "limit": 10}`

```sql
SELECT p.name, sum(s.overlap_area_ha) AS o
FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id JOIN ops.pilots p ON p.id = f.pilot_id
WHERE f.started_at >= '2026-01-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30'
GROUP BY p.name ORDER BY o DESC, p.name ASC LIMIT 10
```

### [ ] q023 — Maintenance cost per month this year

tenant `krishi` · series_date · holdout · ordered: True

Request: `{"metrics": ["maintenance_cost_inr"], "timeGrain": "month", "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT date_trunc('month', performed_on::timestamp)::date AS period, sum(cost_inr) FROM ops.maintenance_events
WHERE performed_on >= DATE '2026-01-01' AND performed_on < DATE '2026-11-16' GROUP BY 1 ORDER BY 1
```

### [ ] q024 — Incidents by type for agri drones this year

tenant `krishi` · two_hop_filter · dev · ordered: False

Request: `{"metrics": ["incident_count"], "dimensions": ["incident_category"], "filters": [{"dimension": "drone_category", "op": "eq", "values": ["agri"]}], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT i.category, count(*) FROM ops.incidents i
JOIN ops.flights f ON f.id = i.flight_id JOIN ops.drones d ON d.id = f.drone_id
WHERE d.category = 'agri' AND i.occurred_at >= '2026-01-01 00:00:00+05:30' AND i.occurred_at < '2026-11-16 00:00:00+05:30' GROUP BY i.category
```

### [ ] q025 — What share of our flights were aborted last month?

tenant `krishi` · ratio_mixed · holdout · ordered: False

Request: `{"metrics": ["abort_rate_pct"], "timeRange": {"type": "relative", "token": "last_month"}}`

```sql
SELECT count(*) FILTER (WHERE status = 'aborted') * 100.0 / NULLIF(count(*), 0) FROM ops.flights
WHERE started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-01 00:00:00+05:30'
```

### [ ] q026 — Flight hours and number of completed flights by district this month

tenant `krishi` · multi_metric · dev · ordered: False

Request: `{"metrics": ["flight_hours", "flight_count"], "dimensions": ["district"], "timeRange": {"type": "relative", "token": "this_month"}}`

```sql
SELECT district, sum(duration_min) / 60.0, count(*) FROM ops.flights
WHERE status = 'completed' AND started_at >= '2026-11-01 00:00:00+05:30' AND started_at < '2026-11-16 00:00:00+05:30' GROUP BY district
```

### [ ] q027 — Average litres per hectare by chemical this year

tenant `krishi` · ratio_group · dev · ordered: False

Request: `{"metrics": ["litres_per_ha"], "dimensions": ["chemical"], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT s.chemical, sum(s.litres_used) / NULLIF(sum(s.sprayed_area_ha), 0)
FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-01-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30' GROUP BY s.chemical
```

### [ ] q028 — Top 3 crops by sprayed area last quarter

tenant `krishi` · top_n · holdout · ordered: True

Request: `{"metrics": ["sprayed_area_ha"], "dimensions": ["crop"], "timeRange": {"type": "relative", "token": "last_quarter"}, "orderBy": {"by": "metric", "name": "sprayed_area_ha", "direction": "desc"}, "limit": 3}`

```sql
SELECT s.crop, sum(s.sprayed_area_ha) AS a FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-07-01 00:00:00+05:30' AND f.started_at < '2026-10-01 00:00:00+05:30' GROUP BY s.crop ORDER BY a DESC, s.crop ASC LIMIT 3
```

### [ ] q029 — How many flights did we have by status this month?

tenant `krishi` · status_dim · dev · ordered: False

Request: `{"metrics": ["total_flight_count"], "dimensions": ["flight_status"], "timeRange": {"type": "relative", "token": "this_month"}}`

```sql
SELECT status, count(*) FROM ops.flights WHERE started_at >= '2026-11-01 00:00:00+05:30' AND started_at < '2026-11-16 00:00:00+05:30' GROUP BY status
```

### [ ] q030 — How many drones are active right now?

tenant `krishi` · non_time · holdout · ordered: False

Request: `{"metrics": ["active_drone_count"]}`

```sql
SELECT count(*) FROM ops.drones WHERE status = 'active'
```

### [ ] q031 — How many flights did we complete last month?

tenant `sahyadri` · tenant · dev · ordered: False

Request: `{"metrics": ["flight_count"], "timeRange": {"type": "relative", "token": "last_month"}}`

```sql
SELECT count(*) FROM ops.flights WHERE status = 'completed' AND started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-01 00:00:00+05:30'
```

### [ ] q032 — Flight hours by pilot this year

tenant `vidarbha` · tenant · dev · ordered: False

Request: `{"metrics": ["flight_hours"], "dimensions": ["pilot_name"], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT p.name, sum(f.duration_min) / 60.0 FROM ops.flights f JOIN ops.pilots p ON p.id = f.pilot_id
WHERE f.status = 'completed' AND f.started_at >= '2026-01-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30' GROUP BY p.name
```

### [ ] q033 — How many flights did we complete in Nasik last month?

tenant `krishi` · typo · holdout · ordered: False

Request: `{"metrics": ["flight_count"], "filters": [{"dimension": "district", "op": "eq", "values": ["Nasik"]}], "timeRange": {"type": "relative", "token": "last_month"}}`

```sql
SELECT count(*) FROM ops.flights WHERE status = 'completed' AND district = 'Nashik' AND started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-01 00:00:00+05:30'
```

### [ ] q034 — Flight hours in Jalgoan this year

tenant `krishi` · typo · dev · ordered: False

Request: `{"metrics": ["flight_hours"], "filters": [{"dimension": "district", "op": "eq", "values": ["Jalgoan"]}], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT sum(duration_min) / 60.0 FROM ops.flights WHERE status = 'completed' AND district = 'Jalgaon' AND started_at >= '2026-01-01 00:00:00+05:30' AND started_at < '2026-11-16 00:00:00+05:30'
```

### [ ] q035 — total flite hours last month

tenant `krishi` · typo · holdout · ordered: False

Request: `{"metrics": ["flight_hours"], "timeRange": {"type": "relative", "token": "last_month"}}`

```sql
SELECT sum(duration_min) / 60.0 FROM ops.flights WHERE status = 'completed' AND started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-01 00:00:00+05:30'
```

### [ ] q036 — sprayed area on sugercane this year

tenant `krishi` · typo · dev · ordered: False

Request: `{"metrics": ["sprayed_area_ha"], "filters": [{"dimension": "crop", "op": "eq", "values": ["sugercane"]}], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT sum(s.sprayed_area_ha) FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE s.crop = 'sugarcane' AND f.started_at >= '2026-01-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30'
```

### [ ] q037 — how'd Nashik do on spraying last month?

tenant `krishi` · casual · dev · ordered: False

Request: `{"metrics": ["sprayed_area_ha"], "filters": [{"dimension": "district", "op": "eq", "values": ["Nashik"]}], "timeRange": {"type": "relative", "token": "last_month"}}`

```sql
SELECT sum(s.sprayed_area_ha) FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.district = 'Nashik' AND f.started_at >= '2026-10-01 00:00:00+05:30' AND f.started_at < '2026-11-01 00:00:00+05:30'
```

### [ ] q038 — drones still flying?

tenant `krishi` · casual · holdout · ordered: False

Request: `{"metrics": ["active_drone_count"]}`

```sql
SELECT count(*) FROM ops.drones WHERE status = 'active'
```

### [ ] q039 — Completed flights each day this week

tenant `krishi` · series_day · dev · ordered: True

Request: `{"metrics": ["flight_count"], "timeGrain": "day", "timeRange": {"type": "relative", "token": "this_week"}}`

```sql
SELECT date_trunc('day', started_at AT TIME ZONE 'Asia/Kolkata')::date AS period, count(*) FROM ops.flights
WHERE status = 'completed' AND started_at >= '2026-11-09 00:00:00+05:30' AND started_at < '2026-11-16 00:00:00+05:30' GROUP BY 1 ORDER BY 1
```

### [ ] q040 — Flight hours by quarter this year

tenant `krishi` · series_quarter · holdout · ordered: True

Request: `{"metrics": ["flight_hours"], "timeGrain": "quarter", "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT date_trunc('quarter', started_at AT TIME ZONE 'Asia/Kolkata')::date AS period, sum(duration_min) / 60.0 FROM ops.flights
WHERE status = 'completed' AND started_at >= '2026-01-01 00:00:00+05:30' AND started_at < '2026-11-16 00:00:00+05:30' GROUP BY 1 ORDER BY 1
```

### [ ] q041 — Total flights of any status per year

tenant `vidarbha` · series_year · dev · ordered: True

Request: `{"metrics": ["total_flight_count"], "timeGrain": "year"}`

```sql
SELECT date_trunc('year', started_at AT TIME ZONE 'Asia/Kolkata')::date AS period, count(*) FROM ops.flights GROUP BY 1 ORDER BY 1
```

### [ ] q042 — How many flights have we completed today?

tenant `sahyadri` · single_value · dev · ordered: False

Request: `{"metrics": ["flight_count"], "timeRange": {"type": "relative", "token": "today"}}`

```sql
SELECT count(*) FROM ops.flights WHERE status = 'completed' AND started_at >= '2026-11-15 00:00:00+05:30' AND started_at < '2026-11-16 00:00:00+05:30'
```

### [ ] q043 — how many flights did we finish last year?

tenant `sahyadri` · casual · holdout · ordered: False

Request: `{"metrics": ["flight_count"], "timeRange": {"type": "relative", "token": "last_year"}}`

```sql
SELECT count(*) FROM ops.flights WHERE status = 'completed' AND started_at >= '2025-01-01 00:00:00+05:30' AND started_at < '2026-01-01 00:00:00+05:30'
```

### [ ] q044 — Distance flown in the past 30 days

tenant `sahyadri` · single_value · dev · ordered: False

Request: `{"metrics": ["distance_km"], "timeRange": {"type": "relative", "token": "last_n_days", "n": 30}}`

```sql
SELECT sum(distance_km) FROM ops.flights WHERE status = 'completed' AND started_at >= '2026-10-17 00:00:00+05:30' AND started_at < '2026-11-16 00:00:00+05:30'
```

### [ ] q045 — Spray coverage over the last 3 months

tenant `vidarbha` · ratio · holdout · ordered: False

Request: `{"metrics": ["spray_coverage_pct"], "timeRange": {"type": "relative", "token": "last_n_months", "n": 3}}`

```sql
SELECT sum(s.sprayed_area_ha - s.overlap_area_ha) * 100.0 / NULLIF(sum(s.planned_area_ha), 0)
FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-09-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30'
```

### [ ] q046 — Completed flights excluding training flights this year

tenant `vidarbha` · filter_not_in · dev · ordered: False

Request: `{"metrics": ["flight_count"], "filters": [{"dimension": "mission_type", "op": "not_in", "values": ["training"]}], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT count(*) FROM ops.flights WHERE status = 'completed' AND mission_type NOT IN ('training') AND started_at >= '2026-01-01 00:00:00+05:30' AND started_at < '2026-11-16 00:00:00+05:30'
```

### [ ] q047 — Incidents this year excluding minor ones

tenant `sahyadri` · filter_not_in · dev · ordered: False

Request: `{"metrics": ["incident_count"], "filters": [{"dimension": "incident_severity", "op": "not_in", "values": ["minor"]}], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT count(*) FROM ops.incidents WHERE severity NOT IN ('minor') AND occurred_at >= '2026-01-01 00:00:00+05:30' AND occurred_at < '2026-11-16 00:00:00+05:30'
```

### [ ] q048 — Flight hours for spray and survey missions last quarter

tenant `krishi` · filter_in · holdout · ordered: False

Request: `{"metrics": ["flight_hours"], "filters": [{"dimension": "mission_type", "op": "in", "values": ["spray", "survey"]}], "timeRange": {"type": "relative", "token": "last_quarter"}}`

```sql
SELECT sum(duration_min) / 60.0 FROM ops.flights
WHERE status = 'completed' AND mission_type IN ('spray', 'survey') AND started_at >= '2026-07-01 00:00:00+05:30' AND started_at < '2026-10-01 00:00:00+05:30'
```

### [ ] q049 — Planned spray area for cotton and soybean in August

tenant `vidarbha` · filter_in · dev · ordered: False

Request: `{"metrics": ["planned_area_ha"], "filters": [{"dimension": "crop", "op": "in", "values": ["cotton", "soybean"]}], "timeRange": {"type": "absolute", "from": "2026-08-01", "to": "2026-08-31"}}`

```sql
SELECT sum(s.planned_area_ha) FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE s.crop IN ('cotton', 'soybean') AND f.started_at >= '2026-08-01 00:00:00+05:30' AND f.started_at < '2026-09-01 00:00:00+05:30'
```

### [ ] q050 — Which crop had the lowest spray coverage this year?

tenant `krishi` · ascending · holdout · ordered: True

Request: `{"metrics": ["spray_coverage_pct"], "dimensions": ["crop"], "timeRange": {"type": "relative", "token": "this_year"}, "orderBy": {"by": "metric", "name": "spray_coverage_pct", "direction": "asc"}, "limit": 1}`

```sql
SELECT s.crop, sum(s.sprayed_area_ha - s.overlap_area_ha) * 100.0 / NULLIF(sum(s.planned_area_ha), 0) AS c
FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-01-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30' GROUP BY s.crop ORDER BY c ASC, s.crop ASC LIMIT 1
```

### [ ] q051 — Which pilot flew the least hours last quarter?

tenant `sahyadri` · ascending · dev · ordered: True

Request: `{"metrics": ["flight_hours"], "dimensions": ["pilot_name"], "timeRange": {"type": "relative", "token": "last_quarter"}, "orderBy": {"by": "metric", "name": "flight_hours", "direction": "asc"}, "limit": 1}`

```sql
SELECT p.name, sum(f.duration_min) / 60.0 AS h FROM ops.flights f JOIN ops.pilots p ON p.id = f.pilot_id
WHERE f.status = 'completed' AND f.started_at >= '2026-07-01 00:00:00+05:30' AND f.started_at < '2026-10-01 00:00:00+05:30'
GROUP BY p.name ORDER BY h ASC, p.name ASC LIMIT 1
```

### [ ] q052 — Districts ranked by fewest completed flights this year

tenant `vidarbha` · ascending · dev · ordered: True

Request: `{"metrics": ["flight_count"], "dimensions": ["district"], "timeRange": {"type": "relative", "token": "this_year"}, "orderBy": {"by": "metric", "name": "flight_count", "direction": "asc"}}`

```sql
SELECT district, count(*) AS n FROM ops.flights
WHERE status = 'completed' AND started_at >= '2026-01-01 00:00:00+05:30' AND started_at < '2026-11-16 00:00:00+05:30'
GROUP BY district ORDER BY n ASC, district ASC
```

### [ ] q053 — How many hectares did we actually cover last quarter?

tenant `krishi` · expr · holdout · ordered: False

Request: `{"metrics": ["effective_area_ha"], "timeRange": {"type": "relative", "token": "last_quarter"}}`

```sql
SELECT sum(s.sprayed_area_ha - s.overlap_area_ha) FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-07-01 00:00:00+05:30' AND f.started_at < '2026-10-01 00:00:00+05:30'
```

### [ ] q054 — Effective area covered by chemical this year

tenant `vidarbha` · expr_group · dev · ordered: False

Request: `{"metrics": ["effective_area_ha"], "dimensions": ["chemical"], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT s.chemical, sum(s.sprayed_area_ha - s.overlap_area_ha) FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-01-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30' GROUP BY s.chemical
```

### [ ] q055 — Planned spray area by crop this quarter

tenant `sahyadri` · group · holdout · ordered: False

Request: `{"metrics": ["planned_area_ha"], "dimensions": ["crop"], "timeRange": {"type": "relative", "token": "this_quarter"}}`

```sql
SELECT s.crop, sum(s.planned_area_ha) FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-10-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30' GROUP BY s.crop
```

### [ ] q056 — How many maintenance jobs by type this year?

tenant `krishi` · date_column · dev · ordered: False

Request: `{"metrics": ["maintenance_event_count"], "dimensions": ["maintenance_kind"], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT kind, count(*) FROM ops.maintenance_events WHERE performed_on >= DATE '2026-01-01' AND performed_on < DATE '2026-11-16' GROUP BY kind
```

### [ ] q057 — how many times did we service drones in July?

tenant `vidarbha` · casual · dev · ordered: False

Request: `{"metrics": ["maintenance_event_count"], "timeRange": {"type": "absolute", "from": "2026-07-01", "to": "2026-07-31"}}`

```sql
SELECT count(*) FROM ops.maintenance_events WHERE performed_on >= DATE '2026-07-01' AND performed_on < DATE '2026-08-01'
```

### [ ] q058 — Downtime hours per drone model this year

tenant `sahyadri` · join_group · holdout · ordered: False

Request: `{"metrics": ["downtime_hours"], "dimensions": ["drone_model"], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT d.model, sum(m.downtime_hours) FROM ops.maintenance_events m JOIN ops.drones d ON d.id = m.drone_id
WHERE m.performed_on >= DATE '2026-01-01' AND m.performed_on < DATE '2026-11-16' GROUP BY d.model
```

### [ ] q059 — Incidents by type last quarter

tenant `vidarbha` · group · dev · ordered: False

Request: `{"metrics": ["incident_count"], "dimensions": ["incident_category"], "timeRange": {"type": "relative", "token": "last_quarter"}}`

```sql
SELECT category, count(*) FROM ops.incidents WHERE occurred_at >= '2026-07-01 00:00:00+05:30' AND occurred_at < '2026-10-01 00:00:00+05:30' GROUP BY category
```

### [ ] q060 — Flights of every status by outcome last month

tenant `sahyadri` · status_dim · holdout · ordered: False

Request: `{"metrics": ["total_flight_count"], "dimensions": ["flight_status"], "timeRange": {"type": "relative", "token": "last_month"}}`

```sql
SELECT status, count(*) FROM ops.flights WHERE started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-01 00:00:00+05:30' GROUP BY status
```

### [ ] q061 — How many flights were aborted last quarter?

tenant `vidarbha` · single_value · dev · ordered: False

Request: `{"metrics": ["aborted_flight_count"], "timeRange": {"type": "relative", "token": "last_quarter"}}`

```sql
SELECT count(*) FROM ops.flights WHERE status = 'aborted' AND started_at >= '2026-07-01 00:00:00+05:30' AND started_at < '2026-10-01 00:00:00+05:30'
```

### [ ] q062 — Abort rate by district this year

tenant `sahyadri` · ratio_group · dev · ordered: False

Request: `{"metrics": ["abort_rate_pct"], "dimensions": ["district"], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT district, count(*) FILTER (WHERE status = 'aborted') * 100.0 / NULLIF(count(*), 0) FROM ops.flights
WHERE started_at >= '2026-01-01 00:00:00+05:30' AND started_at < '2026-11-16 00:00:00+05:30' GROUP BY district
```

### [ ] q063 — what's our average flight time this month?

tenant `vidarbha` · casual · holdout · ordered: False

Request: `{"metrics": ["avg_flight_duration_min"], "timeRange": {"type": "relative", "token": "this_month"}}`

```sql
SELECT avg(duration_min) FROM ops.flights WHERE status = 'completed' AND started_at >= '2026-11-01 00:00:00+05:30' AND started_at < '2026-11-16 00:00:00+05:30'
```

### [ ] q064 — How many pilots flew this quarter?

tenant `sahyadri` · distinct · dev · ordered: False

Request: `{"metrics": ["pilot_count"], "timeRange": {"type": "relative", "token": "this_quarter"}}`

```sql
SELECT count(DISTINCT pilot_id) FROM ops.flights WHERE status = 'completed' AND started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-16 00:00:00+05:30'
```

### [ ] q065 — Overlap area by crop last month

tenant `vidarbha` · group · holdout · ordered: False

Request: `{"metrics": ["overlap_area_ha"], "dimensions": ["crop"], "timeRange": {"type": "relative", "token": "last_month"}}`

```sql
SELECT s.crop, sum(s.overlap_area_ha) FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-10-01 00:00:00+05:30' AND f.started_at < '2026-11-01 00:00:00+05:30' GROUP BY s.crop
```

### [ ] q066 — how much did we miss spraying this year?

tenant `sahyadri` · casual · dev · ordered: False

Request: `{"metrics": ["missed_area_ha"], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT sum(s.planned_area_ha - (s.sprayed_area_ha - s.overlap_area_ha)) FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-01-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30'
```

### [ ] q067 — Litres of chemical used in Nagpur last quarter

tenant `vidarbha` · filter · dev · ordered: False

Request: `{"metrics": ["litres_used"], "filters": [{"dimension": "district", "op": "eq", "values": ["Nagpur"]}], "timeRange": {"type": "relative", "token": "last_quarter"}}`

```sql
SELECT sum(s.litres_used) FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.district = 'Nagpur' AND f.started_at >= '2026-07-01 00:00:00+05:30' AND f.started_at < '2026-10-01 00:00:00+05:30'
```

### [ ] q068 — Application rate per crop this year

tenant `sahyadri` · ratio_group · holdout · ordered: False

Request: `{"metrics": ["litres_per_ha"], "dimensions": ["crop"], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT s.crop, sum(s.litres_used) / NULLIF(sum(s.sprayed_area_ha), 0)
FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-01-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30' GROUP BY s.crop
```

## evals/followups.yaml (only the last turn is graded)

### [ ] f01 — "Flight hours by district last month" → "only Nashik and Jalgaon"

tenant `krishi` · dev

Final request: `{"metrics": ["flight_hours"], "dimensions": ["district"], "filters": [{"dimension": "district", "op": "in", "values": ["Nashik", "Jalgaon"]}], "timeRange": {"type": "relative", "token": "last_month"}}`

```sql
SELECT district, sum(duration_min) / 60.0 FROM ops.flights
WHERE status = 'completed' AND started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-01 00:00:00+05:30'
  AND district IN ('Nashik', 'Jalgaon')
GROUP BY district
```

### [ ] f02 — "Incidents by severity this year" → "show it month by month"

tenant `krishi` · dev

Final request: `{"metrics": ["incident_count"], "dimensions": ["incident_severity"], "timeGrain": "month", "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT severity, date_trunc('month', occurred_at AT TIME ZONE 'Asia/Kolkata')::date AS period, count(*) FROM ops.incidents
WHERE occurred_at >= '2026-01-01 00:00:00+05:30' AND occurred_at < '2026-11-16 00:00:00+05:30'
GROUP BY 1, 2
```

### [ ] f03 — "Completed flights last week" → "and the week before?"

tenant `krishi` · holdout

Final request: `{"metrics": ["flight_count"], "timeRange": {"type": "absolute", "from": "2026-10-26", "to": "2026-11-01"}}`

```sql
SELECT count(*) FROM ops.flights
WHERE status = 'completed' AND started_at >= '2026-10-26 00:00:00+05:30' AND started_at < '2026-11-02 00:00:00+05:30'
```

### [ ] f04 — "Sprayed area by crop this quarter" → "just the top 3"

tenant `krishi` · dev

Final request: `{"metrics": ["sprayed_area_ha"], "dimensions": ["crop"], "timeRange": {"type": "relative", "token": "this_quarter"}, "orderBy": {"by": "metric", "name": "sprayed_area_ha", "direction": "desc"}, "limit": 3}`

```sql
SELECT s.crop, sum(s.sprayed_area_ha) AS a FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-10-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30'
GROUP BY s.crop ORDER BY a DESC, s.crop ASC LIMIT 3
```

### [ ] f05 — "Maintenance cost by drone model this year" → "only repairs"

tenant `krishi` · holdout

Final request: `{"metrics": ["maintenance_cost_inr"], "dimensions": ["drone_model"], "filters": [{"dimension": "maintenance_kind", "op": "eq", "values": ["repair"]}], "timeRange": {"type": "relative", "token": "this_year"}}`

```sql
SELECT d.model, sum(m.cost_inr) FROM ops.maintenance_events m JOIN ops.drones d ON d.id = m.drone_id
WHERE m.performed_on >= DATE '2026-01-01' AND m.performed_on < DATE '2026-11-16' AND m.kind = 'repair'
GROUP BY d.model
```

### [ ] f06 — "What did each pilot do this month?" → "2"

tenant `sahyadri` · dev

Final request: `{"metrics": ["flight_count"], "dimensions": ["pilot_name"], "timeRange": {"type": "relative", "token": "this_month"}}`

```sql
SELECT p.name, count(*) FROM ops.flights f JOIN ops.pilots p ON p.id = f.pilot_id
WHERE f.status = 'completed' AND f.started_at >= '2026-11-01 00:00:00+05:30' AND f.started_at < '2026-11-16 00:00:00+05:30'
GROUP BY p.name
```

### [ ] f07 — "Sprayed hectares by crop in September" → "and the litres?"

tenant `vidarbha` · dev

Final request: `{"metrics": ["litres_used"], "dimensions": ["crop"], "timeRange": {"type": "absolute", "from": "2026-09-01", "to": "2026-09-30"}}`

```sql
SELECT s.crop, sum(s.litres_used) FROM ops.spray_jobs s JOIN ops.flights f ON f.id = s.flight_id
WHERE f.started_at >= '2026-09-01 00:00:00+05:30' AND f.started_at < '2026-10-01 00:00:00+05:30'
GROUP BY s.crop
```

### [ ] f08 — "Completed flights in Nashik last month" → "what about Ahmednagr"

tenant `krishi` · holdout

Final request: `{"metrics": ["flight_count"], "filters": [{"dimension": "district", "op": "eq", "values": ["Ahmednagr"]}], "timeRange": {"type": "relative", "token": "last_month"}}`

```sql
SELECT count(*) FROM ops.flights
WHERE status = 'completed' AND district = 'Ahmednagar'
  AND started_at >= '2026-10-01 00:00:00+05:30' AND started_at < '2026-11-01 00:00:00+05:30'
```

### [ ] f09 — "Incidents by type last month" → "same for last quarter"

tenant `sahyadri` · dev

Final request: `{"metrics": ["incident_count"], "dimensions": ["incident_category"], "timeRange": {"type": "relative", "token": "last_quarter"}}`

```sql
SELECT category, count(*) FROM ops.incidents
WHERE occurred_at >= '2026-07-01 00:00:00+05:30' AND occurred_at < '2026-10-01 00:00:00+05:30'
GROUP BY category
```

### [ ] f10 — "Flight hours in Wardha this month" → "for all districts"

tenant `vidarbha` · holdout

Final request: `{"metrics": ["flight_hours"], "timeRange": {"type": "relative", "token": "this_month"}}`

```sql
SELECT sum(duration_min) / 60.0 FROM ops.flights
WHERE status = 'completed' AND started_at >= '2026-11-01 00:00:00+05:30' AND started_at < '2026-11-16 00:00:00+05:30'
```
