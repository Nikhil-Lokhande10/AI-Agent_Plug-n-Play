# Chat runtime API v1

Contract for the chat app (`apps/web`, T3.06–T3.08) and the widget (T3.12). Owner: Claude (server, schemas). Consumer: Antigravity (UI).

- **Schemas:** `packages/shared/src/runtime-api.ts` (TypeBox; exported from `@wingman/shared`). Blocks and problems: `packages/shared/src/blocks.ts`, `errors.ts`.
- **Fixtures:** `docs/contracts/runtime-v1/*.json`. Every fixture is validated against its schema by `packages/shared/test/runtime-api.test.ts`, so a fixture that drifts from the schema fails `pnpm test`. Build the UI and its mock against these.
- **Status:** contract merged in Wave 0; the server side is implemented (Wave 1, `claude/T3.06-runtime-server-apis`) and tested end to end in `apps/core/test/runtime-api.int.test.ts`. See §5 for the one known gap.

The chat app should import **types only**: `import type { Turn, RuntimeEvent } from '@wingman/shared'`. Types erase at build time, so nothing from the server package reaches the browser bundle.

---

## 1. General rules

| Rule | Detail |
|---|---|
| Base path | `/runtime/v1`, same origin as the chat app (the core serves it) |
| Authentication | **Dev:** headers `X-Dev-Tenant: <slug>` and `X-Dev-User: <ref>` (dev mode on loopback only, 01 §17). **Production:** `Authorization: Bearer <session token>` from `POST /runtime/v1/sessions` (`docs/contracts/identity-v1.md`); when production identity is configured, the dev headers are ignored. How the assertion reaches the app or widget is T3.12. Keep the token in memory, never in `localStorage`. No cookies, so no CSRF handling is needed. On `401`, get a fresh assertion and exchange it again |
| Who sees what | A user sees only their own conversations in their own tenant. Anything else is `404 NOT_FOUND` (never 403, so existence is not revealed) |
| Bodies | JSON, `content-type: application/json`, ≤ 4 KB. Unknown properties are rejected (`400 INPUT_INVALID`) |
| Errors | `application/problem+json` (RFC 9457): `{ type, title, status, code, detail? }`. Branch on `code`, never on `title` or `detail` text. Codes: `packages/shared/src/errors.ts` |
| Times | ISO 8601 instants with an offset (`2026-11-15T15:00:00Z`). Format them in the user's locale; `GET /me` gives the tenant locale |
| IDs | UUIDv7 strings |
| Numbers in blocks | Already formatted where a block has a `formatted` field (KPI) or a sentence (text). Tables carry raw values plus column `unit`/`decimals`/`valueLabels`; format with `Intl.NumberFormat(locale)` and show labels for raw values |
| Versioning | Additive changes stay in v1: new optional fields, new event names, new block types. **The UI must ignore unknown events and show unknown block types as nothing (or a small "unsupported content" note).** Breaking changes go to `/runtime/v2` |

## 2. Endpoints

| # | Method | Path | Body / query | Success | Schema (request → response) |
|---|---|---|---|---|---|
| 1 | GET | `/me` | — | 200 | → `MeResponseSchema` |
| 2 | GET | `/starters` | — | 200 | → `StartersResponseSchema` |
| 3 | GET | `/conversations` | `?query=&cursor=&limit=` | 200 | `ListConversationsQuerySchema` → `ListConversationsResponseSchema` |
| 4 | POST | `/conversations` | `{}` | 201 | → `CreateConversationResponseSchema` |
| 5 | GET | `/conversations/:id` | — | 200 | → `ConversationDetailSchema` |
| 6 | PATCH | `/conversations/:id` | `{ title }` | 200 | `RenameConversationBodySchema` → `ConversationSummarySchema` |
| 7 | DELETE | `/conversations/:id` | — | 204 | — |
| 8 | POST | `/conversations/:id/messages` | `{ text, replacesRunId?, model? }` + `Accept: text/event-stream` | 200 SSE | `SendMessageBodySchema` → stream of `RuntimeEventSchema` |
| 9 | GET | `/runs/:runId` | — | 200 | → `TurnSchema` |
| 10 | POST | `/runs/:runId/cancel` | `{}` | 202 | — |
| 11 | PUT | `/runs/:runId/feedback` | `{ rating, comment }` | 204 | `FeedbackSchema` |
| 12 | DELETE | `/runs/:runId/feedback` | — | 204 | — |
| 13 | POST | `/sessions` | `{ assertion }` | 201 | `CreateSessionBodySchema` → `SessionResponseSchema` (identity-v1 §4) |
| 14 | DELETE | `/sessions/current` | — | 204 | — (identity-v1 §4) |
| 15 | POST | `/confirmations/:id/approve` | — | 200 `{ status, blocks }` | T4.02: runs the write once with exactly the shown `args` |
| 16 | POST | `/confirmations/:id/deny` | — | 200 `{ status: "denied", blocks: [] }` | T4.02 |

