# VibesFactory Product Redesign and UX Reliability Plan

## 1. Summary and agreed direction

Redesign the complete console around clearer hierarchy, accessible shared components, and more effective technical workflows. Include the functional defects identified during the live review.

The agreed direction is a **premium evolution** of the existing identity:

- Preserve Obsidian and Frost, purple/electric-blue branding, Inter, JetBrains Mono, and Lucide.
- Preserve the existing Build, Platform, Operate, Evaluate, and System navigation groups.
- Keep responsive card grids for resource catalogs; use tables where the information is inherently operational or comparative.
- Preserve synchronous streaming and asynchronous execution. Improve their persistence, cancellation, and recovery without moving all runs to background execution.
- Deliver runnable milestones, starting with correctness and shared foundations, then Playground and the remaining screens.

The primary success criteria are:

1. Users can create, execute, resume, and understand a session on desktop and mobile.
2. Failures remain understandable after navigation or reload.
3. Operational metrics agree with persisted execution records.
4. Shared controls and both themes meet WCAG 2.2 AA requirements.
5. Agent configuration clearly distinguishes identity changes, saved drafts, and published versions.
6. Every primary screen follows one coherent visual and interaction system.

## 2. Delivery milestones

### Milestone 0 — Establish baselines and regression coverage

**Implementation**

- Inventory all console routes, dialogs, resource details, and shared controls.
- Preserve the current uncommitted work, particularly session attachments, runtime changes, dependency updates, and migration 0026. Integrate the redesign around that work.
- Capture deterministic examples of loading, populated, empty, unavailable, failed, disabled, and permission-restricted states.
- Add reproductions for the confirmed defects before fixing them:
    - Mobile Playground conversation/composer clipping.
    - Missing failure explanations after reopening sessions.
    - Failed runs with active plans/tasks.
    - Monitoring returning zero for ordinary sessions without `metadata.source`.
    - Workflow chat rendering `{ "value": "..." }` as escaped content.
    - Deployment dialog focus escaping behind the modal.
    - Unlabeled Agent Instructions textarea.
- Change the Playwright configuration to target the existing Compose application through `VF_E2E_BASE_URL`, defaulting to `http://localhost:3000`. Remove automatic startup of a second web server.
- Build reusable authenticated browser fixtures using mocked Supabase responses/session storage and intercepted API responses. Keep test authentication out of production behavior.

**Completion gate**

Each confirmed defect has a reproducible test or documented browser reproduction. Tests run against Compose without launching another application stack.

### Milestone 1 — Correct runtime state, monitoring, and output rendering

**Monitoring**

- Correct the SQL evaluation-session exclusion so a missing or null `metadata.source` does not exclude an ordinary session.
- Preserve workspace filtering, evaluation exclusions, period boundaries, and existing accounting definitions.
- Apply the corrected selection logic consistently to summaries, timeseries, and monitoring options.
- Validate aggregation against PostgreSQL records for completed, failed, queued, cancelled, and running executions.
- Preserve the distinction between zero usage, unavailable usage, incomplete accounting, and unknown cost.

**Run and plan state**

- Consolidate terminalization so run, plan, unfinished tasks, and active spans reach consistent terminal states.
- Preserve completed tasks. Mark an interrupted running task failed and pending tasks skipped when execution terminates unsuccessfully.
- Use existing plan/task enums; cancellation remains explicit on the Run and its normalized error rather than introducing new plan-status enums.
- Preserve worker lease and execution-epoch checks so stale workers cannot overwrite newer execution state.
- For historical inconsistent records, display that the plan was interrupted by its parent run; do not rewrite historical data automatically.

**Cancellation**

- Reuse the existing cancellation endpoint for both execution modes.
- Add cooperative cancellation checks to synchronous streaming, including waits for provider output.
- Release database transactions before provider/tool waits; do not hold locks while waiting for external I/O.
- Show `Stopping…` until persistence confirms cancellation.
- If a tool action cannot be interrupted safely, explain that stopping will complete at the next safe boundary.
- Preserve current SSE event contracts; interpret normalized cancellation errors and persisted status consistently.

**Output rendering**

- Extract the existing workflow output normalization into a shared utility.
- Support `markdown`, `text`, `content`, `value`, and the existing nested output representation.
- Reuse the utility in workflow chat, run results, node inspection, expanded output, and copy actions.
- Render structured-only output as formatted JSON with copy controls.
- Continue suppressing raw HTML and unsafe links in model-generated content.

**Completion gate**

