# Chat app UI

The chat app (`apps/web`) has one job: ask, see the answer, and hand work to the PC. Inspired by the layout people know from Claude and ChatGPT (history on the left, one column, the composer as the centre); the look is our own: neutral paper surfaces, one spruce green, the Geist typeface, light and dark.

Green means one of two things: this is active, or this needs you. Nothing else is green.

| Component | File | What it does |
|---|---|---|
| Sidebar | `components/Sidebar.tsx` | New chat, search, history by day, rename, delete, connections, workspace, theme. A drawer below 800 px |
| Composer | `App.tsx` | Text box, **Use my PC** switch, model picker, send/stop |
| Model picker | `components/ModelPicker.tsx` | Models the server allows, with size; in PC mode only models that can see can be picked |
| PC strip | `components/PcStrip.tsx` | Which PC, and which apps this task may use |
| Pairing dialog | `components/PairDialog.tsx` | The one command to run, and what Wingman can and cannot see |
| PC task | `components/PcTaskView.tsx` | Each step in plain words, the approval card, how it ended |
| Answer | `App.tsx`, `blocks/*` | Text, KPI, table, chart, map, SQL, provenance, confirmation; copy, edit, regenerate, feedback |
| Activity | `components/ToolActivityPanel.tsx` | "Answered in 2.1 s", opens to the steps |
| Start screen | `App.tsx` | Starter questions, or example tasks in PC mode |

Not built yet: file attachments, voice, projects/folders, sharing, PC tasks saved in the history (they live in the tab; the audit log is the record).

References looked at on 21st.dev (structure only, no code copied): [Model Picker](https://21st.dev/@AdiKodez/components/model-picker), [Chat Sidebar](https://21st.dev/@aadixc0de/components/chat-sidebar), [Agent Activity](https://21st.dev/@starc007/components/agent-activity), [AI Prompt Input](https://21st.dev/@wensity/components/liquid-multimodal-input).
