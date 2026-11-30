import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const workspaceId = "workspace-m7-gates";
const toolId = "tool-m7-gates";
const toolVersionId = "tool-version-m7-gates";
const knowledgeId = "knowledge-m7-gates";
const memoryStoreId = "memory-m7-gates";
const deploymentId = "deployment-m7-gates";
const approvalId = "approval-m7-gates";
const now = "2026-11-29T08:00:00Z";
const pageOf = <T,>(data: T[]) => ({ data, pagination: { next_cursor: null, has_more: false } });

const tool = {
  id: toolId, workspace_id: workspaceId, name: "Research HTTP", slug: "research-http",
  description: "Search the research service", type: "HTTP", status: "ACTIVE",
  latest_version_number: 2, built_in: false, mcp_server_id: null, mcp_server_name: null,
  versions: [{ id: toolVersionId, version_number: 2, name: "Research HTTP v2", executor_type: "HTTP", risk_level: "LOW", created_at: now }],
  created_at: now, updated_at: now,
};

const toolVersion = {
  id: toolVersionId, tool_id: toolId, workspace_id: workspaceId, version_number: 2,
  name: "Research HTTP v2", description: "Search the research service",
  input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  output_schema: { type: "object", properties: { result: { type: "string" } } },
  executor: { type: "HTTP", config: { endpoint: "https://tools.example.test/search", api_key: "do-not-render-this", headers: { "x-access-token": "also-secret" } } },
  mcp_server_id: null, timeout_seconds: 20, retry_policy: { max_attempts: 2 }, risk_level: "LOW",
  side_effect: false, idempotent: true, created_at: now,
};

const knowledgeBase = {
  id: knowledgeId, workspace_id: workspaceId, name: "Research library", description: "Current policies",
  status: "ACTIVE", embedding_model: "text-embedding", embedding_revision: "v1",
  embedding_dimensions: 1536, document_count: 1, ready_document_count: 0, metadata: {}, created_at: now, updated_at: now,
};

const document = {
  id: "document-m7-gates", knowledge_base_id: knowledgeId, filename: "policy.pdf", mime_type: "application/pdf",
  size_bytes: 4096, status: "FAILED", ingestion_generation: 1, active_generation: null, is_queryable: false,
  page_count: 3, chunk_count: 0, token_count: 0, error_code: "INGESTION_FAILED",
  error_message: "The PDF could not be indexed. Upload a readable copy and retry.", created_at: now, updated_at: now,
};

const memoryStore = {
  id: memoryStoreId, workspace_id: workspaceId, name: "Customer memory", description: "Durable facts",
  embedding_provider: "openai", embedding_model: "embedding-test", embedding_revision: "v1",
  embedding_dimensions: 1536, configuration: {}, created_at: now, updated_at: now,
};

const memoryItems = [
  {
    id: "memory-runtime", workspace_id: workspaceId, memory_store_id: memoryStoreId, user_id: null, agent_id: "agent-m7",
    type: "SEMANTIC", content: "Customer prefers concise summaries.", importance: 0.8, confidence: 0.92,
    source_session_id: "session-m7", source_run_id: "run-m7-runtime", metadata: {}, created_at: now, updated_at: now, expires_at: null,
  },
  {
    id: "memory-manual", workspace_id: workspaceId, memory_store_id: memoryStoreId, user_id: "user-m7", agent_id: null,
    type: "PROFILE", content: "Preferred language is English.", importance: 0.7, confidence: 0.9,
    source_session_id: null, source_run_id: null, metadata: {}, created_at: now, updated_at: now, expires_at: null,
  },
];

const deployment = {
  id: deploymentId, workspace_id: workspaceId, agent_id: "agent-m7", agent_name: "Research agent",
  agent_version_id: "version-m7-2", agent_version_number: 2, name: "Research production", slug: "research-production",
  environment: "PRODUCTION", status: "ACTIVE", created_at: now, updated_at: now,
};

