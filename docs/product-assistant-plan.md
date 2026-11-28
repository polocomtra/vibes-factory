# VibesFactory product assistant implementation plan

Status: Proposed; this document contains the architecture and UI implementation plan. No application behavior has changed.

Date: 2026-10-31

## 1. Product direction

Build **VibesFactory Assistant**, an app-wide help chatbot for onboarding, feature explanations, step-by-step instructions, and common troubleshooting. A bottom-right launcher opens a compact chat dialog. Users can ask follow-up questions, inspect sources, and navigate to the relevant feature without losing the conversation.

The first release answers questions about **using the product**. It does not inspect private workspace resources or perform actions. This gives a new user useful assistance before they have created an agent, configured a model connection, or uploaded knowledge.

Examples:

- “How do I create a guardrail policy and attach it to my agent?”
- “How do HTTP tools work, and where do I configure credentials?”
- “What is the difference between a draft and a published version?”
- “Why is my document still processing?”
- “How do I publish my first agent and test it?”

“All pages” initially means every authenticated console route, including nested details, Playground, workflow editor, and settings. Login keeps its existing static help; anonymous LLM chat is a later decision because it needs a separate abuse and cost policy. The launcher is user-invoked and never opens automatically.

## 2. Repository findings and scope

The checkout is beyond the initial runtime milestone: knowledge/RAG, guardrails, workflows, evaluation, deployments, monitoring, traces, and async planning are present. The Phase 19 deployment record is historical evidence, not a fresh verification of production. The Coding Agent document is a separate proposal and is not a dependency of this feature.

| Existing foundation | Reuse and required change |
| --- | --- |
| `apps/web/src/components/feature-help.tsx` | Existing feature guides and feature/section mappings seed the help content. Keep static help available when AI is unavailable. Extract content into a shared, versioned source rather than maintaining duplicate explanations. |
| `apps/web/src/components/app-shell.tsx` | Supplies workspace and role context. Pages individually render `AppShell`, so mounting chat state only here would lose it on navigation. |
| `apps/web/src/app/layout.tsx` | Persistent root where a small client assistant host can survive page transitions. Leave the root layout as a Server Component. |
| `apps/web/src/components/primary-text-field.tsx`, primary select/switch components, shared button classes | Reuse the current control contract and semantic theme tokens. There is no general shared dialog component yet; extract a reusable dialog primitive when implementing the widget. |
| `apps/web/src/lib/api.ts`, `runtime.ts` | Reuse authenticated fetch, normalized errors, SSE parsing, and message/citation contracts. Extract transport helpers where necessary instead of duplicating the Playground client. |
| `apps/api/app/runtime/service.py`, `context.py`, `contracts.py` | Reuse the real Agent Runtime, immutable versions, context construction, provider adapters, accounting, runs, and traces. `AgentRunRequest` already accepts `knowledge_context` and citations. |
| `apps/api/app/knowledge/retrieval.py` | Existing document retrieval correctly requires matching workspace IDs. Do not remove that filter to share product documentation. Reuse embedding interfaces and retrieval patterns through a distinct product-help repository. |
| `apps/api/app/runtime/stream_execution.py` | Guarded output is buffered before delivery. Tool-free, unguarded requests can forward provider deltas. Preserve that security behavior. |
| `apps/api/app/runs/routes.py` | The request-bound `runs:stream` route does not implement the async creation route's idempotency protocol. Durable event replay and cancellation cannot be assumed for this new path. |
| `apps/api/app/sessions/routes.py`, trace/run routes | Sessions are user-owned, while various run/trace reads are workspace-authorized. Private help conversations require authorization across every alternate read path. |

This is a focused product-support feature on top of existing capabilities. It does not require coding sandboxes, agent planning, a new orchestration framework, WebSockets, or an external vector database.

## 3. MVP behavior and limits

### Included

- Persistent launcher, accessible chat dialog, recent conversation restoration, and New chat.
- Product Q&A grounded in versioned help articles, with sources and safe navigation links.
- Follow-up questions with bounded conversation context.
- Page-specific suggestions and an optional “Use current page” context setting.
- English authored guides; answer in the user's language when the model supports it, while retaining exact English UI labels.
- Loading, retry, stop, offline, unavailable, no-evidence, and expired-login states.
- Useful static help even if the provider, embeddings, or help corpus is unavailable.
- Server-side usage limits, traceability, and feature-flag rollout.

