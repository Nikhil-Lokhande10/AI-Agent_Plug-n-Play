# STOP 1 — SSE transcript (real model: Ollama qwen2.5-coder:7b, tenant krishi)

Captured 2026-11-26T12:42Z from `pnpm dev` with the commands in 01 §16.3. Keep-alive comments trimmed; long JSON lines are complete.

## "How many flights did we complete last month?"

```text
id: 1
event: run.started
data: {"runId":"01a217e0-fbd5-7431-b241-769c457464cb","conversationId":"01a217e0-fabd-72c3-83c5-9c9f144da038"}

id: 2
event: block
data: {"runId":"01a217e0-fbd5-7431-b241-769c457464cb","block":{"type":"text","text":"Completed flights, 1–31 Oct 2026: 322."}}

id: 3
event: block
data: {"runId":"01a217e0-fbd5-7431-b241-769c457464cb","block":{"type":"kpi","label":"Completed flights","value":322,"unit":null,"formatted":"322"}}

id: 4
event: block
data: {"runId":"01a217e0-fbd5-7431-b241-769c457464cb","block":{"type":"sql","dialect":"postgresql","sql":"SELECT COUNT(f.\"id\") AS \"flight_count\"\nFROM \"ops\".\"flights\" AS f\nWHERE f.\"operator_id\" = current_setting('app.tenant')::uuid\n  AND f.\"status\" = $1::text\n  AND f.\"started_at\" >= $2::timestamptz\n  AND f.\"started_at\" < $3::timestamptz","params":[{"position":1,"value":"completed","note":"metric filter"},{"position":2,"value":"2026-10-01T00:00:00+05:30","note":"from (inclusive)"},{"position":3,"value":"2026-11-01T00:00:00+05:30","note":"to (exclusive)"}],"explanation":"Calculates number of completed flights, for 1–31 Oct 2026, in your organisation only."}}

id: 5
event: block
data: {"runId":"01a217e0-fbd5-7431-b241-769c457464cb","block":{"type":"provenance","asOf":"2026-11-26T18:13:26+05:30","source":"demo_ops","semanticLayerVersion":"2026-11-26.1","metrics":["flight_count"],"notes":[]}}

id: 6
event: run.completed
data: {"runId":"01a217e0-fbd5-7431-b241-769c457464cb","outcome":"answered","timings":{"planMs":56187,"queryMs":15,"totalMs":56493},"llm":{"calls":1,"inputTokens":2346,"outputTokens":66,"provider":"ollama","model":"qwen2.5-coder:7b"}}

```

## "Spray coverage percentage by crop this year"

```text
id: 1
event: run.started
data: {"runId":"01a217e1-dac1-7888-bcb9-277731136bda","conversationId":"01a217e1-d9b7-74fa-bd63-1989d069ce31"}

id: 2
event: block
data: {"runId":"01a217e1-dac1-7888-bcb9-277731136bda","block":{"type":"text","text":"Spray coverage by crop, 1 Jan–26 Nov 2026. 8 rows. Highest: sugarcane (91.5%)."}}

id: 3
event: block
data: {"runId":"01a217e1-dac1-7888-bcb9-277731136bda","block":{"type":"table","datasetId":"ds_01a217e1-f808-769b-8afb-fc448004b8a3","columns":[{"key":"crop","label":"Crop","kind":"dimension","dataType":"string","unit":null,"decimals":null},{"key":"spray_coverage_pct","label":"Spray coverage","kind":"measure","dataType":"number","unit":"%","decimals":1}],"rows":[["sugarcane",91.54889630013595],["paddy",91.37699196063285],["grapes",90.83598328559039],["cotton",90.75346072385588],["soybean",90.5617115581316],["onion",90.5160656410858],["wheat",90.0681350023768],["gram",89.21137496335386]],"rowCount":8,"truncated":false}}

id: 4
event: block
data: {"runId":"01a217e1-dac1-7888-bcb9-277731136bda","block":{"type":"sql","dialect":"postgresql","sql":"SELECT s.\"crop\" AS \"crop\",\n       ((SUM((s.\"sprayed_area_ha\" - s.\"overlap_area_ha\")))::numeric * 100 / NULLIF((SUM(s.\"planned_area_ha\"))::numeric, 0)) AS \"spray_coverage_pct\"\nFROM \"ops\".\"spray_jobs\" AS s\nJOIN \"ops\".\"flights\" AS f ON s.\"flight_id\" = f.\"id\"\nWHERE s.\"operator_id\" = current_setting('app.tenant')::uuid\n  AND f.\"operator_id\" = current_setting('app.tenant')::uuid\n  AND f.\"started_at\" >= $1::timestamptz\n  AND f.\"started_at\" < $2::timestamptz\nGROUP BY 1\nORDER BY 2 DESC NULLS LAST, 1 ASC\nLIMIT $3::int","params":[{"position":1,"value":"2026-01-01T00:00:00+05:30","note":"from (inclusive)"},{"position":2,"value":"2026-11-27T00:00:00+05:30","note":"to (exclusive)"},{"position":3,"value":"1001","note":"row limit"}],"explanation":"Calculates covered area as a percentage of planned area, grouped by crop, for 1 Jan–26 Nov 2026, in your organisation only."}}

id: 5
event: block
data: {"runId":"01a217e1-dac1-7888-bcb9-277731136bda","block":{"type":"provenance","asOf":"2026-11-26T18:13:34+05:30","source":"demo_ops","semanticLayerVersion":"2026-11-26.1","metrics":["spray_coverage_pct"],"notes":[]}}

id: 6
event: block
data: {"runId":"01a217e1-dac1-7888-bcb9-277731136bda","block":{"type":"chart","datasetId":"ds_01a217e1-f808-769b-8afb-fc448004b8a3","library":"vega-lite","spec":{"$schema":"https://vega.github.io/schema/vega-lite/v6.json","data":{"name":"dataset"},"width":"container","mark":{"type":"bar"},"encoding":{"y":{"field":"crop","type":"nominal","title":"Crop","sort":"-x"},"x":{"field":"spray_coverage_pct","type":"quantitative","title":"Spray coverage (%)","axis":{"format":".1f"}}}}}}

id: 7
event: run.completed
data: {"runId":"01a217e1-dac1-7888-bcb9-277731136bda","outcome":"answered","timings":{"planMs":7464,"queryMs":23,"totalMs":7553},"llm":{"calls":1,"inputTokens":2344,"outputTokens":69,"provider":"ollama","model":"qwen2.5-coder:7b"}}

```