const approval = {
  id: approvalId, workspace_id: workspaceId, kind: "TOOL_CALL", run_id: "run-m7-gates",
  workflow_run_id: null, workflow_node_run_id: null, tool_version_id: toolVersionId, tool_call_id: "call-m7",
  status: "PENDING", requested_action: "Send a customer update", arguments: { email: "[REDACTED]", subject: "Policy update" },
  risk_reason: "This action sends an external message.", expires_at: "2030-11-29T10:00:00Z", requested_at: now,
  resolved_at: null, resolved_by: null,
};

async function mockApi(page: Page, options: { role?: "OWNER" | "MEMBER"; mode?: "populated" | "empty" | "failure" | "forbidden"; memoryEmpty?: boolean } = {}) {
  const role = options.role ?? "OWNER";
  const mode = options.mode ?? "populated";
  let currentApproval = approval;
  await page.route("http://localhost:8000/**", async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === "/v1/me") return route.fulfill({ json: { email: "m7-gates@example.test" } });
    if (pathname === "/v1/workspaces") return route.fulfill({ json: pageOf([{ id: workspaceId, name: "M7 gate workspace", slug: "m7-gate-workspace", role }]) });
    if (mode === "failure" && pathname.startsWith("/v1/")) return route.fulfill({ status: 503, json: { detail: "Fixture resource unavailable" } });
    if (mode === "forbidden" && pathname.startsWith("/v1/")) return route.fulfill({ status: 403, json: { detail: "Workspace permission denied" } });
    const empty = mode === "empty";

    if (pathname === `/v1/workspaces/${workspaceId}/tools`) return route.fulfill({ json: pageOf(empty ? [] : [tool]) });
    if (pathname === `/v1/tools/${toolId}`) return route.fulfill({ json: tool });
    if (pathname === `/v1/tools/${toolId}/versions/${toolVersionId}`) return route.fulfill({ json: toolVersion });
    if (pathname === `/v1/tool-versions/${toolVersionId}:test`) return route.fulfill({ json: { status: "completed", output: { result: "Two sources found." }, duration_ms: 42 } });

    if (pathname === `/v1/workspaces/${workspaceId}/knowledge-bases`) return route.fulfill({ json: pageOf(empty ? [] : [knowledgeBase]) });
    if (pathname === `/v1/knowledge-bases/${knowledgeId}`) return route.fulfill({ json: knowledgeBase });
    if (pathname === `/v1/knowledge-bases/${knowledgeId}/documents`) return route.fulfill({ json: pageOf(empty ? [] : [document]) });

    if (pathname === `/v1/workspaces/${workspaceId}/memory-stores`) return route.fulfill({ json: pageOf(empty ? [] : [memoryStore]) });
    if (pathname === `/v1/workspaces/${workspaceId}/agents`) return route.fulfill({ json: pageOf([{ id: "agent-m7", workspace_id: workspaceId, name: "Research agent", slug: "research-agent", description: null, status: "ACTIVE", latest_version_number: 2, created_at: now, updated_at: now }]) });
    if (pathname === `/v1/workspaces/${workspaceId}/guardrails`) return route.fulfill({ json: pageOf([]) });
    if (pathname === "/v1/agents/agent-m7/draft/guardrails") return route.fulfill({ json: { enabled: true, baseline_version: 7, baseline_source: "PLATFORM_DEFAULT", bindings: [] } });
    if (pathname === `/v1/workspaces/${workspaceId}/evaluation-datasets`) return route.fulfill({ json: pageOf([]) });
    if (pathname === `/v1/workspaces/${workspaceId}/members`) return route.fulfill({ json: pageOf([{ user_id: "user-m7", email: "member@example.test", role, created_at: now }]) });
    if (pathname.includes(`/workspaces/${workspaceId}/credentials`)) return route.fulfill({ json: pageOf([]) });
    if (pathname === `/v1/memory-stores/${memoryStoreId}/items`) return route.fulfill({ json: pageOf(empty || options.memoryEmpty ? [] : memoryItems) });

    if (pathname === `/v1/workspaces/${workspaceId}/deployments`) return route.fulfill({ json: pageOf(empty ? [] : [deployment]) });
    if (pathname === `/v1/deployments/${deploymentId}`) return route.fulfill({ json: deployment });
    if (pathname === `/v1/deployments/${deploymentId}/api-keys` && route.request().method() === "POST") return route.fulfill({ status: 201, json: { id: "api-key-m7", workspace_id: workspaceId, deployment_id: deploymentId, name: "Production server", key_prefix: "vf_live_abcd", key: "vf_live_one_time_secret", created_at: now, last_used_at: null, expires_at: null, revoked_at: null } });
    if (pathname === `/v1/deployments/${deploymentId}/api-keys`) return route.fulfill({ json: pageOf([]) });
    if (pathname === "/v1/agents/agent-m7/versions") return route.fulfill({ json: pageOf([{ id: "version-m7-2", agent_id: "agent-m7", version_number: 2, change_note: "Production release", created_at: now }]) });

    if (pathname === `/v1/approval-requests/${approvalId}:reject` && route.request().method() === "POST") {
      currentApproval = { ...approval, status: "REJECTED", resolved_at: "2026-11-29T08:05:00Z" };
      return route.fulfill({ status: 202, json: currentApproval });
    }
    if (pathname === `/v1/workspaces/${workspaceId}/approval-requests`) return route.fulfill({ json: pageOf(empty ? [] : [currentApproval]) });
    return route.fulfill({ status: 404, json: { detail: `No fixture for ${pathname}` } });
  });
}

