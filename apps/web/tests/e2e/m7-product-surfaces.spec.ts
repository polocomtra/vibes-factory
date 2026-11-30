import { expect, test, type Page } from "@playwright/test";

const workspaceId = "workspace-m7";
const serverId = "mcp-m7";
const traceId = "trace-m7-failure";

const summary = {
  period: { from: "2026-11-01T00:00:00Z", to: "2026-11-08T00:00:00Z" },
  filters: {},
  runs: { total: 2, completed: 1, failed: 1, cancelled: 0, in_progress: 0, success_rate: 0.5, failure_rate: 0.5 },
  latency: { average_ms: 1250, p95_ms: 1800 },
  model_latency: { average_ms: 1100 },
  usage: { input_tokens: 120, output_tokens: 90 },
  estimated_cost: "0.00012",
  currency: "USD",
  tool_failures: { count: 0, rate: 0 },
  data_quality: { accounted_runs: 2, legacy_runs: 0, usage_complete_runs: 2, cost_complete_runs: 2, missing_pricing_or_usage_calls: 0, estimated_input_calls: 0, estimated_output_calls: 0, cost_complete: true },
};

const emptySummary = {
  ...summary,
  runs: { total: 0, completed: 0, failed: 0, cancelled: 0, in_progress: 0, success_rate: 0, failure_rate: 0 },
  data_quality: { ...summary.data_quality, accounted_runs: 0 },
};

async function authenticatedApi(page: Page, mode: "populated" | "empty" | "failure" = "populated") {
  const summaryRequests: URL[] = [];
  await page.route("http://localhost:8000/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/v1/me") return route.fulfill({ json: { email: "m7@example.test" } });
    if (path === "/v1/workspaces") return route.fulfill({ json: { data: [{ id: workspaceId, name: "M7 workspace", role: "OWNER" }] } });
    if (mode === "failure" && path.startsWith("/v1/")) return route.fulfill({ status: 503, json: { detail: "Fixture resource unavailable" } });
    if (path === `/v1/workspaces/${workspaceId}/monitoring/options`) return route.fulfill({ json: { agents: [], models: [] } });
    if (path.endsWith("/monitoring/summary")) { summaryRequests.push(url); return route.fulfill({ json: mode === "empty" ? emptySummary : summary }); }
    if (path.endsWith("/monitoring/timeseries")) return route.fulfill({ json: { metric: url.searchParams.get("metric"), interval: "1d", points: mode === "empty" ? [] : [{ timestamp: "2026-11-01T00:00:00Z", value: 2, complete: true }, { timestamp: "2026-11-02T00:00:00Z", value: 1, complete: true }] } });
    if (path === "/v1/traces") return route.fulfill({ json: { data: [
      { id: traceId, agent_id: "agent-m7", agent_name: "Research agent", agent_version_id: "version-m7", run_id: "run-m7", session_id: "session-m7", workflow_id: null, workflow_run_id: null, status: "FAILED", started_at: new Date().toISOString(), completed_at: new Date().toISOString(), duration_ms: 1250, input_text: "Find a source for this claim", output_text: null, error_code: "PROVIDER_UNAVAILABLE" },
      { id: "trace-m7-success", agent_id: "agent-m7", agent_name: "Research agent", agent_version_id: "version-m7", run_id: "run-m6", session_id: "session-m6", workflow_id: null, workflow_run_id: null, status: "COMPLETED", started_at: new Date().toISOString(), completed_at: new Date().toISOString(), duration_ms: 900, input_text: "Summarize the report", output_text: "Summary ready", error_code: null },
    ].filter(() => mode !== "empty"), pagination: { next_cursor: null, has_more: false } } });
    if (path === `/v1/workspaces/${workspaceId}/mcp-servers`) return route.fulfill({ json: { data: [{ id: serverId, workspace_id: workspaceId, name: "Research MCP", transport: "STREAMABLE_HTTP", endpoint: "https://mcp.example.test", credential_id: null, status: "ACTIVE", connection_status: "CONNECTED", protocol_version: "2025-03-26", server_info: {}, capabilities: {}, last_error_code: null, last_tested_at: new Date().toISOString(), last_discovered_at: null, tool_count: 0, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }], pagination: { next_cursor: null, has_more: false } } });
    if (path === `/v1/mcp-servers/${serverId}/tools`) return route.fulfill({ json: { data: [], pagination: { next_cursor: null, has_more: false } } });
    if (path.includes("/credentials")) return route.fulfill({ json: { data: [], pagination: { next_cursor: null, has_more: false } } });
    if (path.endsWith("/agents")) return route.fulfill({ json: { data: [], pagination: { next_cursor: null, has_more: false } } });
    if (path === "/v1/models") return route.fulfill({ json: { data: [] } });
    if (path === `/v1/evaluation-datasets/dataset-m7`) return route.fulfill({ json: { id: "dataset-m7", workspace_id: workspaceId, name: "Regression suite", description: "Known quality checks", case_count: 0, created_at: new Date().toISOString(), updated_at: new Date().toISOString() } });
    if (path === `/v1/evaluation-datasets/dataset-m7/cases` || path === `/v1/evaluation-datasets/dataset-m7/runs`) return route.fulfill({ json: { data: [] } });
    return route.fulfill({ status: 503, json: { detail: `Fixture unavailable: ${path}` } });
  });
  return summaryRequests;
}