### 2.1 `GET /me`

Tenant slug, display name and locale, and the user ref. Use the locale for all number and date formatting. Fixture: `me.json`.

### 2.2 `GET /starters`

Up to 6 starter questions for an empty conversation, taken from the `examples` of the tenant's semantic layer (11 §2.1). Clicking one sends it as a message. Fixture: `starters.json`.

### 2.3 `GET /conversations` (list and search)

- Ordered by `updatedAt` descending, then `id`. `limit` 1–100, default 30.
- `nextCursor` is opaque; pass it back as `cursor` for the next page; `null` means the end.
- `query` (1–200 chars) filters to conversations whose title or any stored question contains it, case-insensitively. It is matched as plain text (no wildcards). When the server does not store question text (`WINGMAN_STORE_QUESTION_TEXT=false`), only titles are searched.
- Deleted conversations never appear.
- `title` is `null` until the first question is stored, then the first 80 characters of it, until the user renames it. Show "New conversation" for `null`.
- Fixture: `conversations.list.json`.

### 2.4 `POST /conversations`

Creates an empty conversation: `201 { conversationId }`. (Existing Milestone 1 endpoint.) Fixture: `conversation.created.json`.

### 2.5 `GET /conversations/:id` (history after a refresh)

The conversation and its turns, oldest first. A turn is one question and everything the server sent for it: `runId`, `question` (null if question text is not stored), `createdAt`, `finishedAt`, `status`, `outcome`, `blocks` (the same blocks the stream sent, in the same order) and the user's `feedback`. Turns replaced by a regenerate or edit (§2.8) are not listed. A turn with `status: running` is still streaming in another tab: poll `GET /runs/:runId` (§2.9). Fixture: `conversation.detail.json`.

### 2.6 `PATCH /conversations/:id` (rename)

`{ title }`, 1–120 characters after trimming. Returns the updated summary.

### 2.7 `DELETE /conversations/:id`

Soft delete: the conversation disappears from list, search and detail (later calls give 404). A running run in it is cancelled first. The audit trail is kept.

### 2.8 `POST /conversations/:id/messages` (ask; streaming)

Request `{ text, replacesRunId?, model? }`, header `Accept: text/event-stream` (otherwise `406`). `text` is 1–500 characters.

- **Clarification answers:** when the last turn ended with a `clarification` block, send the chosen option's text exactly as shown (or its 1-based number). The server resolves it; for value choices it runs the stored request without a model call.
- **Model:** `model` is an id from `GET /runtime/v1/models` → `{ models: [{ id, size, vision, default }] }`; anything else is `INPUT_INVALID`. The list is `WINGMAN_LLM_MODELS` when set, otherwise every chat model the configured Ollama has. All share the configured base URL, so the locality rules do not change.
- **Regenerate:** send the same question text with `replacesRunId` = the latest turn's `runId`.
- **Edit and resend:** send the new text with `replacesRunId` = the latest turn's `runId`.
- In both cases the server answers with the conversation context as it was **before** the replaced run, and the replaced turn drops out of the history. Only the latest finished turn can be replaced; otherwise `400 INPUT_INVALID`.
- One active run per conversation: a second request while one runs gets `409 LIMIT_EXCEEDED`.
- Errors **before** the stream starts (validation, 404, 409, 406) come back as a normal problem response. Errors **after** it starts come as `run.failed` events.