test("tool detail shows configuration, immutable schemas, safe test controls, and results", async ({ page }) => {
  await mockApi(page);
  await page.goto(`/tools/${toolId}`);
  await expect(page.getByRole("heading", { name: "Research HTTP" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Executor configuration" })).toBeVisible();
  const configCode = page.getByRole("region", { name: "Tool details" }).locator(".resource-detail-code").first();
  await expect(configCode).toContainText("[REDACTED]");
  await expect(configCode).not.toContainText("do-not-render-this");
  await expect(configCode).not.toContainText("also-secret");
  await expect(page.getByRole("heading", { name: "Input schema" })).toBeVisible();
  await expect(page.getByLabel("Published tool version")).toBeVisible();
  await page.getByLabel("Request arguments (JSON)").fill('{"query":"recent research"}');
  await page.getByRole("button", { name: "Test version" }).click();
  await expect(page.locator(".resource-tool-test-result")).toContainText("Test completed");
  await expect(page.getByText("Two sources found.")).toBeVisible();
});

test("knowledge detail prioritizes failed ingestion and offers retry controls", async ({ page }) => {
  await mockApi(page);
  await page.goto(`/knowledge/${knowledgeId}`);
  await expect(page.getByRole("heading", { name: "Research library" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
  await expect(page.getByText("policy.pdf")).toBeVisible();
  await expect(page.getByText("The PDF could not be indexed. Upload a readable copy and retry.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry policy.pdf" })).toBeVisible();
  await expect(page.getByText(/0 sources/)).toHaveCount(0);
});

test("knowledge and memory detail pages explain empty source and item states", async ({ page }) => {
  await mockApi(page, { mode: "empty" });
  await page.goto(`/knowledge/${knowledgeId}`);
  await expect(page.getByRole("heading", { name: "No documents uploaded" })).toBeVisible();
  await mockApi(page, { memoryEmpty: true });
  await page.goto(`/memory/${memoryStoreId}`);
  await expect(page.getByRole("heading", { name: "No memories match these filters" })).toBeVisible();
  await expect(page.locator(".memory-empty").getByRole("button", { name: "Add memory" })).toBeVisible();
});

test("memory details distinguish type, workspace scope, confidence, and runtime versus manual origin", async ({ page }) => {
  await mockApi(page);
  await page.goto(`/memory/${memoryStoreId}`);
  await expect(page.getByRole("heading", { name: "Customer memory" })).toBeVisible();
  await expect(page.getByText("SEMANTIC", { exact: true })).toBeVisible();
  await expect(page.getByText("Agent global · Research agent")).toBeVisible();
  await expect(page.getByText("Confidence 92%")).toBeVisible();
  await expect(page.getByText("Runtime", { exact: true })).toBeVisible();
  await expect(page.getByText("Run run-m7-r…", { exact: true })).toBeVisible();
  await expect(page.getByText("Session session-…", { exact: true })).toBeVisible();
  await expect(page.getByText("My memory")).toBeVisible();
  await expect(page.getByText("Manual", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Edit memory:/ })).toHaveCount(2);
});

test("deployment member view preserves invocation guidance and hides owner-only controls", async ({ page }) => {
  await mockApi(page, { role: "MEMBER" });
  await page.goto(`/deployments/${deploymentId}`);
  await expect(page.getByRole("heading", { name: "Research production" })).toBeVisible();
  await expect(page.getByText("Production runs use the version pinned here.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Public invocation" })).toBeVisible();
  await expect(page.getByText("Keep the API key on your server.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create key" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Change version" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Disable" })).toHaveCount(0);
});

test("deployment owner sees production impact and a one-time key dialog", async ({ page }) => {
  await mockApi(page, { role: "OWNER" });
  await page.goto(`/deployments/${deploymentId}`);
  await expect(page.getByText("Production runs use the version pinned here.")).toBeVisible();
  await page.getByRole("button", { name: "Create key" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading")).toBeFocused();
  await page.getByLabel("Key name").fill("Production server");
  await dialog.getByRole("button", { name: "Create key", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Copy this key now" })).toBeVisible();
  await expect(dialog).toContainText("vf_live_one_time_secret");
  await expect(dialog).toContainText("The console does not save it.");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("vf_live_one_time_secret")).toHaveCount(0);
});

test("approval detail names its affected resource and exposes redacted arguments before a decision", async ({ page }) => {
  await mockApi(page);
  await page.goto("/approvals");
  await expect(page.getByRole("heading", { name: "Approvals" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Send a customer update" })).toBeVisible();
  await expect(page.getByText("Affected resource")).toBeVisible();
  await expect(page.getByText(/Tool version · tool-ver/)).toBeVisible();
  await expect(page.getByText("This action sends an external message.")).toBeVisible();
  await expect(page.getByText("Redacted view")).toBeVisible();
  await expect(page.getByText('"[REDACTED]"')).toBeVisible();
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Reject action?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Reject action?" });
  await confirm.getByRole("button", { name: "Reject action" }).click();
  await expect(page.getByText("REJECTED", { exact: true })).toBeVisible();
  await expect(page.getByText("Resolved")).toBeVisible();
});

test("M7 catalogs present explicit empty and unavailable states", async ({ page }) => {
  await mockApi(page, { mode: "empty" });
  await page.goto("/tools");
  await expect(page.getByRole("heading", { name: "No tools found" })).toBeVisible();
  await page.goto("/knowledge");
  await expect(page.getByRole("heading", { name: "No active knowledge bases yet" })).toBeVisible();
  await page.goto("/memory");
  await expect(page.getByRole("heading", { name: "Create a memory store" })).toBeVisible();
  await page.goto("/deployments");
  await expect(page.getByRole("heading", { name: "No deployments yet" })).toBeVisible();
  await page.goto("/approvals");
  await expect(page.getByRole("heading", { name: "No pending approvals" })).toBeVisible();

  await mockApi(page, { mode: "failure" });
  await page.goto("/tools");
  await expect(page.getByText("Fixture resource unavailable")).toBeVisible();
  await page.goto("/knowledge");
  await expect(page.locator(".form-error")).toContainText("Fixture resource unavailable");
  await page.goto("/memory");
  await expect(page.getByRole("heading", { name: "Memory stores are unavailable" })).toBeVisible();
  await page.goto("/deployments");
  await expect(page.locator(".form-error")).toContainText("Fixture resource unavailable");
  await page.goto("/approvals");
  await expect(page.locator(".form-error")).toContainText("Fixture resource unavailable");
});

test("workspace permission failures stay explicit on the M7 surfaces", async ({ page }) => {
  await mockApi(page, { mode: "forbidden" });
  await page.goto("/tools");
  await expect(page.locator(".form-error")).toContainText("Workspace permission denied");
  await page.goto("/knowledge");
  await expect(page.locator(".form-error")).toContainText("Workspace permission denied");
  await page.goto("/memory");
  await expect(page.getByRole("heading", { name: "Memory stores are unavailable" })).toBeVisible();
  await page.goto("/deployments");
  await expect(page.locator(".form-error")).toContainText("Workspace permission denied");
  await page.goto("/approvals");
  await expect(page.locator(".form-error")).toContainText("Workspace permission denied");
});

test("guardrails and evaluations show API-backed baseline and empty or unavailable states", async ({ page }) => {
  await mockApi(page, { mode: "empty" });
  await page.goto("/guardrails");
  await expect(page.getByText("Platform baseline v7")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Guardrail checkpoints" })).toBeVisible();
  await page.goto("/evaluations");
  await expect(page.getByRole("heading", { name: "No evaluation datasets yet" })).toBeVisible();

  await mockApi(page, { mode: "failure" });
  await page.goto("/guardrails");
  await expect(page.locator(".form-error")).toContainText("Fixture resource unavailable");
  await page.goto("/evaluations");
  await expect(page.locator(".evaluation-feedback")).toContainText("Fixture resource unavailable");
});

test("settings gives members clear read-only member and credential access", async ({ page }) => {
  await mockApi(page, { role: "MEMBER" });
  await page.goto("/settings?tab=members");
  await expect(page.getByRole("heading", { name: "Members" })).toBeVisible();
  await expect(page.getByText("member@example.test")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add member" })).toHaveCount(0);
  await page.goto("/settings?tab=credentials");
  await expect(page.getByRole("heading", { name: "Credentials" })).toBeVisible();
  await expect(page.getByText("only the workspace owner can add, rotate, or revoke secrets.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add credential" })).toHaveCount(0);
  await expect(page.locator("main").getByRole("link", { name: "Model connections" })).toBeVisible();
});

test("populated M7 resource screens have no serious axe violations", async ({ page }) => {
  await mockApi(page);
  const routes = [
    `/tools/${toolId}`,
    `/knowledge/${knowledgeId}`,
    `/memory/${memoryStoreId}`,
    `/deployments/${deploymentId}`,
    "/approvals",
  ];
  const violations: Array<{ route: string; id: string; impact: string | null; nodes: Array<{ target: string[]; summary: string | undefined }> }> = [];
  await page.goto("/login");
  for (const theme of ["dark", "light"]) {
    await page.evaluate((value) => localStorage.setItem("vf-theme", value), theme);
    for (const route of routes) {
      await page.goto(route);
      await expect(page.locator("main")).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.waitForFunction(() => [...document.querySelectorAll(".desktop-sidebar .nav-item")].every((item) => item.getAnimations().every((animation) => animation.playState !== "running")));
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      violations.push(...results.violations.filter((issue) => issue.impact === "critical" || issue.impact === "serious").map((issue) => ({ route, id: issue.id, impact: issue.impact, nodes: issue.nodes.map((node) => ({ target: node.target, summary: node.failureSummary })) })));
    }
  }
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
});

test("populated M7 surfaces reflow at phone, tablet, desktop, and landscape sizes in both themes", async ({ page }) => {
  test.setTimeout(180_000);
  await mockApi(page);
  const routes = [`/tools/${toolId}`, `/knowledge/${knowledgeId}`, `/memory/${memoryStoreId}`, `/deployments/${deploymentId}`, "/approvals"];
  const viewports = [
    { width: 375, height: 812 },
    { width: 768, height: 900 },
    { width: 1440, height: 1000 },
    { width: 844, height: 390 },
  ];
  const overflow: Array<{ route: string; theme: string; width: number; scrollWidth: number }> = [];
  await page.goto("/login");
  for (const theme of ["dark", "light"]) {
    await page.evaluate((value) => localStorage.setItem("vf-theme", value), theme);
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      for (const route of routes) {
        await page.goto(route);
        await expect(page.locator("main")).toBeVisible();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        if (scrollWidth > viewport.width) overflow.push({ route, theme, width: viewport.width, scrollWidth });
      }
    }
  }
  expect(overflow, JSON.stringify(overflow, null, 2)).toEqual([]);
});