### Deferred

- Reading agents, tools, credentials, uploaded documents, run errors, or other workspace content.
- Creating/editing resources, tool invocation, approvals, and autonomous navigation.
- File attachments, voice, internet browsing, long-term memory, proactive notifications, and support handoff.
- Full conversation search and an administrative assistant configuration page.

The assistant must distinguish general guidance from diagnosis: “A queued document may be waiting for a worker” is acceptable; “Your worker is stopped” requires authorized runtime evidence and is outside the MVP.

## 4. Knowledge strategy

### Author reviewed help articles

Create `docs/help/` containing concise, user-facing Markdown articles plus a machine-readable manifest. Do not ingest the entire repository or all of `docs/`: specifications include planned behavior, deployment notes include operational details, and existing short guides can drift from the implementation.

Each article should include:

```text
article_key, title, feature_id, application_release, reviewed_at,
source_references, navigation_target, prerequisites, steps,
expected_result, common_failures, related_articles
```

Use product route keys in `navigation_target`, not model-authored URLs. A reviewed route registry resolves keys to actual paths and allowed tab values. Review instructions against current UI and backend behavior. For example, verify whether Playground requires a published version instead of carrying over the existing static guide's draft-testing wording.

Initial priority articles: getting started; workspace/model setup; agent drafts/versions; Playground; guardrail creation/binding/testing; HTTP tool schemas/authentication/testing/publishing; knowledge upload/worker troubleshooting. Expand before general release to workflows, MCP, memory, approvals, deployments, evaluations, monitoring, traces, settings, and role permissions.

### Separate product help from tenant knowledge

Use an explicit **platform-owned product-help corpus** containing only reviewed, non-private product documentation. Store its versioned articles/chunks separately from workspace KnowledgeBase/Document rows. It is intentionally shared reference material, with no workspace uploads or operational secrets.

This avoids copying and embedding identical guides into every workspace and preserves existing tenant retrieval rules. Workspace business data, conversations, runs, and assistant agent identities remain workspace-owned. Document this distinction in a new ADR before implementation.

### Publish and update the corpus

1. Validate article front matter, links, route targets, topic coverage, and unique keys in CI.
2. Build a content-addressed bundle tied to the application release/commit and manifest digest.
3. An explicit operator command imports an inactive corpus, chunks by heading and step sequence, and embeds through the existing embedding adapter. Use the existing worker/queue if importing asynchronously.
4. Check completeness, embedding model/dimension compatibility, and retrieval fixtures before activation. Switch the active release atomically; retain the prior release for rollback.
5. Make imports idempotent by release/content hash and reuse unchanged embeddings where compatible. Never embed on API startup or on a user's first question.
6. Pin a conversation to its corpus and assistant version. New chats use the active compatible release; existing chats show a gentle restart notice if their release becomes unsupported.

The API image/container must receive the curated bundle explicitly; local repository paths are not available in production. A missing compatible corpus returns a clear unavailable state with static help, rather than silently answering from model memory.

### Retrieval and answer contract

- Search only the conversation's pinned corpus, using lexical title/keyword matches plus pgvector similarity. An explicit feature ID provides a boost, not an exclusion of other useful articles.
- Resolve short follow-ups using a bounded preceding question/topic. Never treat the previous assistant answer as evidence. Initially use deterministic contextual query construction to avoid another model call.
- Start with 4–6 relevant chunks and a 4,000-token source budget. Tune thresholds against real questions; a vector score alone is not a confidence claim.
- Supply full bounded chunks as reference context. Citation previews may be 500 characters, but should not truncate the actual instructional context to that limit.
- Return a direct explanation, numbered steps when appropriate, citations such as `[S1]`, and optional “Open Guardrails” or “Open Tools” links.
- Sources open a readable article view inside the dialog, showing title, section, and release. Users can return to the chat without opening another modal.
- Construct source descriptors on the server. Validate marker IDs and navigation targets; an available source is not proof that every generated claim is supported. Test grounding explicitly.
- When evidence is missing or conflicting, say so, suggest the closest reviewed guides, or ask one focused clarifying question. Do not invent features or steps.

