# Chat Web App Usability Plan & Playground Migration Guide

Covers Phase 3 Wave 1 (`T3.06–T3.08`, `T3.03`) usability verification and the migration path from the Milestone 1 developer playground (`/dev/playground`) to the production chat web application (`apps/web`).

---

## 1. Playground → Chat App Migration (`/dev/playground` → `apps/web`)

| Capability | Legacy `/dev/playground` (`apps/core/public/dev/`) | Production Chat App (`apps/web`) |
|---|---|---|
| Thread & history | Single ephemeral conversation lost on reload | Persistent sidebar (`GET/POST/PATCH/DELETE /runtime/v1/conversations`), search (`?query=`), and reload via `?c=<id>` |
| Authentication | `X-Dev-Tenant` / `X-Dev-User` headers only | Production bearer sessions (`POST /runtime/v1/sessions`, kept strictly in memory) + dev workspace switcher on loopback |
| Streaming & Stop | Reads SSE blocks, ignores `step` events, no cancel | Full SSE parser (`run.started`, `step`, `block`, terminal events), `<= 2 s` `Stop` button (`POST /runs/:id/cancel`), and dropped-stream polling recovery (`GET /runs/:id`) |
| Block rendering | Basic HTML table, KPI, Vega-Lite chart, SQL, provenance | Safe Markdown (`react-markdown`) with `origin: "general"` badge (`T3.09`), sortable/paginated table + CSV export, KPI delta + SVG sparkline, CSP-safe Vega-Lite chart (`vega-interpreter`), MapLibre GL map (`T3.03`), SQL with `$n` placeholders, provenance, clarification buttons, and write confirmation cards (`T4.02`) |
| Turn controls | None | Edit & resend, Regenerate (`replacesRunId`), and thumbs up/down feedback with optional comment (`PUT/DELETE /runs/:id/feedback`) feeding the admin review queue (`T3.11`/`T3.13`) |
| Accessibility | Unaudited dev utility | Landmarks, keyboard navigation, ARIA labels, light/dark themes, and automated `axe-core` verification |

### Running `apps/web` locally against `apps/core`

1. Start the core server (`http://127.0.0.1:3000`):
   ```bash
   pnpm dev
   ```
2. Start the chat app dev server (`http://127.0.0.1:5173`, proxying `/runtime`, `/dev`, and `/health` to `:3000`):
   ```bash
   pnpm --filter @wingman/web dev
   ```
3. `/dev/playground` remains available in `devMode` as a zero-build diagnostic harness for inspecting raw server streams, while all product demos and user sessions use `apps/web`.

---

## 2. Five-User Usability Test Protocol (`T3.08`, NFR-16)

### Participants & Setup

- **Participants (5):** 2 operations analysts, 1 finance/reporting lead, 1 customer support manager, 1 non-technical executive (none involved in building Wingman).
- **Environment:** `apps/web` connected to a seeded multi-tenant workspace with local GPU model (`qwen2.5-coder:7b` or `phi4-mini`), keyboard and mouse available, screen recording (no confidential data).

### Five Core Tasks

1. **First-time orientation & starter question:** From an empty chat, pick a starter question and identify the time window and data source ("As of …") from the answer.
2. **Comparison & table exploration:** Ask a period-over-period comparison question, sort a multi-row breakdown table by the primary measure descending, and download the CSV.
3. **Ambiguity & follow-up:** Ask an ambiguous filter question that triggers a clarification card, resolve it via an option button, then ask a follow-up question.
4. **Stop, edit & regenerate:** Start a question, press **Stop** mid-run, then use **Edit & resend** on the previous turn to refine the time range.
5. **General vs data distinction & feedback:** Ask one general concept question (e.g., *"What does CAGR mean?"*), verify the participant notices the *"General answer — not from your data"* badge, and leave thumbs-down feedback with a short comment on any turn.

### Pass Criteria & Built-In Mitigations

| Criterion | Target | UI Design Verification |
|---|---|---|
| Task completion without facilitator hints | `>= 4 / 5` users per task | Starter chips appear immediately on empty threads; clarification options are single-click buttons |
| Zero confusion between general knowledge and tenant data | `5 / 5` users | `origin: "general"` renders an explicit warning-toned badge above the text block and omits SQL/provenance blocks |
| Stop responsiveness | Perceived immediate (`<= 2 s`) | **Stop** button replaces **Send** during active runs, invokes `POST /runs/:id/cancel` and aborts `fetch` immediately |
| Keyboard-only completion | 100% of interactive controls reachable | Verified via native `<button>`, `<input>`, `<select>`, `<details>` elements, `:focus-visible` outlines, and `axe-core` test suite |
