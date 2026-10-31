# Coding Agent implementation proposal

Status: Proposed; no application implementation is included.  
Date: 2026-10-31

## 1. Recommended direction

Deliver Coding Agent as a versioned built-in agent template using the existing
`PLAN_AND_EXECUTE` strategy. Add repository-source and isolated-execution
capabilities behind platform-owned contracts. Keep the existing Agent,
AgentDraft, AgentVersion, Session, Run, tool, guardrail, trace, and job lifecycles.

The proposed first release handles bounded repository changes: import a source
snapshot, understand a request, inspect files, plan, edit, verify, repair within
budget, and return a downloadable patch with verification evidence. This scope
assumes “Coding Agent” means making and checking repository changes, beyond
answering programming questions or generating snippets.

Use one Run and sequential plan tasks. Multi-agent teams, a browser IDE,
interactive terminal, preview hosting, Git push, and pull requests are later
extensions. Python and JavaScript/TypeScript are the initial target ecosystems;
the first complete fixture can use Python before adding the second runner image.

## 2. Relationship to the implementation plan

[Implementation Plan](VibesFactory%20%E2%80%94%20Implementation%20Plan.md)
section 4 defers arbitrary code sandboxes until MVP completion; section 167 marks
Code Sandbox as outside MVP, and section 169 includes Code Interpreter in the
post-MVP roadmap. Its “Coding Agent Rules” describe agents implementing this
repository, rather than an implemented product feature.

Treat this proposal as a post-MVP extension. Before executing it, record the
relevant MVP acceptance results and remaining security/reliability work. If the
feature is deliberately brought forward, revise the roadmap and document that
scope decision in an ADR. This proposal does not claim the MVP gates have passed.

The deployment record reports a Phase 19 release plus Cloud Run deployment
work, with unresolved production checks. More recent repository commits add
planning and async artifacts. The current development focus is therefore the
planning/async extension described in [ADR-015](ADR/ADR-015-agent-planning-strategy.md),
not the original Phase 4 runtime milestone. Production readiness of that
extension remains to be demonstrated.

Follow the plan's vertical-slice rule: each milestone below includes the
necessary API, UI, persistence, tests, and documentation and leaves Compose
runnable. Do not introduce another orchestration framework or a new queue.

## 3. What already exists and what must change

| Area | Repository evidence | Consequence |
| --- | --- | --- |
| Planning | `runtime/planning.py`, `runtime/plan_execute.py`, `runtime/plan_store.py` | Reuse validated task dependencies, sequential execution, assessment, bounded replans, working state, and checkpoints. |
| Agent templates | `agents/templates.py`, `agents/schemas.py`, `agents/service.py` | Follow Deep Research's draft materialization and explicit publication; extend the currently research-only template identifier contract. |
| Async runs | `runs/async_execution.py`, `apps/api/worker.py` | Reuse `AGENT_EXECUTION`, immutable request snapshots, idempotency, leases, epochs, and persisted cancellation. |
| Observation | `runs/routes.py`, existing Playground | Reuse run/plan/state reads, polling, durable events, and event SSE with replay. Request-bound planning streaming is currently unavailable. |
| Tools | `tools/pipeline.py`, `runtime/tool_execution.py` | Add execution through the existing authorization/guardrail/schema/redaction/tracing boundary. Never execute generated code in a normal function-tool process. |
| Outputs | `artifacts/service.py`, artifact endpoints and Playground panel | Reuse patch, command-log, and result artifacts, with the binary and retention work below. |
| Runtime limits | `_PLAN_EXECUTION_HARD_LIMITS` in `runtime/plan_execute.py` | All planning runs currently receive ceilings of 12 tool calls, 24 model calls, 52 steps, 80,000 tokens, and 300 seconds. A template alone cannot increase them. |
| Finalization | `_REPORT_SCHEMA`, `_synthesis_prompt`, citation checks and `research-report:final` in `runtime/plan_execute.py` | Current planning finalization is research-specific and requires inspected sources. Extract it before using planning for coding. |
| Approval | `runtime/tool_execution.py`, `runtime/plan_execute.py`, `approvals/worker.py` | The executor raises `GUARDRAIL_APPROVAL_REQUIRED`; the planning error handler currently calls `lifecycle.fail`. Add an explicit pause and fenced continuation path. |
| Recovery | ADR-015, `runtime-execution.md`, integration tests | Existing recovery resumes safe task boundaries and fails ambiguous operations with `RUN_RESUME_UNSAFE`. Full failure-injection coverage is still outstanding. |