The response is `text/event-stream` (§3).

### 2.9 `GET /runs/:runId`

One turn, with the same shape as in §2.5. Use it to recover after a dropped connection: poll every 1–2 s until `status` is not `running`, then render its blocks. Fixture: `run.json`.

### 2.10 `POST /runs/:runId/cancel` (stop)

- Returns `202` at once.
- Within **2 s** the server aborts the model call and the database query, releases the conversation's run lock, sets the run to `cancelled`, and the open stream ends with `run.cancelled`.
- Cancelling a run that has already finished is a no-op: still `202`.
- Closing the stream (aborting the `fetch`) also cancels the run, but the button should call this endpoint so the outcome is certain.
- A cancelled turn has `status: cancelled`, `outcome: null` and whatever blocks were sent before the cancel.

### 2.11 `PUT /runs/:runId/feedback`, `DELETE /runs/:runId/feedback`

`{ rating: 'up' | 'down', comment: string | null }` (comment ≤ 1000 characters). One feedback per run and user; `PUT` replaces it, `DELETE` clears it. Feedback goes to the admin review queue (T3.11). Only finished runs (`done`, `failed`) accept feedback; otherwise `400 INPUT_INVALID`.

## 3. Server-sent events (endpoint 8)

Wire format: each event is `id: <n>` (counter from 1), `event: <name>`, one line of JSON `data: …`, then a blank line. A comment line `: keep-alive` arrives every 15 s; ignore it. Read the stream with `fetch` and a `ReadableStream` (not `EventSource`, which cannot send a POST body or an `Authorization` header).

| Event | `data` | When |
|---|---|---|
| `run.started` | `{ runId, conversationId }` | First event, always |
| `step` | `{ runId, stepId, kind: 'plan' \| 'tool', name, status: 'started' \| 'ok' \| 'error' \| 'cancelled', durationMs }` | Activity for the tool panel. Each `stepId` sends `started` first, then exactly one of the other statuses with `durationMs`. `name` is the tool name for `tool` steps (e.g. `query_metric`) and `planner` for `plan` steps |
| `block` | `{ runId, block }` | Content, in display order. Block types: `text`, `kpi`, `table`, `chart`, `sql`, `provenance`, `clarification`, `refusal`, `error` |
| `run.completed` | `{ runId, outcome, timings, llm }` | Terminal. `outcome`: `answered` \| `clarified` \| `refused` \| `failed` |
| `run.failed` | `{ runId, problem }` | Terminal. An `error` block with the same problem comes just before it |
| `run.cancelled` | `{ runId }` | Terminal, after a cancel |

Exactly one terminal event per stream; the server closes the stream after it. If the stream ends with no terminal event, the connection dropped: recover with §2.9.

### 3.1 Rendering notes

- `chart.spec` is Vega-Lite and refers to its data by name `dataset`; bind it to the rows of the `table` block with the same `datasetId`. Charts arrive after the table and provenance blocks.
- `kpi.delta` (period comparison) holds the previous value, the change and `changeKind`: `percent` → show `+4.2%`; `points` → show `+1.3 pts`.
- `table` columns may carry `valueLabels`: show the label for a raw value. `truncated: true` means more rows exist than were returned; say so under the table.
- `sql` shows the SQL with `$n` placeholders and a parameter list. Never substitute the values into the SQL text for display.
- `text` is plain text, never HTML. Render it as text (or through the safe Markdown renderer with HTML disabled). A text block with `origin: "general"` (T3.09, ADR-125) was written by the model from general knowledge: show it labelled, e.g. "General answer, not from your data".
- `clarification.options` are buttons that send the option text (§2.8).
- `confirmation` (T4.02): a card showing `title`, `risk` and **every field of `args` exactly** (this is what will be sent), with Approve / Deny buttons calling endpoints 15/16 before `expiresAt` (10 min). A second click gets `404`; arguments changed after display give `403 FORBIDDEN` and nothing is sent. Render the approval's returned blocks under the card.