## 5. Backend design

Add an `apps/api/app/assistant/` capability with thin routes, Pydantic contracts, a conversation service, product-help retrieval, authorization, provisioning, and corpus import code. Keep provider calls inside the existing runtime.

```mermaid
flowchart LR
    UI[Persistent assistant widget] --> API[Authenticated assistant API]
    API --> AUTH[Workspace and conversation ownership]
    AUTH --> HELP[Versioned product-help retrieval]
    HELP --> RT[Existing Agent Runtime]
    RT --> MODEL[Existing ModelProvider adapter]
    RT --> DATA[Sessions, messages, runs, usage, traces]
    RT --> SSE[Authenticated SSE response]
    SSE --> UI
```

### Managed assistant and execution

- Provision one platform-managed `Agent` identity per workspace, selected through a unique workspace-assistant mapping. Publish complete immutable reactive `AgentVersion` snapshots for instruction/model/budget revisions.
- Provision transactionally and idempotently. Do not require users to create a support agent or attach a knowledge base.
- Mark the agent's purpose with a server-controlled persisted field. Generic agent APIs must exclude it from normal catalogs and reject mutation, publishing, deployment, delegation, ordinary Playground invocation, and knowledge/tool bindings. Hiding it in the UI is insufficient.
- Resolve a server/operator-configured model through the platform provider registry, independent of an end user's model setup. Use configured deployment names rather than introducing a new hard-coded model. Operator credentials stay server-side.
- Create ordinary user-owned Sessions linked to a help-conversation record. Resolve the pinned managed version on the server; clients cannot override agent, model, version, corpus, budgets, or credentials.
- Retrieve help context inside the runtime's normal lifecycle through a narrow optional enrichment collaborator, after input validation/guardrails and before context building. The assistant implementation supplies `knowledge_context` and `Citation` values; general workspace retrieval is unchanged. Record a RETRIEVAL span under the run's root span.
- Do not bind a workspace knowledge base or memory store. Disable tools, child agents, planning, and long-term memory for this version. Enforce these limits at the server boundary, not just in the prompt.
- Keep existing usage/cost accounting. Mark help runs with a server-controlled purpose so monitoring can distinguish assistant costs from user-agent costs.

### Persistence additions

Reuse existing Session, Message, Run, Trace, Span, and immutable AgentVersion models. Add only records needed for ownership, versioning, and retry coordination:

| Record | Essential fields and constraints |
| --- | --- |
| HelpCorpusRelease | Release identity, app compatibility, manifest digest, embedding identity/dimensions, readiness/activation state. |
| HelpArticleRevision / HelpArticleChunk | Immutable article/section text, revision ownership, route key, bounded content, chunk order/hash, embedding. Unique article key per release. |
| WorkspaceAssistant | Unique workspace ID, unique managed agent ID, active version. Validate all referenced resources belong to that workspace. |
| HelpConversation | Workspace ID, user ID, unique Session ID, pinned AgentVersion and corpus release, lifecycle timestamps. Validate matching workspace/agent/session/user. |
| HelpTurn | Conversation ID, client turn ID/idempotency key, request digest, state, nullable Run ID, error metadata and timestamps. Unique key per conversation; at most one active turn per conversation. |

Add an Alembic revision after the current repository head; do not assume a migration number from this proposal. Include indexes and constraint tests. Do not rewrite historical agent versions.

### Proposed API

All paths below use `/v1`. Every operation validates current workspace membership; private conversation/turn operations also require the creating user.