Persisted runtime records and UI states agree after completion, failure, cancellation, reload, and worker recovery. Monitoring includes ordinary sessions with absent source metadata. Workflow chat and Output show the same readable result.

### Milestone 2 — Establish the shared design and accessibility foundation

**Visual system**

Use these fixed defaults:

| Element    | Implementation direction                                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Layout     | 4px spacing unit; 24px desktop gutters and 16px mobile gutters                                                               |
| Panels     | 20px desktop padding, 16px mobile; 10px radius                                                                               |
| Controls   | 8px radius; 40px desktop height, at least 44px for coarse-pointer use                                                        |
| Typography | Inter UI; JetBrains Mono for code, IDs, and trace payloads                                                                   |
| Type scale | 28px desktop page titles, 24px mobile titles, 18px section titles, 14px desktop body, 16px mobile body/inputs, 12px metadata |
| Surfaces   | Canvas, panel, inset, and elevated layers with distinct semantic roles                                                       |
| Emphasis   | One dominant task action per view; quieter navigation and secondary actions                                                  |
| Motion     | Short opacity/color transitions; reduced-motion support; no decorative entrance choreography                                 |

- Load bundled Inter and JetBrains Mono explicitly, avoiding a build-time dependency on external font downloads.
- Keep existing brand-primary colors: Obsidian `#7047FF`, Frost `#6240F5`.
- Use Frost canvas `#F8FAFD`, white panels, deep-ocean text, and restrained shadows.
- Keep Obsidian depth primarily through surfaces and borders.
- Separate status foreground tokens from status accent/fill tokens.

Adopt these accessible starting pairs and verify every rendered combination:

| Use                    | Foreground | Background |
| ---------------------- | ---------- | ---------- |
| Frost secondary text   | `#475569`  | `#FFFFFF`  |
| Frost tertiary text    | `#526581`  | `#F8FAFD`  |
| Frost success          | `#047857`  | `#ECFDF5`  |
| Frost warning          | `#92400E`  | `#FFFBEB`  |
| Frost error            | `#BE123C`  | `#FFF1F2`  |
| Frost information      | `#1D4ED8`  | `#EFF6FF`  |
| Obsidian tertiary text | `#91A1B9`  | `#10213A`  |
| Obsidian success       | `#34D399`  | `#0B2C24`  |

**Shared components**

- Standardize Button, IconButton, fields, Select/Combobox, Switch, Badge, StatusBadge, Dialog, Drawer, Tabs, Tooltip, Toast, PageHeader, ResourceCard, EmptyState, Skeleton, and CodeBlock.
- Extend existing primary primitives instead of introducing another component library.
- Replace native product selects and duplicated control implementations with shared primitives.
- Give comboboxes complete keyboard behavior, announced active options, visible selection, scrolling, search, empty results, and focus restoration.
- Use one native-dialog-based implementation for creation, help, confirmation, and inspection overlays.
- Make the background inert, contain focus, support Escape, and restore focus to the invoking control.
- Focus dialog headings or appropriate non-input controls. Never autofocus text fields.
- Add visible labels, linked helper/error text, and focusable error summaries where several fields fail.
- Make overflowed code and trace payload regions keyboard-scrollable.
- Remove nested main landmarks and add a skip-to-content link.

**Completion gate**

Shared primitives pass keyboard and accessibility checks in both themes. No feature-level hardcoded theme colors or raw product selects remain.

### Milestone 3 — Consolidate the shell, navigation, and catalog patterns

**Application shell**

- Move authenticated pages under a persistent console layout; keep login and authentication callbacks outside it.
- Mount workspace, identity, and theme providers once.
- Replace independent workspace loading in individual pages with shared workspace-scoped hooks.
- Cancel stale requests and clear old workspace data immediately when the workspace changes.
- Keep public URLs unchanged.

**Navigation**

- At widths of 1024px and above, use the 232px sidebar with a persisted 64px collapsed option.
- Between 641px and 1023px, use the compact rail with an accessible navigation drawer.
- At 640px and below, use a drawer without a persistent rail.
- Keep navigation groups collapsible, automatically expand the active group, and keep Model connections and Settings readily accessible in the footer area.
- Rename the navigation label “Model” to **Model connections** while preserving its current URL.
- Preserve the Traces page’s all-accessible-workspaces default and clearly display its scope.

**Page and catalog composition**

