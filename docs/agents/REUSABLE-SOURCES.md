# Reusable repositories, libraries and models

Found on 2026-12-07 with Talira (10 searches; the facts below are Talira's, with the date it last checked them), plus a few well-known packages Talira did not list, marked **not from Talira**. Before adding any of them, follow CLAUDE.md rule 5: run `npm view <pkg> version license`, confirm the licence, and add a PROGRESS line (name, version, why, licence). Licences change; re-check at the time of use.

Legend: ✅ use · 🔎 evaluate in a spike · 📖 read for design only · ⛔ avoid (reason given)

## 1. Computer use: screen and input (T5.01, T5.03)

| | Name | Licence | Why it fits | Watch out |
|---|---|---|---|---|
| ✅🔎 | **RobotJS** — github.com/octalmage/robotjs | MIT | Node.js mouse, keyboard and screen capture on Windows, macOS and Linux; 12.8k stars, last commit Oct 2026 | Pre-1.0: the API may change. Native addon, so check prebuilt binaries for our Node and Electron versions in the spike |
| 🔎 | **Terminator** — github.com/mediar-ai/terminator | MIT | "Playwright for the desktop": native-app automation through Windows accessibility APIs; Node, Python and Rust; has an MCP server. Gives element-level targets (FR-CU-02 accessibility tree) | Fully supported on Windows only; Talira warns its last commit was 6 months ago |
| 📖 | **UFO** — github.com/microsoft/UFO | MIT | Microsoft's Windows app agents (Python); 10.2k stars, active. Useful design reference for the observe–act loop and app control | Python framework: borrow ideas, don't embed |
| ⛔ | Self-Operating Computer | MIT | — | Abandoned (no code change since May 2025) |

## 2. Computer use: vision models (T5.01, T5.04)

| | Name | Licence | Why it fits | Watch out |
|---|---|---|---|---|
| 🔎 | **Qwen3-VL** (2B, 4B, 8B, 32B dense; MoE variants) — github.com/QwenLM/Qwen3-VL | Apache-2.0 weights | Open vision-language models built for GUI agents; 2B–8B fit the 6 GB laptop GPU when quantised | Chinese origin (the brief wants non-Chinese options too); last repo commit 10 months ago |
| 🔎 | **Phi-4** family (incl. multimodal) — github.com/microsoft/PhiCookBook | MIT | Microsoft, non-Chinese, 3.8B–15B; small sizes fit 6 GB | Measure GUI-grounding quality in the spike before choosing |
| 🔎 | **OmniParser** — github.com/microsoft/OmniParser | CC-BY-4.0 (repo) | Turns screenshots into structured clickable elements, so a general model's clicks land on the right element; 25.7k stars, active | Use only the current YOLOv9-E detector and caption models (MIT); the older Ultralytics-based detectors are AGPL. Python, weights downloaded separately |

## 3. Chat app (T3.06–T3.08, T3.12)

| | Name | Licence | Why it fits | Watch out |
|---|---|---|---|---|
| ✅ | **assistant-ui** — github.com/assistant-ui/assistant-ui | MIT | TypeScript/React components for AI chat (threads, streaming, tool calls, edit/regenerate, attachments); 13.5k stars, very active; works with a custom backend | Its managed thread history, telemetry and file storage need the separate Assistant Cloud. We don't use them: our own conversation API stays the source of truth |
| 🔎 | **CopilotKit** — github.com/CopilotKit/CopilotKit | MIT (open-source edition) | Larger agent-UI stack with generative UI and AG-UI support | Heavier; the cloud tier is proprietary. Only if assistant-ui falls short |
| 📖 | **ChatJS** — github.com/FranciscoMoretti/chat-js | Apache-2.0 | Full chat-app template (Next.js + PostgreSQL) to read for structure | Beta; a different stack from ours |

## 4. Connectors (T4.03–T4.06)

Talira's best matches **don't fit an on-premises product**:
- **Nango** is source-available (Elastic-2.0) and its self-managed edition needs an Enterprise licence.
- **Composio** and **Paragon** are proprietary SaaS, which conflicts with keeping customer data inside the perimeter.

Use the vendors' own libraries instead (**not from Talira**, verify before use):

| | Package | Expected licence | Use |
|---|---|---|---|
| ✅ | `@azure/msal-node` | MIT | Microsoft identity: auth code + PKCE, token refresh |
| ✅ | `@microsoft/microsoft-graph-client` | MIT | Outlook mail, calendar, Teams calls (or plain `fetch` to Graph) |
| ✅ | `googleapis` / `google-auth-library` | Apache-2.0 | Gmail, Calendar, Meet; OAuth for Google |
| ✅ | `openid-client`, `jose` | MIT | Generic OAuth/OIDC flows, JWT verification (also T3.04 identity) |

## 5. Model serving (production)

| | Name | Licence | Why it fits | Watch out |
|---|---|---|---|---|
| ✅ | **vLLM** — github.com/vllm-project/vllm | Apache-2.0 | Production serving with an OpenAI-compatible API, structured output and high throughput; 98k stars. Our existing `openai_compat` provider already talks to it | Not native on Windows: runs on Linux or WSL |
| 🔎 | **SGLang** — github.com/sgl-project/sglang | Apache-2.0 | Fast serving for LLMs and vision models | Linux |
| 🔎 | **LMDeploy** — github.com/InternLM/lmdeploy | Apache-2.0 | OpenAI-compatible server; runs on Linux and Windows | |
| — | Ollama (current dev setup) | MIT | Keep for laptops and development | Lower concurrency than vLLM |

## 6. Embeddings and documents (T3.10, T7.03)

| | Name | Licence | Why it fits | Watch out |
|---|---|---|---|---|
| ✅ | **multilingual-e5-small** — huggingface.co/intfloat/multilingual-e5-small | MIT | 118M parameters, 384 dimensions, 100 languages; small enough for the executor | Reads at most 512 tokens; weaker on low-resource languages, so test Hindi/Marathi |
| ✅ | Transformers.js (`@huggingface/transformers`) — **not from Talira** | Apache-2.0 (verify) | Runs the embedding model in Node without Python | |
| ✅ | **Xberg** — github.com/xberg-io/xberg | MIT (core) | Text, tables and metadata from 100+ formats, with TypeScript bindings; very active | The Pro and Enterprise editions are proprietary; use the MIT core |
| 🔎 | Docling, Unstructured | MIT / Apache-2.0 | Python alternatives with strong layout handling | Python services |
| ⛔ | PyMuPDF, self-hosted Firecrawl | AGPL-3.0 | — | AGPL in a product we ship to customers |

## 7. Models to add to the comparison (T2.15a)

The Milestone 2 brief needs at least three local models, at least two of them not of Chinese origin. Already measured: qwen2.5-coder:7b, llama3.2:3b, gemma3:4b.

| | Model | Licence | Notes |
|---|---|---|---|
| ✅ | **Phi-4-mini** (Microsoft) | MIT | Fits the 6 GB laptop GPU; permissive and non-Chinese |
| 🔎 | **gpt-oss-20b** (OpenAI) | Apache-2.0 | 21B total, 3.6B active parameters, 131k context; needs a server GPU |
| 📖 | Olmo 3 7B/32B (Ai2) | Apache-2.0 | Fully open (data and code), but its makers frame it for research and education use |
| 📖 | Mixtral 8x7B / 8x22B (Mistral) | Apache-2.0 | Too large for the dev GPU |

## 8. Sandboxing third-party packs (T7.02)

| | Name | Licence | Why it fits | Watch out |
|---|---|---|---|---|
| ✅ | **gVisor** — github.com/gvisor/gvisor | Apache-2.0 | Container runtime that keeps untrusted code away from the host kernel (Google, CNCF) | Linux hosts only; some system calls are unsupported or slower |
| 🔎 | **OpenSandbox** — github.com/opensandbox-group/OpenSandbox | Apache-2.0 | Self-hosted sandbox service for agents, Docker to Kubernetes; very active | Young project (11 months) |
| 🔎 | **Kata Containers** | Apache-2.0 | VM-level boundary when a customer requires it | Needs KVM / hardware virtualisation |
| ⛔ | Capsule | Apache-2.0 | — | Single maintainer |

## 9. Evaluation and red-teaming (T4.07, T4.08, T5.06, T6.08)

| | Name | Licence | Why it fits | Watch out |
|---|---|---|---|---|
| ✅ | **promptfoo** — github.com/promptfoo/promptfoo | MIT (community edition) | Prompt and agent regression tests plus red-teaming (prompt injection, jailbreaks, data leakage) in CI; can target our own HTTP API and local models | The community edition caps red-team probes at 10k per month. Talira lists it as acquired by OpenAI |
| 🔎 | **Giskard** v3 | Apache-2.0 | Evals and red-teaming for agents | Python 3.12+; v2 is no longer maintained |

## 10. Already chosen in the plan (not searched, to save credits)

MapLibre GL JS, Vega-Lite / vega-embed, DuckDB (`@duckdb/node-api`), MCP TypeScript SDK (`@modelcontextprotocol/sdk`), Electron or Tauri (decided in spike T5.01), cosign / Syft / Trivy, k6, OpenTelemetry JS, Playwright, react-markdown. Verify the versions with `npm view` when the task starts.
