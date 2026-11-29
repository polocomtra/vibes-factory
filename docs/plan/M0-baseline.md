# M0 UI Baseline and Reproduction Record

Date: 2026-11-29  
Target: authenticated VibesFactory console at `http://localhost:3000`

## Test environment contract

- The Playwright runner targets `VF_E2E_BASE_URL`, defaulting to `http://localhost:3000`.
- The runner never starts a Next.js process or a second Compose stack. The existing Compose application must be available before Playwright runs.
- Run from `apps/web` with `VF_E2E_BASE_URL=http://localhost:3000 npm run test:e2e -- --project=chrome`. Set the variable to the Compose-published origin when the local stack uses a port override.
- The responsive route sweep uses a deterministic signed-in identity/workspace API fixture and fails closed for resource endpoints. Feature specs provide their own populated API fixtures. No credentials are written to test source or storage state.
- Browser review used the signed-in Playwright MCP browser. The observed account and its workspace data are review-only; automated tests use synthetic identities and resource IDs.

## Console route inventory

| Area | Routes and principal surfaces |
| --- | --- |
| Shell/auth | `/`, `/login`, `/auth/callback`; workspace switcher, grouped navigation, theme menu, sidebar collapse/mobile drawer |
| Build | `/agents`, `/agents/new`, `/agents/[agentId]`, `/agents/[agentId]/playground`, `/playground`; agent sections and published versions, session launcher, conversation and run inspector |
| Workflow | `/workflows`, `/workflows/[workflowId]`, `/workflows/[workflowId]/chat`, `/workflows/[workflowId]/runs`, `/workflow-runs/[workflowRunId]`; catalog, canvas/editor, chat, history, execution detail |
| Platform | `/tools`, `/knowledge`, `/knowledge/[knowledgeBaseId]`, `/memory`, `/memory/[memoryStoreId]`, `/mcp-servers`, `/mcp-servers/[mcpServerId]`, `/guardrails` |
| Operate | `/deployments`, `/deployments/[deploymentId]`, `/approvals`, `/traces`, `/traces/[traceId]`, `/monitoring` |
| Evaluate/system | `/evaluations`, `/evaluations/[datasetId]`, `/settings/model-connections`, `/settings/model-connections/[connectionId]`, `/settings` |

Shared UI inventory: AppShell/workspace switcher/theme/navigation; primary text field, textarea, select and switch; model connection picker/select; feature-help dialog; feedback toast; delete action; pagination; approval decision card; Playground attachments; workflow editor/run view; memory detail. Representative dialogs include sign-in help, workflow creation, deployment creation and API key reveal, workflow run input, and destructive confirmations.

## Deterministic review states

| State | Fixture or reproducible surface |
| --- | --- |
| Authenticated/populated | Signed-in MCP review browser; feature specs return synthetic `/v1/me` and workspace records. Playground includes sessions, turns, run status, traces and artifacts. |
| Loading | Navigate to a mocked endpoint held pending; inspect skeleton and disabled action before resolving the request. |
| Empty | Return `{data: []}` for a collection (used by workflow creation/accessibility specs); verify the collection's empty state and primary action. |
| Unavailable | Responsive sweep returns 503 for unconfigured resource endpoints; inspect error/empty fallback without depending on live backend state. |
| Failed | Playground persisted run with `FAILED`; workflow run response with an error; inspect status, normalized message and retry affordance. |
| Disabled | Use a member-role workspace or a collection without eligible published agents/versions; inspect owner-only and unavailable-action semantics. |
| Permission restricted | Supply a member workspace role and a resource API response of 403; confirm the route explains access denial rather than rendering another workspace's data. |

## Confirmed defect reproductions

These are intentional baseline repros, not claims that the issues are fixed. Use the relevant page's populated response fixture for repeatable automated/browser review.