## 4. Error codes the UI should handle

| Code | Status | UI |
|---|---|---|
| `UNAUTHENTICATED`, `TENANT_UNKNOWN` | 401 | Session ended: ask the host to sign in again |
| `NOT_FOUND` | 404 | Conversation or run gone: drop it from the sidebar |
| `INPUT_INVALID` | 400 | Show `detail` under the input box |
| `LIMIT_EXCEEDED` | 409 | A run is already active: keep the stop button |
| `SOURCE_UNAVAILABLE` | 503 | "The data source is unavailable right now" |
| `QUERY_TOO_EXPENSIVE` | 422 | Show `detail` (it suggests a shorter period or a filter) |
| anything else | | Generic error card with `title` |

## 5. Implementation status

All endpoints work as described. On cancel the run stops, the stream ends with `run.cancelled` within 2 s, the model request is aborted and the running database statement is cancelled on the server (`pg_cancel_backend`), so nothing keeps working in the background.

The dev playground (`/dev/playground`) is a working reference client for the stream; it ignores `step` events and does not offer stop.

## 6. Server-side decisions behind this contract (for review)

1. **Answers are stored.** History needs the blocks, so the server stores each run's blocks (including table rows) in the core database, scoped by tenant and user like the conversation. This is the product's own data store inside the customer's perimeter, not a log and not a model prompt (CLAUDE.md rules 3 and 14 are unaffected). Retention and purge of soft-deleted conversations come with T6.02 (retention setting).
2. **No answer re-execution on reload.** History shows the answer as it was, with its provenance "as of" time; it never silently re-runs a query.
3. **Search** runs as a parameterised `ILIKE` with `%`, `_` and `\` escaped, filtered by tenant and user, over titles and stored question text only, never over answer blocks.
4. **Cancel** uses an `AbortSignal` through the loop: whatever the loop is waiting for is abandoned at once, and the model client aborts its HTTP request. The broker cancels the running statement too (§5).

## 7. Building the mock

- **Recommended:** MSW (`msw`, MIT) in the chat app's dev and test builds. Serve the JSON fixtures for endpoints 1–7 and 9–12. For endpoint 8, turn a `stream.*.json` array into SSE frames (`id`, `event`, `data`, blank line) and send them through a `ReadableStream` with a short delay between events.
- Pick the stream by question text in the mock, e.g. a question containing "compare" → `stream.compare.json`, "weather" → `stream.refused.json`, "which" → `stream.clarified.json`, "fail" → `stream.failed.json`; a cancel call switches the running mock stream to `stream.cancelled.json`.
- Add your own fixtures under `apps/web` if you need more; if one shows a gap in this contract, file a BOARD request instead of extending the shapes in the UI.

## 8. Fixtures

| File | Schema |
|---|---|
| `me.json` | `MeResponseSchema` |
| `starters.json` | `StartersResponseSchema` |
| `conversations.list.json` | `ListConversationsResponseSchema` |
| `conversation.created.json` | `CreateConversationResponseSchema` |
| `conversation.detail.json` | `ConversationDetailSchema` (an answered turn with feedback, then a clarified turn) |
| `run.json` | `TurnSchema` |
| `stream.answered.json` | events: steps, text, table, sql, provenance, chart, `run.completed` |
| `stream.compare.json` | events: text and a KPI with `delta` |
| `stream.clarified.json` | events: a clarification |
| `stream.refused.json` | events: a refusal |
| `stream.failed.json` | events: an error block, `run.failed` |
| `stream.cancelled.json` | events: a cancelled plan step, `run.cancelled` |
| `problem.not-found.json` | `ProblemSchema` |
| `session.created.json` | `SessionResponseSchema` |
| `stream.confirmation.json` | events: a confirmation card |
