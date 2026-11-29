import { expect, test } from "@playwright/test";

const traceId = "trace-workspace-scope";
const workspaces = [
  { id: "workspace-one", name: "Research", role: "OWNER" },
  { id: "workspace-two", name: "Operations", role: "MEMBER" },
];

test("trace list defaults to compact view and keeps workspace scope on trace return", async ({ page }) => {
  const requested: string[] = [];
  await page.route("http://localhost:8000/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/v1/me") return route.fulfill({ json: { email: "trace@example.test" } });
    if (url.pathname === "/v1/workspaces") return route.fulfill({ json: { data: workspaces } });
    if (url.pathname === "/v1/traces") {
      requested.push(url.searchParams.get("workspace_id") ?? "all");
      return route.fulfill({ json: { data: [{
        id: traceId,
        agent_id: "agent-one",
        agent_name: "Research assistant",
        agent_version_id: "version-one",
        run_id: "run-one",
        session_id: "session-one",
        workflow_id: null,
        workflow_run_id: null,
        status: "COMPLETED",
        started_at: "2026-11-01T12:00:00Z",
        completed_at: "2026-11-01T12:00:02Z",
        duration_ms: 2000,
        input_text: "Summarize the latest research",
        output_text: "Summary ready",
        error_code: null,
      }], pagination: { next_cursor: null, has_more: false } } });
    }
    return route.fulfill({ status: 503, json: { detail: "Trace detail fixture unavailable." } });
  });

  await page.goto("/traces");
  await expect(page.getByRole("heading", { name: "Traces" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Trace layout" }).getByRole("button", { name: "List view" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Scope: All accessible workspaces")).toBeVisible();

  await page.getByRole("combobox", { name: "Filter traces by workspace" }).click();
  await page.getByRole("option", { name: "Operations" }).click();
  await expect.poll(() => requested.at(-1)).toBe("workspace-two");
  await expect(page).toHaveURL(/workspace_id=workspace-two/);
  await expect(page.getByText("Scope: Operations")).toBeVisible();
  await page.getByRole("button", { name: "Open trace" }).click();
  await expect(page).toHaveURL(/returnTo=/);
  await page.getByRole("button", { name: "All traces" }).click();
  await expect(page).toHaveURL(/\/traces\?workspace_id=workspace-two/);
  await expect(page.getByText("Scope: Operations")).toBeVisible();
});