| Defect | Reproduction | Baseline observation |
| --- | --- | --- |
| Playground mobile conversation clipping | Open an existing session at `/agents/{agentId}/playground?session_id={sessionId}` and set viewport to 375×812. Inspect `.message-list` and the composer; try scrolling and focusing the message field. | Reconfirmed in Playwright MCP: message list rectangle is 345×24px while its content scroll height is 521px; heading takes substantial vertical space. Composer is visible lower in the clipped layout. Document width remains 375px, so this is a vertical layout failure rather than horizontal overflow. |
| Failure explanation lost after reload | Open a session containing a failed run, record its error card, reload, and compare the persisted run status/error. | Run remains `FAILED`, but the actionable normalized failure explanation is missing after reload. |
| Run/plan/task state disagrees | In Playground, run the Plan and Execute agent with a prompt that produces a provider failure; reload and inspect Run, Plan, and task states. | Run is `FAILED` while the Plan can remain `ACTIVE` and a task `RUNNING`. |
| Ordinary runs missing from Monitoring | Open `/monitoring` for the same workspace/date range containing ordinary runs whose session metadata has no `source`; compare totals with persisted Playground run history. | The monitoring query's `Session.metadata_json["source"] != "evaluation"` predicate excludes SQL `NULL`, so ordinary sessions can disappear from totals. |
| Workflow chat shows encoded result | Open a completed workflow run from `/workflows/{workflowId}/chat`; compare the assistant response with its Output panel for a result shaped like `{ "value": "# ..." }`. | Chat renders the JSON wrapper/escaped content while the Output panel renders readable Markdown. |
| Deployment dialog focus escapes | Open Create deployment at `/deployments`, then tab and shift-tab through the open dialog. | Keyboard focus can move behind the visible modal; it is not reliably contained. |
| Agent Instructions textarea is unnamed | Open `/agents/{agentId}`, select Instructions, and inspect the textarea by accessible name or with an accessibility scan. | The editor textarea lacks a programmatic label. |
| Playground has nested main landmarks | Inspect the accessibility tree on a session page or count `document.querySelectorAll("main")`. | Two main landmarks are present: the shell and the Playground conversation layout. |
| Trace payload cannot be reached by keyboard scrolling | Open a trace with a long payload, Tab to the payload region, and attempt keyboard scrolling. | The trace inspector and overflowing `pre` region are not keyboard-focusable. |
| Theme text contrast is below AA in several shared states | Measure navigation labels, active status, and run metadata in both themes. | Prior live audit measured Frost navigation labels at 2.33:1, Active at 2.49:1, and a blue kicker at 3.45:1; Obsidian navigation labels at 3.10:1 and selected-run metadata at 4.22:1. |

## M0 completion evidence

- The route sweep covers the current App Router pages at 375, 390, 768, 1024 and 1440 CSS px in both themes and with reduced motion enabled.
- The sweep now supplies a stable signed-in identity and workspace, rather than rendering the login/error shell as its only populated state.
- The responsive sweep checks page-level horizontal overflow. The documented Playground failure is an internal vertical clipping issue and requires its focused geometry/interaction repro above.
- Live Playwright MCP measurements of the populated Playground session at all five viewport sizes and both themes found no document-width overflow. The message list remains only 24px tall at 375×812 and 390×844, and 55px at 768×900; desktop heights are 340px at 1024×900 and 487px at 1440×1000. This confirms the mobile/tablet issue is vertical content starvation.
- Direct Playwright MCP interaction reproduced the deployment dialog bug: opening Create deployment leaves focus on its trigger; one Tab moves focus to an input outside the dialog; Escape closes the dialog. On the populated Tech Researcher Instructions view, the textarea has no accessible name or associated `<label>`.
- `npx playwright test --list --project=chrome` discovers all 14 existing E2E tests. The responsive sweep passed against the already-running Compose web service with `VF_E2E_BASE_URL=http://localhost:3001 npx playwright test responsive-ui-audit.spec.ts --project=chrome --workers=1 --timeout=20000` (1 passed, 38.7s); no app server was started by Playwright. The port override is specific to the current Compose setup; the committed default remains `http://localhost:3000`.
- A first sandboxed Chrome launch exited before navigation; rerunning the user-requested browser check with the approved execution context succeeded. Direct signed-in Playwright MCP interaction also confirmed the mobile clipping, deployment dialog focus escape, and missing Instructions label on the running console.
- Existing focused E2E specs cover feature-help keyboard/focus behavior, workflow keyboard alternatives and dialogs, workflow chat output, and Playground attachment lifecycle. The defect table supplies the remaining manual browser repros until their fixing milestones add regression assertions.
- UI/UX Pro Max review criteria applied: visible keyboard focus, logical tab order, accessible names for controls, contrast measured separately by theme, reduced-motion behavior, touch-sized controls, and narrow viewport content visibility. This baseline is not a claim of a complete screen-reader or assistive-technology certification.

## Follow-up gate

M0 is complete when the configured runner points only at the already-running Compose app; the authenticated route sweep passes at every listed viewport/theme; and every defect above can be reproduced by the stated browser steps or a focused E2E spec. Keep these repros as acceptance checks for their fixing milestone, then replace each baseline observation with the expected passing behavior.