- Use one PageHeader with title, concise description, contextual help, and actions.
- Remove repeated product/category kickers from ordinary pages.
- Use breadcrumbs for meaningful hierarchy on details and editors.
- Standardize resource cards around name, purpose, essential status, and one compact metadata row.
- Move slugs, long IDs, and implementation metadata into details.
- Move infrequent destructive actions into accessible overflow menus.
- Use links for resource navigation, with concise accessible names.
- Keep creation in dialogs and resource details at dedicated URLs.
- Keep pagination adjacent to the collection; suppress unnecessary pagination controls when there is only one confirmed page.
- Preserve search/filter/page state in the URL and restore it on Back navigation.
- Distinguish loading, refreshing, confirmed-empty, filtered-empty, not-found, and request-failure states.

**Completion gate**

Navigation, workspace switching, browser Back, deep links, and catalog interactions behave consistently without losing page context.

### Milestone 4 — Redesign Playground end to end

**Launcher**

- Desktop: searchable agent column and a session catalog in the remaining space.
- Mobile: selected-agent summary opening an agent picker, followed by the session catalog.
- Replace repeated gradient Continue buttons with navigable session rows.
- Keep **New session** as the primary action.
- Show session title, last-message preview, latest execution status, and last activity.
- Add server-backed session search and cursor pagination ordered by recent activity.
- Preserve selected agent and search state in the URL.
- Replace `vN ready` with **Published vN**. Publication does not imply provider availability.

**Session layout**

- At 1200px and above, use the conversation plus a collapsible inspector, initially 360px wide and resizable between 320–480px.
- Below 1200px, show Run details in a drawer.
- Use a compact agent/version header and a single-line execution summary.
- Let the conversation fill the available viewport.
- Keep the composer reachable and visible, including when the mobile keyboard opens.
- Start the composer at approximately two lines and expand to a bounded height.
- Preserve user scroll position during streaming and retain Jump to latest.
- Use a single main landmark and a named conversation region.

**Submission and persistence**

- Keep the prompt recoverable until the server acknowledges the run.
- Show **Sending** before acknowledgment, then the persisted execution state.
- Preserve unacknowledged composer drafts in tab-scoped storage keyed by workspace, agent, and session; clear them after acknowledgment or sign-out.
- On returning after an interrupted submission, reconcile persisted messages/runs before offering resubmission.
- Never automatically replay an ambiguous submission.
- For active synchronous runs, internal navigation offers Stay or Stop and leave. Asynchronous runs may continue while the user navigates away.
- Prevent duplicate submissions while a request is pending.

**Failure and completion experience**

- Render a durable failure card beside the affected turn using the persisted normalized error.
- Provide **Edit and resubmit**, contextual configuration links, and technical diagnostics.
- Resubmission creates a new run against an explicitly selected published version; it never silently replays tools.
- Keep partial output visibly distinguished from complete output.
- Restore the correct selected run, error, usage, and cancellation state after reload.

**Inspector and attachments**

- Default to status, elapsed time, tokens, estimated USD cost, and trace access.
- Put IDs, span history, and other technical metadata under disclosures.
- Show Plan only for planning runs; use capability-aware Artifacts states.
- Format zero, tiny known costs, and unknown costs distinctly; never truncate away the currency or useful value.
- Preserve the current attachment feature: upload progress, processing, ready, failed, retry, detach, historical download, citations, and image-capability feedback.
- Keep attachment controls usable alongside the mobile composer.
- Preserve source disclosure and copy feedback.

**Session naming**

- Generate a deterministic title from the first accepted user prompt, without another model call.
- Collapse whitespace and limit the generated title to 80 characters.
- Record automatic/manual title origin in existing session metadata.
- Preserve manually supplied titles and never rename historical sessions automatically.

**Completion gate**

The entire create → submit → stream/run → complete/fail → inspect → leave → resume flow works in both themes and all target viewport sizes, with attachments preserved.

### Milestone 5 — Clarify agent creation, editing, and publishing

**Creation**

- Replace the long creation form with a dialog containing template, name, optional description, and a generated slug preview.
- Obtain defaults from the platform model catalog or selected template; remove hardcoded default-model labels.
- Create an editable draft and open its detail editor.
- Make the existing `/agents/new` URL open the same creation experience.
- If platform defaults cannot load, show a retryable error rather than guessing a model.

**Editing**

- Preserve URL-addressable grouped sections and local edits when changing sections.
- Keep **Save details** for identity metadata.
- Use one global **Save draft** action for instructions, model, runtime, memory, and staged tool changes.
- Remove the redundant tool-section save action.
- Preserve existing immediate-save binding operations for Knowledge, Guardrails, and child agents, but explicitly show Saving, Saved to draft, or Failed.
- Preserve local values after partial save failures and identify exactly which operation failed.
- Display separate indicators for unsaved edits and saved-but-unpublished configuration.
- Add the missing Instructions label.

