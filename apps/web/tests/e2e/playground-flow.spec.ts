import { expect, test, type Page, type Route } from "@playwright/test";

const agentId = "agent-alpha";
const workspaceId = "workspace-playwright";
const sessionId = "session-alpha";
const versionId = "version-alpha";
const timestamp = "2026-11-29T12:00:00Z";
const responseText = "Here is the completed summary. It explains the report's main findings, the evidence behind them, the limitations to keep in mind, and practical next steps for the team.";
const empty = { data: [], pagination: { next_cursor: null, has_more: false } };

const agent = {
  id: agentId,
  workspace_id: workspaceId,
  name: "Research agent",
  slug: "research-agent",
  description: "Explore and summarize sources",
  status: "ACTIVE",
  latest_version_number: 1,
  created_at: timestamp,
  updated_at: timestamp,
};

const initialSessions = [
  {
    id: sessionId,
    agent_id: agentId,
    title: "Invoice research",
    created_at: timestamp,
    last_activity_at: timestamp,
    last_message_preview: "Compare the invoice totals with the source document.",
    latest_run: { id: "run-previous", status: "COMPLETED", agent_version_id: versionId, created_at: timestamp },
  },
  {
    id: "session-supplier",
    agent_id: agentId,
    title: "Supplier review",
    created_at: timestamp,
    last_activity_at: "2026-11-29T11:00:00Z",
    last_message_preview: "Review the latest supplier policy changes.",
    latest_run: { id: "run-failed", status: "FAILED", agent_version_id: versionId, created_at: timestamp },
  },
];

const version = { id: versionId, agent_id: agentId, version_number: 1, created_at: timestamp, change_note: null };
const versionDetail = {
  ...version,
  model: { provider: "openai", name: "test-model", config: {}, reasoning_options: {}, provider_options: {} },
  runtime_config: {
    execution_strategy: "REACTIVE",
    max_steps: 20,
    max_model_calls: 4,
    max_tool_calls: 4,
    max_child_runs: 0,
    max_agent_depth: 0,
    max_total_tokens: 10000,
    timeout_seconds: 60,
    planning: { max_plan_tasks: 10, max_tool_calls_per_task: 3, max_replans: 0, progress_assessment_interval: 1, allow_replan: false, structured_output_max_attempts: 1, context_token_limit: 10000, completion_policy: "STRICT" },
    working_state: { schema_name: "default", schema_version: 1, json_schema: {}, initial_data: {}, context_fields: [] },
  },
  child_agent_bindings: [],
};