| Method and path | Purpose |
| --- | --- |
| `GET /workspaces/{workspace_id}/assistant` | Availability, supported feature suggestions, active release, and capabilities. No secrets or internal config. |
| `POST /workspaces/{workspace_id}/assistant/conversations` | Create a conversation using server-selected versions; support `Idempotency-Key`. |
| `GET /workspaces/{workspace_id}/assistant/conversations` | Cursor-paginated caller-owned history; widget initially restores the most recent. |
| `GET /workspaces/{workspace_id}/assistant/conversations/{id}` | Conversation metadata and pinned versions. |
| `GET /workspaces/{workspace_id}/assistant/conversations/{id}/messages` | Cursor-paginated canonical messages and source metadata. |
| `POST /workspaces/{workspace_id}/assistant/conversations/{id}/turns:stream` | Submit one idempotent turn and receive SSE using authenticated fetch. |
| `GET /workspaces/{workspace_id}/assistant/conversations/{id}/turns/{turn_id}` | Reconcile a submitted turn after disconnect; includes authorized run/status and final persisted result. |
| `POST /workspaces/{workspace_id}/assistant/conversations/{id}/turns/{turn_id}:cancel` | Stop this caller's turn without using broad workspace run access. |
| `GET /assistant/articles/{revision_id}` | Read a reviewed article revision after authentication; only product-help content is returned. |
| `DELETE /workspaces/{workspace_id}/assistant/conversations/{id}` | Clear conversation content through the retention service; cancel active work and prevent later writes. |

Turn input contains `text`, `client_turn_id`, and optional allowlisted `page_context: { feature_id, section_id }`. It never accepts raw HTML, arbitrary URLs, resource identifiers, form values, or system instructions. Enforce request size limits.

### Streaming, retry, and cancellation

- Reserve the HelpTurn before starting execution, using a database constraint/lock. Same idempotency key + same digest returns the existing turn; a different digest returns 409. A concurrent different turn returns a recoverable busy response.
- Persist the Run association before exposing its ID. Reuse normalized runtime events (`run.started`, `message.delta`, `message.completed`, `run.completed`, `run.failed`) and add an assistant status event only where necessary.
- Use authenticated fetch streaming; do not put Supabase tokens in query strings. Preserve request IDs and normalized error envelopes before headers, and normalized terminal events after headers.
- Keep guardrail-safe buffering. Show “Finding guidance…” / “Preparing answer…” while waiting; deltas may arrive only after output approval. Do not weaken guardrails to create a typing effect.
- Do not automatically retry a model invocation after a broken stream. Fetch the existing turn/run and canonical messages. MVP does not promise token replay: if request-bound execution is interrupted, retain persisted messages and show an explicit interrupted result before offering a new attempt.
- Add a narrow cancellation check for request-bound assistant execution: an explicit cancel signal must interrupt provider iteration and reconcile the persisted Run/turn. Check both before and during generation. Client AbortController alone is not a complete server cancellation policy.
- Closing the dialog keeps the persistent host/stream alive. Stop explicitly requests cancellation. Signing out or switching workspace aborts client delivery and clears visible state; server cleanup must finalize interrupted work.
- Fence active turns against concurrent completion/cancel/delete, and sweep abandoned turns/runs after a bounded deadline. Never attach a second runtime invocation to an ambiguous active turn.
- If a provider lacks streaming support, use a bounded non-streaming runtime call and deliver the final result through the same widget contract. Report capability accurately.

### Privacy and cost

Assistant history is private to its user in the application. Apply that rule to generic Session, Run, Trace, Span, artifact, export, event, and cancellation routes; exclude private help content from workspace trace collections and prevent direct-ID bypass. This is a deliberate exception to existing workspace-shared run inspection and needs regression coverage. Workspace monitoring may expose aggregate help usage/cost without conversation text. Operators still have infrastructure access; do not promise end-to-end secrecy.

Starting configurable ceilings: one active turn per conversation/user, 10 turns/minute/user, 2,000 input characters/turn, one model call/turn, 1,000 output tokens, a 12,000-token total context ceiling, and a 45-second execution timeout. Also impose an operator-configured workspace daily token/cost allowance. Apply limits before provider calls and account for in-flight reservations so concurrent sessions cannot bypass them. Tune these defaults after measurement.

Keep transcripts server-side; local storage holds only non-sensitive preferences and conversation pointers, namespaced by authenticated user and workspace. Do not persist prompts or tokens in browser storage. Start with a documented 30-day help-content retention policy, configurable by the operator, with deletion covering messages, run inputs/outputs, span payloads, and feedback content. Preserve only required redacted accounting metadata.

## 6. UI and interaction specification

### Floating entry and dialog

