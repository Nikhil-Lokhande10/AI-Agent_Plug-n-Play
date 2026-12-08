# Wingman User Guide (v1.0)

## 1. Chat & Verified Answers
- Ask questions in natural language in the web chat (`apps/web`) or embedded `<wingman-widget>`.
- **Provenance badges:** Verified database queries display `Verified` along with metric name, source, and inspectable SQL; general model replies display `General knowledge` (not backed by a semantic layer query).
- **Clarifications & follow-ups:** When multiple columns or time windows match, Wingman prompts with safe suggestions without exposing sensitive column values (`sensitive: true`) to the language model.
- **Stop & regenerate:** Cancel any active run immediately or regenerate from an earlier turn.

## 2. Connectors (`pdrl.google` & External Actions)
- Open **Connections** in the chat UI to authorize OAuth connectors (such as Google Workspace for Gmail, Calendar, and Meet) via PKCE. Tokens are sealed in Core's encrypted token vault and never exposed to browsers or packs.
- **Confirmation cards:** Write actions (`gmail_send`, `calendar_create_event`, `meet_create_space`, etc.) pause execution and display exact canonical arguments for explicit owner approval (`approve` / `deny`) before executing.

## 3. Desktop Computer Use
- Pair a desktop workstation via short-lived alphanumeric pairing codes (`docs/contracts/computer-use-v1.md`) using `apps/desktop-agent`.
- Control tiers (`none < view < click < full`) constrain allowed actions, screenshot digests track local visual changes without leaking raw screen pixels unnecessarily, and the global stop hotkey (`< 1 s`) returns full manual control immediately.