async function setup(page: Page, handler?: (route: Route, path: string, url: URL) => Promise<boolean>) {
  const messages = new Map<string, Array<Record<string, unknown>>>();
  const createdSession = {
    id: "session-new",
    agent_id: agentId,
    title: null,
    created_at: timestamp,
    last_activity_at: timestamp,
    last_message_preview: null,
    latest_run: null,
  };
  let runIndex = 0;
  let releaseSubmission: (() => void) | undefined;
  let submissionGate: Promise<void> | null = null;
  const sessionRows = [...initialSessions, createdSession];

  await page.route("http://localhost:8000/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (handler && await handler(route, path, url)) return;
    if (path === "/v1/me") return route.fulfill({ json: { email: "playwright@example.test" } });
    if (path === "/v1/workspaces") return route.fulfill({ json: { ...empty, data: [{ id: workspaceId, name: "Playwright workspace", role: "OWNER" }] } });
    if (path === `/v1/workspaces/${workspaceId}/agents`) return route.fulfill({ json: { ...empty, data: [agent] } });
    if (path === `/v1/agents/${agentId}`) return route.fulfill({ json: agent });
    if (path === `/v1/agents/${agentId}/versions`) return route.fulfill({ json: { ...empty, data: [version] } });
    if (path === `/v1/agents/${agentId}/versions/${versionId}`) return route.fulfill({ json: versionDetail });
    if (path === `/v1/agents/${agentId}/sessions` && route.request().method() === "POST") return route.fulfill({ status: 201, json: createdSession });
    if (path === `/v1/agents/${agentId}/sessions`) {
      const query = (url.searchParams.get("q") ?? "").toLowerCase();
      const data = sessionRows.filter((item) => !query || `${item.title ?? ""} ${item.last_message_preview ?? ""}`.toLowerCase().includes(query));
      return route.fulfill({ json: { data, pagination: { next_cursor: null, has_more: false } } });
    }
    const sessionMessages = path.match(/^\/v1\/sessions\/([^/]+)\/messages$/);
    if (sessionMessages) return route.fulfill({ json: { ...empty, data: messages.get(sessionMessages[1]) ?? [] } });
    if (path.endsWith("/attachments")) return route.fulfill({ json: { ...empty, limits: { max_message_count: 5 } } });
    if (path === "/v1/traces") return route.fulfill({ json: empty });
    if (path.endsWith("/children") || path.endsWith("/spans")) return route.fulfill({ json: empty });
    if (path.endsWith("/sessions/session-new") || path.endsWith("/sessions/session-alpha")) return route.fulfill({ json: createdSession });
    if (path.endsWith("/runs:stream")) {
      runIndex += 1;
      const runId = `run-${runIndex}`;
      const traceId = `trace-${runIndex}`;
      const payload = route.request().postDataJSON() as { input: { text: string } };
      const userMessage = { id: `user-${runIndex}`, session_id: "session-new", run_id: runId, role: "USER", sequence_no: runIndex * 2 - 1, content: { type: "text", text: payload.input.text }, token_count: null, created_at: timestamp };
      const assistantMessage = { id: `assistant-${runIndex}`, session_id: "session-new", run_id: runId, role: "ASSISTANT", sequence_no: runIndex * 2, content: { type: "text", text: responseText }, token_count: 31, created_at: timestamp };
      messages.set("session-new", [...(messages.get("session-new") ?? []), userMessage, assistantMessage]);
      if (submissionGate) await submissionGate;
      return route.fulfill({
        contentType: "text/event-stream",
        body: [
          `event: run.started\ndata: ${JSON.stringify({ run_id: runId, trace_id: traceId, agent_version_id: versionId })}`,
          `event: message.delta\ndata: ${JSON.stringify({ run_id: runId, delta: responseText, deferred: true })}`,
          `event: run.completed\ndata: ${JSON.stringify({ run_id: runId })}`,
          "",
        ].join("\n\n"),
      });
    }
    const runMatch = path.match(/^\/v1\/runs\/([^/]+)$/);
    if (runMatch) {
      const id = runMatch[1];
      const index = Number(id.split("-")[1] ?? "1");
      return route.fulfill({ json: { id, agent_id: agentId, agent_version_id: versionId, session_id: "session-new", parent_run_id: null, root_run_id: id, trace_id: `trace-${index}`, status: "COMPLETED", input: { type: "text", text: "Summarize the report" }, output: { type: "text", text: responseText }, usage: { total_tokens: 31 }, estimated_cost: "0.000004", error: null, started_at: timestamp, completed_at: timestamp, created_at: timestamp, execution_mode: "sync", result_status: "COMPLETE" } });
    }
    if (path.endsWith("/trace")) return route.fulfill({ json: { trace: { id: "trace-1", status: "COMPLETED", started_at: timestamp, completed_at: timestamp }, root_span: null } });
    return route.fulfill({ status: 503, json: { error: { code: "TEST_FIXTURE_MISSING", message: `No fixture for ${path}` } } });
  });

  return {
    sessions: sessionRows,
    gateSubmission() {
      submissionGate = new Promise<void>((resolve) => { releaseSubmission = resolve; });
    },
    releaseSubmission() { releaseSubmission?.(); submissionGate = null; },
  };
}