- Desktop launcher: a 52px circular Lucide message icon, 24px from the bottom/right safe edge, accessible name “Open VibesFactory Assistant,” visible hover/focus tooltip, and `aria-expanded`/`aria-controls`.
- Dialog: bottom-right, approximately 400px wide × 600px high; cap dimensions to viewport minus 32–48px. Use a restrained backdrop because this is a modal dialog. Keep close and keyboard escape obvious so users can apply instructions to the app.
- Mobile below 640px: use a full-width/full-height dialog with dynamic viewport units and safe-area padding. Handle the virtual keyboard without hiding the composer; avoid nested horizontal scrolling.
- When closed, the launcher must not cover page actions, workflow controls, toasts, or focused content. Add a shared overlay spacing/z-index contract and reserve bottom clearance where needed. Hide it behind active product modals.
- Do not ship dragging/resizing in the MVP. Users can close and reopen the dialog without losing the response.

```text
┌─────────────────────────────────────────┐
│ VibesFactory Assistant      New chat  × │
│ Help with building and using the app    │
├─────────────────────────────────────────┤
│ Current page: Guardrails                │
│ [Use current page: On]                  │
│                                         │
│ How can I help you get started?         │
│ [Create my first agent]                 │
│ [Create a guardrail policy]             │
│ [Understand HTTP tools]                 │
│                                         │
│ You: How do I add a guardrail?          │
│                                         │
│ Assistant:                              │
│ 1. …exact reviewed UI steps…            │
│ 2. …                                    │
│ Sources: [Guardrail policies · §2]      │
│ [Open Guardrails]       [Copy answer]   │
├─────────────────────────────────────────┤
│ Your question                           │
│ ┌─────────────────────────────────────┐ │
│ │ Ask about VibesFactory…             │ │
│ └─────────────────────────────────────┘ │
│ Shift+Enter for a new line      [Send]  │
└─────────────────────────────────────────┘
```

The wireframe describes placement, not final copy or fabricated product instructions.

### Visual rules from the existing system

Retain Obsidian/Frost themes, Inter, JetBrains Mono for code, Lucide icons, compact spacing, and semantic tokens such as `--surface-elevated`, `--surface-input`, `--border-default`, `--text-primary`, `--brand-primary`, and `--focus-ring`. Use the existing brand palette and typography; this component does not introduce a new product design system.

Use the shared PrimaryTextArea, PrimarySwitch, and button/icon-button treatments. Extract a reusable AppDialog primitive with the established dialog appearance and focus lifecycle, rather than copying feature-help dialog markup. Place feature styles in a scoped assistant stylesheet/CSS module to avoid expanding unrelated global CSS.

Use 16px message/composer text with comfortable line height; keep metadata readable. Source chips wrap; essential labels remain available without hover. Code scrolls within a bounded block. Use a brief opacity/transform entrance and reduced-motion support; never animate width/height or add continuous decorative animation.

### Behavior and accessibility

- Open with focus on a non-input heading or Close button; never autofocus the textarea. Use a labelled modal dialog, contain Tab/Shift+Tab, close on Escape, and restore focus to the launcher. This follows the [WAI modal dialog pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/).
- Use a visible question label, resting input border, and one semantic focus ring. Keep touch controls at least 44 CSS px for this component, with sufficient spacing.
- Enter sends; Shift+Enter inserts a newline. Ignore send shortcuts during IME composition. Disable empty/oversized sends and prevent concurrent submission.
- Keep the composer editable during generation; replace Send with Stop and retain unsent text. New chat is unavailable until the active turn finishes or is stopped.
- Keep submitted text on failure and preserve partial output with a clear interrupted label. Retry reconciles the existing turn before offering a new invocation.
- Use a polite status region for phase changes. Announce a completed answer once; do not announce every streamed token. Maintain visible speaker labels and accessible Copy/Stop controls.
- Follow the latest message only while the user is near the bottom. Scrolling up reveals “Jump to latest”; incoming output must not steal scroll position or focus.
- Render Markdown with existing libraries, raw HTML disabled, no model-provided images, and safe link protocols. Product navigation uses server-approved targets, not arbitrary assistant Markdown destinations.
- Context toggle uses only feature/section IDs. Do not scrape the page DOM or send draft form values. Snapshot page context for each turn; later navigation affects only the next turn.
- Clicking a product navigation link closes the modal, preserves chat state, and navigates normally. Source reading stays inside the dialog with a Back control.
- Keep existing title info buttons and their static guides available. AI availability must not determine whether users can read basic help.