**Publishing**

- Disable publishing while local changes or binding writes are unresolved.
- Run existing validation before opening the publish confirmation.
- Summarize model, execution strategy, tools, knowledge, memory, guardrails, and child-agent bindings.
- Explain that publication creates an immutable snapshot.
- Preserve all existing published versions and deployed version pins.
- Provide user-invoked model tests in the Model section using existing probe APIs. Show the test result and time without promising continuing availability.

**Completion gate**

Users can identify what is saved, what will be published, and which published version Playground or a deployment will execute.

### Milestone 6 — Improve workflow authoring, chat, and traces

**Workflow editor**

- Compress the header and consolidate execution actions.
- Move Workflow Inputs, Chat assistant, and Run Settings into a settings drawer.
- Keep the palette, canvas, and inspector as the primary composition.
- Fit the graph on first load after nodes are measured; preserve the viewport during subsequent edits.
- Keep readable node labels and explicit Fit/zoom controls.
- On mobile, prioritize the canvas and open palette/inspector as sheets.
- Retain node-list navigation and connection creation without dragging.
- Place validation messages next to the affected node and provide navigable summaries.

**Workflow chat and results**

- Use the shared output renderer consistently.
- Below 1200px, separate Conversation and Execution into accessible tabs.
- Keep one canonical rendered answer, with execution graph, node details, inputs, and raw payloads available on demand.
- Preserve persisted conversations, pinned workflow versions, approval handling, and cancellation.
- Display terminal execution history with readable duration, status, and token formatting.

**Traces**

- Preserve timeline/tree plus span inspection.
- Use a compact list as the default operational view; retain the grid preference.
- Show workspace scope prominently and add an optional workspace filter.
- Keep payload scrolling keyboard-accessible.
- Distinguish execution status, span type, identifiers, and timing through hierarchy as well as color.
- Carry filters through trace navigation and browser Back.
- Use the same normalized error and output presentation as Playground.

**Completion gate**

Users can author a graph, inspect validation, read a workflow answer, and navigate its trace without encountering conflicting output formats or inaccessible canvas-only interactions.

### Milestone 7 — Complete the remaining product surfaces

| Surface        | Required implementation                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Dashboard      | Explicit date range, real metrics, accessible activity chart, recent execution rows, actionable failures, and contextual setup guidance          |
| Monitoring     | Correct aggregation, URL-backed filters, readable chart axes/units, keyboard-accessible values/data tables, and drill-down to filtered traces    |
| Tools          | Shared cards and creation dialog; dedicated detail page for schemas, versions, configuration, and existing test controls                         |
| Knowledge      | Readiness and ingestion failures first; source counts, document status/actions, and secondary technical metadata                                 |
| Memory         | Clear type, scope, provenance, confidence, and manual/runtime origin; consistent filters and item editing                                        |
| MCP Servers    | Dedicated detail navigation; reloadable selected server; separate connection, discovery, and import states                                       |
| Guardrails     | Dedicated policy detail; explicit platform read-only state; consistent baseline-version copy sourced from API data                               |
| Deployments    | Accessible creation/key dialogs; clear impact of changing a production version; consistent invocation examples and secret handling               |
| Approvals      | Proposed action, affected resource, reason, expiry, and redacted arguments before technical payloads; clear decision progress and terminal state |
| Evaluations    | URL-addressable Cases, Results, and Compare views; evaluation setup in a drawer; preserve existing evaluators, runtime, and comparisons          |
| Settings       | Consistent workspace/member/credential sections, permissions, and feedback; clear links to Model connections                                     |
| Authentication | Sign in copy, password visibility, Forgot password, and a recovery route using existing Supabase Auth; preserve sign-up and callbacks            |

Dashboard recent executions and monitoring counts must state their respective meanings. Workflow executions, root traces, and individual agent runs must not be presented as interchangeable totals.

**Completion gate**

Every reviewed screen uses the shared system, preserves existing capabilities, and has complete populated, empty, failure, permission, and responsive states.

## 3. Public interfaces, storage, and compatibility

Keep changes additive and update OpenAPI, backend schemas, frontend types, and documentation together.