## "Flight hours by district last month"

```text
id: 1
event: run.started
data: {"runId":"01a217e1-fa9b-725f-ab24-adbf5b262120","conversationId":"01a217e1-f985-73e1-be77-da52e7abd9f0"}

id: 2
event: block
data: {"runId":"01a217e1-fa9b-725f-ab24-adbf5b262120","block":{"type":"text","text":"Flight hours by district, 1–31 Oct 2026. 3 rows. Highest: Nashik (69.9 h)."}}

id: 3
event: block
data: {"runId":"01a217e1-fa9b-725f-ab24-adbf5b262120","block":{"type":"table","datasetId":"ds_01a217e2-16f7-7a52-a8b5-6c2d197f56d6","columns":[{"key":"district","label":"District","kind":"dimension","dataType":"string","unit":null,"decimals":null},{"key":"flight_hours","label":"Flight hours","kind":"measure","dataType":"number","unit":"h","decimals":1}],"rows":[["Nashik",69.89],["Ahmednagar",27.188333333333333],["Jalgaon",20.77166666666667]],"rowCount":3,"truncated":false}}

id: 4
event: block
data: {"runId":"01a217e1-fa9b-725f-ab24-adbf5b262120","block":{"type":"sql","dialect":"postgresql","sql":"SELECT f.\"district\" AS \"district\",\n       (SUM(f.\"duration_min\"))::numeric / 60 AS \"flight_hours\"\nFROM \"ops\".\"flights\" AS f\nWHERE f.\"operator_id\" = current_setting('app.tenant')::uuid\n  AND f.\"status\" = $1::text\n  AND f.\"started_at\" >= $2::timestamptz\n  AND f.\"started_at\" < $3::timestamptz\nGROUP BY 1\nORDER BY 2 DESC NULLS LAST, 1 ASC\nLIMIT $4::int","params":[{"position":1,"value":"completed","note":"metric filter"},{"position":2,"value":"2026-10-01T00:00:00+05:30","note":"from (inclusive)"},{"position":3,"value":"2026-11-01T00:00:00+05:30","note":"to (exclusive)"},{"position":4,"value":"1001","note":"row limit"}],"explanation":"Calculates total duration of completed flights, in hours, grouped by district, for 1–31 Oct 2026, in your organisation only."}}

id: 5
event: block
data: {"runId":"01a217e1-fa9b-725f-ab24-adbf5b262120","block":{"type":"provenance","asOf":"2026-11-26T18:13:42+05:30","source":"demo_ops","semanticLayerVersion":"2026-11-26.1","metrics":["flight_hours"],"notes":[]}}

id: 6
event: block
data: {"runId":"01a217e1-fa9b-725f-ab24-adbf5b262120","block":{"type":"chart","datasetId":"ds_01a217e2-16f7-7a52-a8b5-6c2d197f56d6","library":"vega-lite","spec":{"$schema":"https://vega.github.io/schema/vega-lite/v6.json","data":{"name":"dataset"},"width":"container","mark":{"type":"bar"},"encoding":{"y":{"field":"district","type":"nominal","title":"District","sort":"-x"},"x":{"field":"flight_hours","type":"quantitative","title":"Flight hours (h)"}}}}}

id: 7
event: run.completed
data: {"runId":"01a217e1-fa9b-725f-ab24-adbf5b262120","outcome":"answered","timings":{"planMs":7243,"queryMs":9,"totalMs":7265},"llm":{"calls":1,"inputTokens":2343,"outputTokens":67,"provider":"ollama","model":"qwen2.5-coder:7b"}}

```