### State behavior

| State | User experience |
| --- | --- |
| First open | Short introduction, three suggestions, optional current-page indicator; no model call. |
| Loading history | Bounded skeleton/status distinct from a confirmed empty conversation. |
| Sending/retrieving | User message visible, descriptive progress text, Stop available. |
| Generating/validating | Honest progress indication; content appears when runtime policy permits. |
| Complete | Answer, sources, Copy, and allowed product navigation. |
| No evidence | Honest limitation and relevant guides; no fabricated answer. |
| Provider/corpus/embedding unavailable | Inline explanation and Retry where appropriate; static guides remain accessible. |
| Quota exceeded | Explain the limit/reset or next step; preserve text and allow reading guides. |
| Offline/disconnected | Preserve draft/transcript, reconcile status on reconnect; no automatic duplicate send. |
| Login expired/workspace changed | Stop delivery of old data, clear visible private state, request sign-in or load the new workspace conversation. |

### Persistent frontend integration

Add an AssistantProvider/AssistantHost inside a small client wrapper at the root layout. Keep state and the active fetch stream above per-route AppShell instances. AppShell publishes authenticated workspace/load status to this provider through a narrow bridge; the host stays inactive while identity is unresolved. Guard asynchronous callbacks with user/workspace/conversation generation IDs.

Use an explicit feature/section registry derived from the existing help mapping. React to pathname and allowlisted tab changes, including existing agent/settings section navigation. Do not use the existing title MutationObserver to infer chatbot context.