| Interface         | Planned change                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Session responses | Add nullable `last_message_preview` and `latest_run` summary containing run ID, status, published-version ID, and creation time |
| Session listing   | Add optional `q` and `sort=last_activity`; retain current default ordering and cursor behavior for existing callers             |
| Activity cursors  | Use a sort-specific opaque cursor with activity timestamp and session ID; reject mismatched cursor/sort combinations            |
| Tool retrieval    | Add authenticated `GET /v1/tools/{tool_id}` using the existing Tool response and workspace authorization                        |
| Trace listing     | Add optional `workspace_id`; preserve the existing all-accessible-workspaces default and existing date/status filters           |
| Run errors        | Align frontend types with existing normalized `code`, `message`, and `details`; retain current response and SSE shapes          |
| Frontend routes   | Add dedicated Tools and Guardrail detail routes and password recovery; preserve existing URLs and query-based deep links        |

Additional constraints:

- Compute session previews and latest-run summaries with bounded batch queries, avoiding per-card API requests.
- Scope all session data to the authorized principal, agent, and workspace; exclude hidden sessions before pagination.
- Reuse existing session title and metadata storage. No schema migration is planned for this redesign.
- Preserve existing runtime and attachment migrations.
- Never modify published snapshots to repair an unavailable model. Guide users through editing a draft and publishing a replacement version.
- Keep credentials out of responses, previews, logs, model context, and browser persistence.
- Retain existing agent, tool, workflow, deployment, evaluation, and tenant-isolation contracts.

## 4. Validation and release gates

**Automated frontend checks**

- Run lint, TypeScript checking, and a production build.
- Add Playwright coverage using populated authenticated fixtures, not only unavailable-data pages.
- Cover both themes at 375, 390, 768, 1024, and 1440px, plus landscape and reduced-motion cases.
- Assert usable message/composer geometry and hit testing; horizontal-overflow checks alone are insufficient.
- Test dialog focus entry, containment, Escape, nested overlays, and focus restoration.
- Test keyboard-only comboboxes, menus, switches, drawers, catalogs, trace scrolling, and workflow alternatives.
- Test missing labels, contrast, focus obstruction, and semantic landmarks with axe.
- Cover every Playground terminal state, interrupted submission, cancellation race, reload, session rename, source disclosure, and attachment lifecycle.
- Verify legacy URLs, browser Back, workspace changes, permission states, and unavailable resources.
- Add deterministic visual snapshots for Dashboard, Agent Detail, Playground, Trace Viewer, and Workflow Editor before expanding snapshots to other screens.

**Backend and integration checks**

- Run Ruff checks/format verification, strict MyPy, unit tests, and PostgreSQL integration tests.
- Use a dedicated database ending in `_test`; never run truncating fixtures against the user’s application database.
- Test monitoring with missing/null/ordinary/evaluation session source values, sessionless runs, period boundaries, other workspaces, and incomplete accounting.
- Test failed/cancelled plan terminalization, preserved completed tasks, worker lease races, and cancellation during provider/tool activity.
- Test session auto-title/manual-title behavior, search, cursor ordering, summaries, and principal isolation.
- Test authorization and secret redaction for new tool retrieval and trace filtering.
- Use deterministic model/provider fakes for automated runtime tests.

**Manual acceptance**

- Recheck all 15 agents through the redesigned Playground. A valid outcome includes an actionable configuration failure; do not require unavailable models to succeed.
- Verify successful streaming, asynchronous planning, long answers, citations, attachments, failure recovery, cancellation, and resumption.
- Perform VoiceOver or NVDA checks on navigation, creation dialogs, agent editing, Playground, and traces.
- Check a physical mobile browser with its software keyboard open.
- Inspect production-mode loading, font behavior, layout shifts, and long-list/large-output responsiveness.

**Rollout**

- Implement milestones as separate reviewable changes, keeping Compose runnable throughout.
- Release additive API support before frontend consumers require it.
- Validate the five core screens after the foundation and shell changes before migrating all remaining surfaces.
- Attach before/after screenshots and relevant test results to each UI change.
- Update the brand/design specification, implementation record, API documentation, and runtime documentation to match the delivered behavior.
- Roll back through scoped commits and compatible frontend releases; no destructive data reset is part of rollout.

## 5. Assumptions and boundaries

- This is a complete product redesign with focused reliability fixes, not a runtime replatform.
- Existing synchronous streaming and background execution remain supported.
- Existing workspace isolation, immutable versions, budgets, guardrails, approvals, and credential protections remain authoritative.
- Existing attachment functionality is preserved and included in regression testing.
- Resource catalogs remain card grids; operational traces, run history, and evaluation results may use tables.
- The redesign adds no new providers, automatic paid health probes, automatic run retries, or automatic repairs to user model configurations.
- Password recovery uses the configured Supabase project and requires its redirect allowlist to include the recovery URL.
- Existing user changes and the retained UI-review sessions remain intact.