These observations are based on source review, not a fresh production or test
verification. Existing unit tests cover planning contracts and research
artifacts; PostgreSQL integration tests cover async enqueue/idempotency and
artifact persistence, but do not establish every crash/approval boundary.

## 4. Target experience and runtime flow

```text
Create Coding Agent → configure model and execution policy → publish version
  → open Playground → select immutable source snapshot → submit change request
  → queue existing Run → provision isolated workspace → inventory source
  → plan → inspect/edit/verify → assess → bounded repair/replan
  → freeze final source revision → collect patch and check evidence
  → finalize Run → review changes, checks, limitations, and artifacts
```

The initial upload flow accepts bounded source ZIPs through a dedicated coding
source API. Existing knowledge upload remains document ingestion. The first
development fixture can seed a known source snapshot before uploads are added.
General Git URL cloning and GitHub credentials enter a later milestone.

Each Run starts from an explicit immutable input. Continuing a chat does not
silently reuse a live filesystem: initially it starts from a selected source
snapshot; later, “Continue from these changes” explicitly creates a new snapshot
from a prior result and records provenance.

### Keep execution strategy and behavior separate

Retain `execution_strategy = PLAN_AND_EXECUTE`. Introduce a small, versioned
behavior profile in published runtime configuration, for example
`legacy_plan_v1`, `generic_plan_v1`, `deep_research_v1`, and `coding_v1`.
The profile selects platform-owned finalization, output schema, and defaults;
it does not replace tool authorization or grant permissions.

Missing profile fields in historical snapshots must retain the current legacy
behavior, including research finalization and conservative ceilings. Do not
rewrite published JSON. New template revisions explicitly select a profile;
existing Deep Research template revisions remain materializable unchanged.

Extract research finalization into a collaborator and add generic and coding
finalizers. Keep provider calls, budgets, accounting, guardrails, tools, and
lifecycle handling shared. Avoid a broad runtime refactor: use a focused seam
for finalization and effective policy resolution.

For coding, working state contains bounded objective, constraints, inspected
paths, findings, remaining work, and references to artifacts/operations. It
does not contain repository contents or credentials. Model-written state is
advisory: final changed files and verification results come from executor
records, not model claims.

Repository instructions may guide conventions and test selection but remain
untrusted. They cannot change network access, budgets, credential handling,
approval requirements, or protected paths.

## 5. Domain and persistence additions

Prefer three focused workspace-owned records initially; defer a reusable
repository/project catalog until Git integration warrants it.

| Proposed record | Responsibilities and important fields |
| --- | --- |
| `CodeSourceSnapshot` | Immutable normalized source input: workspace, creator, content digest, manifest/blob reference, import status, source kind, optional commit SHA and parent-result provenance. Lifecycle status may change during import; content is immutable once ready. |
| `RunCodeWorkspace` | One execution workspace per coding Run: workspace/run/source IDs, effective policy snapshot, pinned image digest, opaque sandbox reference, source revision, checkpoint manifest, execution epoch, lifecycle/expiry/cleanup state. |
| `SandboxOperation` | Durable operation journal: workspace/run/workspace IDs, task/tool-call IDs, logical operation key, epoch, validated arguments digest, input/output revision, status, exit code, timings, bounded output and artifact references. |

Use migrations with unique constraints for one code workspace per Run and one
operation per logical idempotency key. Verify all cross-resource bindings have
the same workspace and Run ownership; use composite constraints where practical
and service checks at every boundary. Only a ready source snapshot is runnable.

Published configuration pins behavior/policy schema versions, supported runner
image digests, tool versions, paths, checks, and resource ceilings. The invocation
selects the source snapshot as input data. Freeze its ID/digest and effective
policy into the queued request. Later changes to an import, project setting,
branch, template, or runner tag cannot alter a queued Run.

Extend async request fingerprints to cover the source snapshot and every
execution-affecting coding input, retaining a fingerprint schema version for
legacy requests. The same idempotency key with a different snapshot must conflict.

Reuse existing Run/Trace/Span/AgentPlan/AgentRunState/RunEvent/Artifact tables.
`artifact_type` is currently a string: new artifact kinds do not alone require
an enum migration. Suggested kinds are `CODE_PATCH`, `CHANGE_SUMMARY`,
`CHECK_RESULT`, `COMMAND_LOG`, and optionally `SOURCE_BUNDLE`.