Lazy-load the chat body, Markdown renderer, and history client on first open; retain a lightweight launcher. This matches the [Next.js 15 lazy-loading guidance](https://nextjs.org/docs/15/app/guides/lazy-loading). Reopening restores the same state; a refresh fetches canonical history. No API/model calls occur for a closed, unused widget apart from already-required identity state.

## 7. Delivery milestones

| Slice | Deliverable | Acceptance gate |
| --- | --- | --- |
| H1 — Content and assistant shell | Reviewed priority articles, route registry, extracted static-guide data, persistent host, shared dialog, themes/mobile states, static fallback. Feature flag defaults off. | Widget survives page navigation; keyboard/focus behavior works; current feature help remains available. Production never shows simulated AI responses. |
| H2 — Grounded vertical slice | Corpus import/activation, migration, managed agent/version, private conversations/turns, runtime enrichment, authenticated SSE, sources and navigation. | A newly signed-in user with no workspace model connection can ask the guardrail/HTTP-tool questions and receive cited guidance. Every answer has a normal persisted Run/Trace/usage record. |
| H3 — Recovery and isolation | Idempotency, concurrency, cancellation, disconnect reconciliation, retention/deletion, alternate-route access controls, limits and normalized errors. | Interrupted/retried requests do not duplicate model calls; users cannot read another user's help content through any route; stale workspace streams never render. Required before broader enablement. |
| H4 — Coverage and rollout | Complete supported-feature corpus, grounded evaluation set, responsive/accessibility QA, metrics, Compose/operator runbook and opt-in rollout. | Coverage and regression gates pass; no unsupported feature claims; kill switch and corpus rollback are exercised. |

Each slice remains deployable behind the feature flag. H2 may be enabled for local development/internal testing; H3/H4 are required before general availability. No deployment or production data change is part of this planning change.

## 8. Verification and acceptance

### Focused backend and integration checks

- Corpus imports are idempotent; incomplete/incompatible releases cannot become active; rollback and release pinning work.
- Retrieval returns correct steps for guardrails and HTTP tools, distinguishes near-matching topics, handles follow-ups, and declines unavailable features. Include malicious instructions inside articles and user input.
- Managed assistant versions are immutable; generic APIs cannot mutate/invoke/deploy/bind them or replace their server-selected corpus/model/budget.
- Workspace A cannot reference Workspace B; user A cannot access user B's help history, runs, spans, events, artifacts, cancellation, exports, or deleted content, even when both share a workspace.
- FakeModelProvider exercises the actual runtime with grounding/citations, normalized errors, usage, guardrails, no tools/memory, token limits, and timeouts.
- PostgreSQL tests cover concurrent turn reservation, same-key/different-body conflicts, one active turn, disconnect-before/after-run-ID, cancel/complete races, deletion races, and abandoned-run cleanup.
- Reuse existing evaluation/runtime contracts. Start with at least 40 reviewed questions covering onboarding, named feature tasks, follow-ups, ambiguity, missing evidence, prompt injection, and permission-sensitive requests. Deterministically check citations/links; human-review factual step correctness. Evaluation responses must be produced through the normal runtime.

### UI verification

Use Playwright with mocked assistant transport and axe checks, followed by real Compose smoke tests. Do not start a second host app runtime.

- Launcher on all console route families; route/tab/workspace/sign-in transitions and a stream active during navigation.
- Desktop 1440px, tablet 768px, phones 375/390px, short landscape viewport, 200% zoom, reduced motion, both themes, and mobile virtual keyboard.
- Keyboard-only open/send/stop/source/back/close, focus return, IME composition, copy feedback, and screen-reader completion announcements.
- Modal layering with creation dialogs, workflow controls, page bottom actions, toasts, and focused elements.
- Long answers, wrapped sources, code/URLs, empty history, failed history, offline, expired auth, unavailable corpus, quota, reconnect, partial output, and double-send.
- No raw HTML execution, unsafe Markdown links, or navigation to an unapproved route.

During implementation run backend pytest, Ruff check/format check, MyPy, web lint/typecheck/build, and the relevant existing/new E2E suites. Planning-only changes do not require application tests.

### Release signals

Track help run counts, first visible content latency, total latency, failures, no-evidence responses, tokens/cost, quota rejections, retrieval release, and clicked guide/navigation targets. Avoid logging transcript text in analytics. Record buffered versus true-streaming behavior so latency reports are meaningful.

Target a warm-path p95 first useful feedback below one second and complete short answers within ten seconds; measure provider and embedding cold starts separately. These are targets, not verified performance claims. Add explicit `purpose=HELP` filtering to monitoring so help spend is observable without distorting ordinary agent success metrics.

## 9. Expected implementation touchpoints

- New backend capability: `apps/api/app/assistant/`; corpus import command and release manifest.
- Models/migration: `apps/api/app/models.py`, a new Alembic revision.
- Reuse seams: runtime enrichment, ContextBuilder/citation serialization, stream cancellation, accounting metadata; no broad runtime rewrite.
- Access controls: agent management/deployment/delegation and run/session/trace/span/event/artifact read paths.
- API registration/config: `apps/api/app/main.py`, `config.py`, `.env.example`, Docker/Compose packaging as necessary. Proposed non-secret settings: `VF_ENABLE_PRODUCT_ASSISTANT`, assistant provider/model selection, corpus compatibility, rate/usage/time limits, retention. Resolve secrets through existing mechanisms.
- Frontend: root client provider/host, AppShell bridge, `components/assistant/`, shared AppDialog, `lib/assistant.ts`, transport helper reuse, and shared feature-guide content/route registry.
- Content: `docs/help/` plus article viewer data; frontend static guides and backend corpus derive from the same reviewed source.
- Tests: focused unit/PostgreSQL integration coverage and `apps/web/tests/e2e/product-assistant.spec.ts`.
- Documents: new ADR for product-help ownership/runtime reuse; update API specification, database schema/ERD, architecture, implementation plan, UI system, README/operator runbook alongside their relevant implementation slices.

## 10. Recommended defaults for implementation

Proceed with authenticated console coverage, the name **VibesFactory Assistant**, a compact true modal, reviewed shared product documentation, private user/workspace conversations, an operator-funded model independent of user configuration, and read-only guidance. Start with guardrails, HTTP tools, and first-agent onboarding as the end-to-end acceptance scenarios. Treat resource-aware diagnostics and action-taking as separate future capabilities with explicit authorization boundaries.