## "only Nashik and Jalgaon"

```text
id: 1
event: run.started
data: {"runId":"01a217e2-183a-714c-bcd8-1f8f437f1366","conversationId":"01a217e1-f985-73e1-be77-da52e7abd9f0"}

id: 2
event: block
data: {"runId":"01a217e2-183a-714c-bcd8-1f8f437f1366","block":{"type":"text","text":"Flight hours by district in Nashik and Jalgaon, 1–31 Oct 2026. 2 rows. Highest: Nashik (69.9 h)."}}

id: 3
event: block
data: {"runId":"01a217e2-183a-714c-bcd8-1f8f437f1366","block":{"type":"table","datasetId":"ds_01a217e2-41b2-71c9-9553-fbf5b8b77115","columns":[{"key":"district","label":"District","kind":"dimension","dataType":"string","unit":null,"decimals":null},{"key":"flight_hours","label":"Flight hours","kind":"measure","dataType":"number","unit":"h","decimals":1}],"rows":[["Nashik",69.89],["Jalgaon",20.77166666666667]],"rowCount":2,"truncated":false}}

id: 4
event: block
data: {"runId":"01a217e2-183a-714c-bcd8-1f8f437f1366","block":{"type":"sql","dialect":"postgresql","sql":"SELECT f.\"district\" AS \"district\",\n       (SUM(f.\"duration_min\"))::numeric / 60 AS \"flight_hours\"\nFROM \"ops\".\"flights\" AS f\nWHERE f.\"operator_id\" = current_setting('app.tenant')::uuid\n  AND f.\"status\" = $1::text\n  AND f.\"started_at\" >= $2::timestamptz\n  AND f.\"started_at\" < $3::timestamptz\n  AND f.\"district\" = ANY($4::text[])\nGROUP BY 1\nORDER BY 2 DESC NULLS LAST, 1 ASC\nLIMIT $5::int","params":[{"position":1,"value":"completed","note":"metric filter"},{"position":2,"value":"2026-10-01T00:00:00+05:30","note":"from (inclusive)"},{"position":3,"value":"2026-11-01T00:00:00+05:30","note":"to (exclusive)"},{"position":4,"value":"Nashik, Jalgaon","note":"District"},{"position":5,"value":"1001","note":"row limit"}],"explanation":"Calculates total duration of completed flights, in hours, grouped by district, where district is one of Nashik and Jalgaon, for 1–31 Oct 2026, in your organisation only."}}

id: 5
event: block
data: {"runId":"01a217e2-183a-714c-bcd8-1f8f437f1366","block":{"type":"provenance","asOf":"2026-11-26T18:13:53+05:30","source":"demo_ops","semanticLayerVersion":"2026-11-26.1","metrics":["flight_hours"],"notes":[]}}

id: 6
event: block
data: {"runId":"01a217e2-183a-714c-bcd8-1f8f437f1366","block":{"type":"chart","datasetId":"ds_01a217e2-41b2-71c9-9553-fbf5b8b77115","library":"vega-lite","spec":{"$schema":"https://vega.github.io/schema/vega-lite/v6.json","data":{"name":"dataset"},"width":"container","mark":{"type":"bar"},"encoding":{"y":{"field":"district","type":"nominal","title":"District","sort":"-x"},"x":{"field":"flight_hours","type":"quantitative","title":"Flight hours (h)"}}}}}

id: 7
event: run.completed
data: {"runId":"01a217e2-183a-714c-bcd8-1f8f437f1366","outcome":"answered","timings":{"planMs":10581,"queryMs":11,"totalMs":10632},"llm":{"calls":1,"inputTokens":2399,"outputTokens":86,"provider":"ollama","model":"qwen2.5-coder:7b"}}

```