test("Dashboard exposes date filters and actionable recent root traces", async ({ page }) => {
  const summaryRequests = await authenticatedApi(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect(page.getByText("Agent runs", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recent root traces" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Review failure/ })).toHaveAttribute("href", `/traces/${traceId}`);

  await page.getByRole("combobox", { name: "Dashboard date range" }).click();
  await page.getByRole("option", { name: "Last 24 hours" }).click();
  await expect.poll(() => summaryRequests.length).toBeGreaterThan(1);
  const range = summaryRequests.at(-1)!;
  expect(new Date(range.searchParams.get("to")!).getTime() - new Date(range.searchParams.get("from")!).getTime()).toBe(86_400_000);
});

test("Monitoring drills into traces with the exact filtered date range", async ({ page }) => {
  await authenticatedApi(page);
  await page.goto("/monitoring");
  await expect(page.getByRole("heading", { name: "Monitoring" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Root traces" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Review failure" })).toHaveAttribute("href", `/traces/${traceId}`);
  await page.getByRole("link", { name: "Open filtered traces" }).click();
  await expect(page).toHaveURL(/\/traces\?.*started_after=.*started_before=/);
  await expect(page.getByText("Scope: M7 workspace")).toBeVisible();
});

test("Dashboard and Monitoring present explicit zero-data and unavailable states", async ({ page }) => {
  await authenticatedApi(page, "empty");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "No agent runs in this period" })).toBeVisible();
  await expect(page.getByText("No root traces were recorded in this date range.")).toBeVisible();
  await page.goto("/monitoring");
  await expect(page.getByText("No runs in this period")).toBeVisible();
  await expect(page.getByText("No root traces match the selected filters.")).toBeVisible();

  await authenticatedApi(page, "failure");
  await page.goto("/");
  await expect(page.locator(".dashboard-v2-error")).toContainText("Fixture resource unavailable");
  await page.goto("/monitoring");
  await expect(page.locator(".monitoring-alert.error")).toContainText("Monitoring data could not be loaded.");
});

test("Evaluation views are URL-addressable and run setup opens in a drawer", async ({ page }) => {
  await authenticatedApi(page);
  await page.goto("/evaluations/dataset-m7?view=cases");
  await expect(page.getByRole("heading", { name: "Regression suite" })).toBeVisible();
  await page.getByRole("tab", { name: "Results" }).click();
  await expect(page).toHaveURL(/view=results/);
  await page.getByRole("button", { name: "Run evaluation" }).click();
  await expect(page.getByRole("dialog", { name: "Evaluate a version" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Evaluate a version" })).toHaveCount(0);
});

test("MCP server detail remains selected on its dedicated route after reload", async ({ page }) => {
  await authenticatedApi(page);
  await page.goto("/mcp-servers");
  await expect(page.getByRole("heading", { name: "MCP Servers", exact: true })).toBeVisible();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(page.getByText("Discovery not run", { exact: true })).toBeVisible();
  await page.locator(".mcp-server-card-main").filter({ hasText: "Research MCP" }).click();
  await expect(page).toHaveURL(new RegExp(`/mcp-servers/${serverId}$`));
  await expect(page.getByRole("complementary", { name: "Research MCP details" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Discover tools" })).toBeVisible();
  await expect(page.getByText("Run discovery to load tools.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("complementary", { name: "Research MCP details" })).toBeVisible();
});

test("sign-in supports password visibility and password recovery entry", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Sign in to VibesFactory" })).toBeVisible();
  await expect(page.locator("#password")).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(page.locator("#password")).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Hide password" }).click();
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send recovery link" })).toBeVisible();
  await page.goto("/auth/recovery");
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await expect(page.locator("#new-password")).toBeVisible();
});