test("launcher searches persisted sessions and adapts to phone width", async ({ page }) => {
  await setup(page);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto("/playground");
  await expect(page.getByRole("heading", { name: "Your sessions" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Invoice research" })).toBeVisible();
  await expect(page.getByText("Published v1").first()).toBeVisible();

  await page.getByLabel("Search sessions").fill("supplier");
  await expect(page).toHaveURL(/q=supplier/);
  await expect(page.getByRole("link", { name: "Open Supplier review" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Invoice research" })).toHaveCount(0);

  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByRole("button", { name: /Selected agent Research agent/ })).toBeVisible();
  const geometry = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }));
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width);
  await page.getByRole("button", { name: /Selected agent Research agent/ }).click();
  const dialog = page.getByRole("dialog", { name: "Choose an agent" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("creates a session, retains its prompt until acknowledgment, and resumes run details", async ({ page }) => {
  const fixture = await setup(page);
  fixture.gateSubmission();
  await page.addInitScript(() => {
    const target = window as Window & { __streamingRevealSamples?: string[] };
    target.__streamingRevealSamples = [];
    const sample = () => {
      const response = document.querySelector('[aria-label="Streaming assistant response"]');
      const text = response?.textContent ?? "";
      const samples = target.__streamingRevealSamples;
      if (text && samples?.[samples.length - 1] !== text) samples?.push(text);
      window.requestAnimationFrame(sample);
    };
    window.requestAnimationFrame(sample);
  });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto("/playground");
  await page.getByRole("button", { name: "New session" }).first().click();
  await expect(page).toHaveURL(/session_id=session-new/);
  await expect(page.getByRole("heading", { name: "Research agent playground" })).toBeVisible();

  await page.setViewportSize({ width: 768, height: 900 });
  await page.getByLabel("Message", { exact: true }).fill("Summarize the report");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("SENDING", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("Summarize the report");
  expect(await page.evaluate(() => Object.values(sessionStorage).some((value) => value === "Summarize the report"))).toBe(true);

  fixture.releaseSubmission();
  await expect(page.getByText(responseText, { exact: true })).toBeVisible();
  const revealSamples = await page.evaluate(() => (window as Window & { __streamingRevealSamples?: string[] }).__streamingRevealSamples ?? []);
  expect(new Set(revealSamples).size).toBeGreaterThan(5);
  expect(revealSamples.some((sample) => sample.includes("Here") && !sample.includes(responseText))).toBe(true);
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("");
  expect(await page.evaluate(() => Object.values(sessionStorage).includes("Summarize the report"))).toBe(false);

  await page.getByRole("button", { name: "Run details", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "Run details" });
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText("<$0.01 USD");
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Run details", exact: true })).toBeFocused();

  await page.reload();
  await expect(page.getByText(responseText, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Run details", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Run details" })).toContainText("<$0.01 USD");
  const geometry = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }));
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width);

  await page.route("http://localhost:8000/v1/runs/run-1", (route) => route.fulfill({ json: {
    id: "run-1", agent_id: agentId, agent_version_id: versionId, session_id: "session-new", parent_run_id: null, root_run_id: "run-1", trace_id: "trace-1", status: "FAILED",
    input: { type: "text", text: "Summarize the report" }, output: { type: "text", text: responseText }, usage: { total_tokens: 31 }, estimated_cost: "0.000004",
    error: { code: "PROVIDER_RATE_LIMITED", message: "Provider temporarily rate limited the request.", retryable: true }, started_at: timestamp, completed_at: timestamp, created_at: timestamp, execution_mode: "sync", result_status: "PARTIAL",
  } }));
  await page.reload();
  await expect(page.locator(".playground-failure-card")).toContainText("Provider temporarily rate limited the request.");
  await expect(page.getByText("Partial response").first()).toBeVisible();
  await page.getByText("Technical diagnostics").click();
  await expect(page.getByText("PROVIDER_RATE_LIMITED")).toBeVisible();
  await page.getByRole("button", { name: "Edit and resubmit" }).click();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("Summarize the report");
});

test("guards navigation while a synchronous run is active", async ({ page }) => {
  let runStatus: "RUNNING" | "CANCELLED" = "RUNNING";
  const activeRun = () => ({ id: "run-pending", agent_id: agentId, agent_version_id: versionId, session_id: "session-new", parent_run_id: null, root_run_id: "run-pending", trace_id: "trace-pending", status: runStatus, input: { type: "text", text: "Keep working" }, output: null, usage: null, estimated_cost: null, error: null, started_at: timestamp, completed_at: runStatus === "CANCELLED" ? timestamp : null, created_at: timestamp, execution_mode: "sync", result_status: runStatus === "RUNNING" ? "PARTIAL" : "COMPLETE" });
  await setup(page, async (route, path) => {
    if (path.endsWith("/runs:stream")) {
      return route.fulfill({
        contentType: "text/event-stream",
        body: `event: run.started\ndata: ${JSON.stringify({ run_id: "run-pending", trace_id: "trace-pending", agent_version_id: versionId })}\n\n`,
      }).then(() => true);
    }
    if (path === "/v1/runs/run-pending:cancel") {
      runStatus = "CANCELLED";
      return route.fulfill({ json: activeRun() }).then(() => true);
    }
    if (path === "/v1/runs/run-pending") {
      return route.fulfill({ json: activeRun() }).then(() => true);
    }
    if (path === "/v1/runs/run-pending") {
      return route.fulfill({ json: { id: "run-pending", agent_id: agentId, agent_version_id: versionId, session_id: "session-new", parent_run_id: null, root_run_id: "run-pending", trace_id: "trace-pending", status: "COMPLETED", input: { type: "text", text: "Keep working" }, output: null, usage: null, estimated_cost: null, error: null, started_at: timestamp, completed_at: timestamp, created_at: timestamp, execution_mode: "sync", result_status: "COMPLETE" } }).then(() => true);
    }
    return false;
  });
  await page.goto("/playground");
  await page.getByRole("button", { name: "New session" }).first().click();
  await page.getByLabel("Message", { exact: true }).fill("Keep working");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("RUNNING", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Back to agent" }).click();
  const guard = page.getByRole("dialog", { name: "This run is still active" });
  await expect(guard).toBeVisible();
  await guard.getByRole("button", { name: "Stay" }).click();
  await expect(guard).toHaveCount(0);
  await page.getByRole("button", { name: "Back to agent" }).click();
  await page.getByRole("dialog", { name: "This run is still active" }).getByRole("button", { name: "Stop and leave" }).click();
  await expect(page).toHaveURL(new RegExp(`/agents/${agentId}$`));
});