Fix artifact binary handling before archives are supported: `ArtifactService`
currently decodes small byte content as UTF-8, and content APIs return text
ranges. Always blob-store binary content and provide authenticated bounded
downloads with safe content disposition; retain existing text APIs for patches
and logs. Do not expose blob URIs. Add binary size, ownership, and round-trip tests.

Add expiry, orphan reconciliation, and blob cleanup for imported sources,
workspace snapshots, and generated outputs. Existing foreign-key cascades do
not delete external blobs. A source referenced by a live Run must remain
available; Run deletion/cancellation also schedules sandbox destruction.

## 6. Isolated execution boundary

Introduce a platform-owned `SandboxProvider` contract with operations to create
an isolated workspace, perform bounded filesystem operations, start/query/cancel
an operation, checkpoint/export results, and destroy the workspace. Provide a
deterministic fake adapter first.

Add `CODE_SANDBOX` to the tool executor contract, consistent with the existing
architecture's future tool type, and dispatch it through
`ToolExecutionPipeline`. Update validation, publication, API, frontend types,
and migrations as needed. A coding executor resolves sandbox context from the
authenticated Run; the model cannot supply a workspace ID, image, mount,
credential, container options, or execution epoch.

Initial built-in tools:

| Tool | Bounded contract |
| --- | --- |
| `list_code_files` | Relative prefix, pagination, file/count/output limits. |
| `search_code` | Literal/controlled search, bounded matches, excluded directories. |
| `read_code_file` | Relative path, line range, encoding and size limits. |
| `apply_code_patch` | Atomic application with expected file hashes/source revision; supports allowed text additions, edits, and deletions. |
| `run_code_check` | Published check-profile ID; fixed argv/cwd/environment policy, deadline, output limits, operation ID. |
| `get_code_changes` | Executor-produced changed-file manifest and unified diff against the immutable base, including new files. |

Checkpoint/export can remain server-controlled rather than model-callable.
Do not add an unrestricted shell tool in the first release. Check profiles
help constrain product behavior; running tests, npm scripts, or project config
still executes untrusted code and requires the same sandbox boundary.

The trusted broker enforces relative paths, rejects traversal, symlink/hardlink
escapes and special files, and applies protected-path rules to every read,
write, command export, and archive operation. Prevent check processes from
bypassing write policy: mount protected content read-only or reject prohibited
changes when collecting results. Exclude `.git`, secrets, dependency trees,
and generated binaries from model reads and output by default. Deny source
archives containing credentials rather than assuming filename filtering catches
all secrets. Report excluded content clearly.

For local development, Compose may include a separately authenticated broker
that provisions disposable containers on a dedicated Docker host/VM. Neither
API nor worker receives the Docker socket; generated code receives no broker
credentials, Docker access, platform mounts, or platform network access. The
broker alone accepts fixed images/options, with non-root execution, read-only
root, dropped capabilities, process/memory/CPU/disk limits, network disabled,
and bounded temporary/work directories. This adapter is for local development;
production multi-tenant isolation needs its own validated deployment choice.

