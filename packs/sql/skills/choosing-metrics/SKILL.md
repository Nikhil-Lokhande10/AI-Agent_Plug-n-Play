---
name: choosing-metrics
description: How the Database Q&A pack maps a plain-language question to approved metrics and dimensions.
---

# Choosing metrics

- Every answer comes from a metric in the deployment's semantic layer. The planner never writes SQL.
- Grouping words ("by district", "per pilot") become dimensions; restrictions ("in Nashik", "spray flights") become filters.
- Values are matched against the asking organisation's own values only. Close misspellings are corrected with a note; anything else triggers a clarification listing that organisation's values.
- Metrics marked as current counts (for example "Active drones") cannot be filtered by date.
- Metrics from different areas (flights, spraying, incidents, maintenance) cannot be combined in one answer.
