import { expect, test } from "@playwright/test";

const routes = [
  "/",
  "/agents",
  "/agents/new",
  "/agents/visual-audit",
  "/agents/visual-audit/playground",
  "/approvals",
  "/deployments",
  "/deployments/visual-audit",
  "/evaluations",
  "/evaluations/visual-audit",
  "/guardrails",
  "/knowledge",
  "/knowledge/visual-audit",
  "/login",
  "/mcp-servers",
  "/mcp-servers/visual-audit",
  "/memory",
  "/memory/visual-audit",
  "/monitoring",
  "/playground",
  "/settings",
  "/settings/model-connections",
  "/settings/model-connections/visual-audit",
  "/tools",
  "/tools/visual-audit",
  "/traces",
  "/traces/visual-audit",
  "/workflow-runs/visual-audit",
  "/workflows",
  "/workflows/visual-audit",
  "/workflows/visual-audit/chat",
  "/workflows/visual-audit/runs",
];

const viewports = [
  { width: 844, height: 390 },
  { width: 375, height: 812 },
  { width: 390, height: 844 },
  { width: 768, height: 900 },
  { width: 1024, height: 900 },
  { width: 1440, height: 1000 },
];

test("existing routes reflow without page-level horizontal overflow in both themes", async ({ browser }) => {
  test.setTimeout(240_000);
  const overflow: Array<{ route: string; theme: string; width: number; scrollWidth: number }> = [];

  for (const theme of ["dark", "light"] as const) {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    await context.addInitScript((value) => localStorage.setItem("vf-theme", value), theme);
    const page = await context.newPage();
    await page.route("http://localhost:8000/**", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/v1/me") {
        return route.fulfill({ json: { email: "visual-audit@example.test" } });
      }
      if (url.pathname === "/v1/workspaces") {
        return route.fulfill({ json: { data: [{ id: "workspace-visual-audit", name: "Visual audit workspace", role: "OWNER" }] } });
      }
      return route.fulfill({ status: 503, json: { detail: "Visual audit fixture: resource data unavailable" } });
    });

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      for (const route of routes) {
        await page.goto(route, { waitUntil: "domcontentloaded" });
        if (route === "/login") {
          await expect(page.locator(".login-page")).toBeVisible();
        } else {
          await expect(page.locator(".app-shell")).toBeVisible();
        }
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        if (scrollWidth > viewport.width) overflow.push({ route, theme, width: viewport.width, scrollWidth });
      }
    }

    await context.close();
  }

  expect(overflow, JSON.stringify(overflow, null, 2)).toEqual([]);
});