For production, keep orchestration on Cloud Run and place the sandbox service
behind the adapter. Select a managed isolated executor or dedicated isolated
compute in a short infrastructure spike, based on isolation, outbound-network
control, resumability, cancellation, region, lifecycle, and bounded cost.
Do not attempt to add a privileged Docker daemon inside the existing worker.
Cloud Run does not support privileged containers and its writable filesystem
is ephemeral and memory-backed; see the
[Cloud Run container contract](https://docs.cloud.google.com/run/docs/container-contract).
The broker boundary is also motivated by Docker's documented daemon authority:
only trusted users should control it; see
[Docker Engine security](https://docs.docker.com/engine/security/).

Begin with curated Python and Node images containing a declared dependency
set. No network or dependency installation during agent execution. Unsupported
dependencies produce an explicit unsupported-environment/partial result.
Dependency provisioning, if added later, uses a separate controlled stage with
lockfiles, egress restrictions, no platform credentials, and no shared writable
cache between tenants. Do not execute an uploaded Dockerfile.

## 7. Budgets, checkpoints, approval, and result semantics

Replace universal planning constants with an effective-policy resolver:
published limits intersect operator/workspace ceilings and provider capabilities.
Preserve the current ceilings for historical profiles. Add sandbox CPU time,
wall time, storage/output size, concurrent workspace, and per-command limits.
All model and tool calls still consume existing counters; reserve budget for
final patch collection and reporting.

Initial coding tuning hypothesis: 8 plan tasks, 2 replans/repair iterations,
40 model calls, 60 tool calls, 140 steps, 120,000 tokens, 15 minutes of active
execution, and at most 120 seconds per check. Start with one active sandbox per
workspace. These are proposed ceilings to validate with fixtures, not promises
about task success or a change to existing agent defaults. Pin exact runner
resources in the selected profile after measuring the fixture.

Every sandbox request carries server-derived Run identity, operation key,
expected source revision, and fencing epoch. The sandbox broker must enforce
ownership and epochs as well as PostgreSQL: fencing DB writes alone cannot stop
a stale worker's filesystem mutation or command launch. On takeover, revoke or
quiesce the old epoch before admitting new mutations.

Persist operation intent before dispatch. The broker must record operation
identity/results durably outside the untrusted filesystem and atomically
validate preconditions when applying a patch. Redelivery queries an existing
operation rather than rerunning a command. If its outcome cannot be established,
stop with a normalized unsafe-resume error. A tool's idempotency flag alone does
not make a test or filesystem mutation safe to replay.

The initial recovery policy may fail closed after workspace loss. Add verified
manifest restoration at safe boundaries as a later reliability slice; never
claim filesystem continuation from chat history or task summaries alone.
Persist source revisions alongside `TASK_READY` checkpoints. Kill process
groups/descendants on timeout or cancellation and sweep orphan sandboxes even
if the original worker disappears. Sandbox TTL is independent of worker leases.

Approval must preserve the current task, pending call/result sequence, budget,
working-state revision, source revision, effective policy, and fenced Run
identity. Resume the same Run exactly once; do not re-plan or repeat completed
tools. Define active-time versus approval-wait accounting explicitly and impose
an absolute sandbox expiry. Initial isolated edits/checks are authorized by the
published execution policy, so they do not require a dialog for every call.
Published guardrails can still demand approval. Git publishing is introduced
later with an approval bound to exact repository, base commit, patch digest,
destination branch, action, and expiry; changes invalidate the approval.

Keep Run lifecycle status separate from verification. A Run can finish with a
useful patch and a `PARTIAL` result when checks fail, are unsupported, or exceed
budget. Record `verification_status` as `PASSED`, `FAILED`, `NOT_RUN`, or
`INCOMPLETE`, with check IDs, exit codes, logs, runner image and final source
digest. A failing check is evidence, not automatically an infrastructure error.
Return a successfully executed check as a successful tool invocation with its
exit code and check outcome, even when that exit code is nonzero. This preserves
diagnostics through the current pipeline, which discards outputs of failed
tool invocations. Reserve tool failure for an invocation or policy failure.
Infrastructure/policy failure uses normalized Run failure codes. Only report
`COMPLETE` when required checks ran against the final revision and passed and
the completion contract is otherwise satisfied. “Passed” describes configured
checks; it is not a proof of correctness.

Generate the final diff and manifest from the executor. Reject protected-path
changes and stale evidence; checks performed before the last edit do not verify
the final patch. Seal collection against concurrent mutation. Persist patch,
check artifacts, safe change summary, and terminal event with stable producer
keys so finalization retries cannot duplicate or change the output.

Emit existing trace/tool spans and safe durable events for sandbox preparation,
patch application, check start/completion, artifact collection, and cleanup.
Correlate Run, task, operation, source revision, and epoch without exposing
infrastructure handles or full source in progress events. Track model usage
and sandbox duration/resources separately; mark sandbox monetary cost unknown
until the chosen adapter supplies a documented rate or measured charge.

## 8. API and console scope

Extend existing run creation with an optional typed coding input containing
`source_snapshot_id`; require it for the coding profile and reject unexpected
coding input for other profiles. Coding runs require async mode. Validate
workspace ownership and snapshot readiness before enqueueing.

For example, extend `POST /v1/agents/{agent_id}/runs` with:

```json
{
  "session_id": "<session UUID>",
  "agent_version_id": "<published coding-agent version UUID>",
  "execution_mode": "async",
  "input": { "type": "text", "text": "Fix the failing date parser test." },
  "coding_input": { "source_snapshot_id": "<ready source snapshot UUID>" }
}
```

Require `Idempotency-Key` as for existing async runs. The server resolves the
digest, tools, image, and limits; callers cannot override the published policy.

Proposed additions under `/v1`:

- `POST /workspaces/{workspace_id}/code-source-snapshots`: bounded ZIP import,
  using `Idempotency-Key`; return an import resource with its status.
- `GET /workspaces/{workspace_id}/code-source-snapshots`: cursor-paginated inputs.
- `GET /code-source-snapshots/{id}`: metadata/status after workspace authorization.
- `DELETE /code-source-snapshots/{id}`: enforce references and schedule cleanup.
- `GET /runs/{run_id}/code-result`: typed changed-file and verification summary.
- `GET /runs/{run_id}/artifacts/{artifact_id}/download`: authenticated artifact
  download with bounded size and attachment headers.

Reuse existing agent/template/draft/version, run/plan/state, cancellation,
artifact, trace, event replay, and approval APIs. The internal sandbox API is
service-authenticated and unavailable to browsers. Public deployments,
workflow/child invocation, and evaluations must reject unsupported coding
bindings explicitly until their typed input and policy contracts are added;
the new profile must not accidentally create a public execution endpoint.

Extend the existing agent catalog/create flow with Coding Agent. In Agent
Detail, configure the model, coding profile, supported environment, checks,
paths, and limits using shared controls. Publish remains explicit; source
selection happens per Playground invocation.

Extend Playground with source selection/import and reusable run components for
plan progress, changes, checks, and artifacts. Show changed-file navigation and
a bounded unified diff; a full editor is unnecessary. Make check failures,
unverified changes, policy denial, cancellation, and partial completion explicit.
Show task counts/stages rather than inventing a completion percentage while
the plan can change. Use polling first; event SSE with replay can replace
observation without changing execution.

Use semantic Obsidian/Frost tokens, shared select/switch/text-field primitives,
visible labels and borders, user-initiated focus, keyboard navigation, and
independent loading/empty/error states. Source import uses an accessible dialog.
Use lazy loading and bounded rendering for large diffs/logs; validate any new
viewer dependency against this repository's Next.js version. On narrow screens,
switch panels rather than squeezing a permanent three-column layout. No new
top-level project catalog is needed for the first release.

## 9. Delivery milestones and acceptance gates

| Milestone | Deployable slice | Acceptance gate |
| --- | --- | --- |
| C0 — Scope and architecture | Record MVP prerequisites; proposed ADRs for behavior profiles and isolated coding execution; fake sandbox contract; document initial supported environments and exclusions. | Trace one deterministic source-to-patch fixture through the proposed contracts; select and document the production isolation route before a production pilot. |
| C1 — Make planning reusable and resumable | Extract research/generic finalizers; versioned behavior-profile resolution and budget policy; fix planning approval pause/resume under existing leased ownership. | Historical reactive/research behavior stays compatible; generic planning completes without sources; a planning tool pauses, approves/rejects/expires, and resumes or terminates once without duplicate execution. |
| C2 — First coding vertical slice | Coding template + explicit publish; seeded immutable Python source; `CodeSourceSnapshot`, `RunCodeWorkspace`, operation journal; fake and local sandbox adapters; bounded code tools; basic source selection, diff/check output in Playground. | Ask to fix a known failing test; queued Run inspects, patches, runs the check, returns an applicable patch and evidence for its final source revision; cancellation destroys execution. |
| C3 — Usable source import and environments | Dedicated ZIP import/validation, idempotency, source picker/import dialog, binary artifacts/downloads, second Node/TypeScript image, quota and cleanup jobs. | Valid Python and Node fixtures work; hostile archives/paths/oversized content are rejected; unsupported dependencies are explicit; restart/reload preserves inputs and output review. |
| C4 — Recovery and production pilot | Safe-boundary filesystem checkpoints where supported; operation reconciliation, broker epoch enforcement, approval/cancellation races, sandbox TTL/reaper, measured budgets, production adapter and deployment runbook. | Failure-injection tests prove no duplicate patch/check and no stale-worker mutation; lost/ambiguous state fails closed; isolated workspace cannot reach other tenants or platform credentials; disabled-by-default pilot meets cleanup/cost limits. |
| C5 — Git integration | Workspace-scoped GitHub connection using the existing credential vault, immutable commit import, explicit branch/PR publish action and approval, action journal and audit records. | Agent cannot access unbound repositories; patch applies to the approved base; repeated publish reconciles existing branch/PR; ambiguous writes are not blindly retried; model never sees Git credentials. |
| C6 — Coding evaluations and wider invocation | Extend evaluation cases to bind source fixtures, reuse normal runtime/sandbox, collect deterministic functional checks and resource metrics; then explicitly add workflow/child/deployment support as needed. | Fixed-version evaluation runs the same coding path in isolated workspaces, uses held-out checks, compares versions, and records patch applicability, pass rate, duration, tokens, sandbox usage, and cleanup success. |

Ship C2 locally as the first end-to-end demonstration. C3 makes it usable with
user inputs. C4 is required for a production pilot. C5 and wider invocation are
independent product extensions, not prerequisites for the initial coding loop.
Deterministic evaluation fixtures and security tests start in C2; C6 is the
product evaluation integration, not the first time quality is measured.

## 10. Verification required during implementation

- Unit/contract: immutable version defaults and template revisions; model
  capabilities; source ownership; fingerprint conflicts; code-input rejection
  for unsupported entrypoints; path/protected-file rules; patch preconditions;
  budget intersection; typed check results; redaction; binary artifacts.
- PostgreSQL integration: atomic queued Run/input/job creation; operation
  uniqueness; durable artifact metadata; task/source revision consistency;
  approval continuation; epoch/lease takeover and terminal-state races.
- Sandbox integration: archive bombs, traversal, symlinks, secret-file access,
  network/metadata denial, resource exhaustion, oversized logs, cancellation of
  process trees, stale requests, export-policy enforcement, orphan cleanup,
  and isolated concurrent tenants.
- Failure injection: worker death before/after dispatch, command completion
  before DB persistence, patch application before acknowledgement, lease expiry,
  approval while worker is replaced, cancellation during export, sandbox loss,
  and artifact upload before transaction commit. Query journaled outcomes or
  fail closed; never infer exactly-once execution from queue delivery.
- End-to-end: create template, publish, import/select source, request fix, inspect
  plan/diff/checks, download patch, apply to a clean original snapshot, rerun
  checks independently, reload/reconnect, cancel, and exercise approval.
- Regressions: Deep Research output/citations, reactive runs, historical
  versions, async idempotency, deployment restrictions, and current evaluations.
- Run backend pytest/Ruff/format/MyPy and web lint/typecheck/build; add the
  relevant Playwright flow and both-theme/responsive/keyboard visual checks.
  Run the application through Compose, using an isolated test database for
  persistence tests. Do not start parallel host application services.

Use `FakeModelProvider` and `FakeSandboxProvider` for deterministic loop tests;
reserve live providers for opt-in smoke tests. A patch that only passes checks
after modifying or removing those checks is not sufficient acceptance evidence:
use independent held-out checks in coding fixtures.

## 11. Expected code and documentation touchpoints

- `apps/api/app/agents/`: templates, creation schemas, publication validation,
  immutable runtime snapshots and profile/tool policy.
- `apps/api/app/runtime/`: behavior/finalization seam, effective budgets,
  approval continuation, code-result assembly and task/source checkpoints.
- New `apps/api/app/coding/`: source import, schemas, services, authorization,
  source/workspace/operation persistence and result queries.
- New `apps/api/app/sandboxes/`: provider contracts, fake/local/production
  adapters and broker client; keep provider SDK types in adapters.
- `apps/api/app/tools/`: `CODE_SANDBOX` executor and catalog contracts;
  `runs/`, `approvals/`, `artifacts/`, `apps/api/worker.py`: typed input,
  fingerprinting, jobs, results, downloads and cleanup.
- `apps/api/app/models.py`, `migrations/versions/`: minimal additive schema,
  indexes/constraints, and any executor-type constraints.
- `apps/web/src/lib/`, existing agent and Playground routes, reusable
  components: aligned TypeScript contracts and code-run review UI.
- `docker-compose.yml`, `.env.example`, CI: broker profile, feature flag
  (`VF_ENABLE_CODING_AGENTS`, default off), non-secret policy settings and
  deterministic sandbox/persistence checks. Respect existing local edits.
- Update Implementation Plan, System Architecture, Database Schema/API
  specifications, runtime execution docs, relevant BRD scope, security rules,
  deployment instructions and ADRs as milestones land. In particular, narrow
  the existing “Never execute uploaded files” rule only for the explicitly
  isolated coding path; ordinary ingestion must retain that rule.

Recommended first implementation PR: C1, with a focused finalization seam,
backward-compatible profile defaults, and tested planning approval continuation.
That makes the existing strategy reusable and establishes the pause/recovery
contract before repository mutation is introduced.
