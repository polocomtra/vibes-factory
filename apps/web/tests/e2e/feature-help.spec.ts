import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test.describe("feature help dialog", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("http://localhost:8000/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/v1/me") return route.fulfill({ json: { email: "help@example.test" } });
      if (url.pathname === "/v1/workspaces") return route.fulfill({ json: { data: [{ id: "workspace-help", name: "Help workspace", role: "OWNER" }] } });
      return route.fulfill({ status: 503, json: { detail: "Feature help fixture: resource data unavailable" } });
    });
    await page.goto("/login");
  });

  test("orders Platform between Build and Operate with System links at the bottom", async ({ page }) => {
    await page.goto("/");
    const sidebar = page.locator(".sidebar:visible").first();
    const navigation = sidebar.getByRole("navigation", { name: "Primary navigation" });
    await expect(navigation).toBeVisible();
    const groups = navigation.locator(".nav-group-toggle");
    for (let index = 0; index < await groups.count(); index += 1) {
      const group = groups.nth(index);
      if (await group.getAttribute("aria-expanded") === "false") await group.click();
    }
    const labels = await navigation.locator(".nav-item span").allTextContents();
    expect(labels).toEqual([
      "Dashboard",
      "Agents",
      "Playground",
      "Workflows",
      "Tools",
      "Knowledge",
      "Memory",
      "MCP Servers",
      "Guardrails",
      "Deployments",
      "Approvals",
      "Traces",
      "Monitoring",
      "Evaluations",
    ]);
    expect(await navigation.locator(".nav-group-toggle span").allTextContents()).toEqual(["Build", "Platform", "Operate", "Evaluate"]);
    const footerLabels = await sidebar.locator(".sidebar-footer-links .nav-item span").allTextContents();
    expect(footerLabels).toEqual(["Model connections", "Settings"]);
    await expect(sidebar.locator(".sidebar-footer-links").getByRole("link", { name: "Settings" })).toHaveAccessibleName("Settings");
  });

  test("opens from the feature title, contains focus, and closes with Escape", async ({ page }) => {
    const trigger = page.getByRole("button", { name: "How Sign in works" });
    await trigger.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Sign in" })).toBeFocused();
    const closeButton = dialog.getByRole("button", { name: "Close guide" });
    await expect(closeButton).toBeVisible();
    const colors = await closeButton.evaluate((button) => ({
      background: getComputedStyle(button).backgroundColor,
      primary: (() => {
        const probe = document.createElement("span");
        probe.style.backgroundColor = "var(--brand-primary)";
        button.append(probe);
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color;
      })(),
    }));
    expect(colors.background).toBe(colors.primary);
    await expect(dialog.getByRole("heading", { name: "What it is?" })).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "How it works" })).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Before you start" })).toHaveCount(0);

    for (let index = 0; index < 10; index += 1) await page.keyboard.press("Tab");
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);

    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(trigger).toBeFocused();
  });

  test("provides the guide content at a narrow viewport and has no serious dialog violations", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => localStorage.setItem("vf-theme", "light"));
    await page.reload();
    await page.getByRole("button", { name: "How Sign in works" }).click();

    const dialog = page.locator(".feature-help-dialog[open]");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "What it is?" })).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "How it works" })).toBeVisible();
    await expect(dialog.locator(".feature-help-body ul li")).toHaveCount(3);
    await expect(dialog.getByRole("heading", { name: "Related features" })).toHaveCount(0);

    const results = await new AxeBuilder({ page })
      .include(".feature-help-dialog[open]")
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(results.violations.filter((violation) => violation.impact === "critical" || violation.impact === "serious")).toEqual([]);
  });

  test("shows the MCP page description and primary action", async ({ page }) => {
    await page.goto("/mcp-servers");
    const header = page.locator(".mcp-page-header");
    await expect(page.getByRole("heading", { name: "MCP Servers", exact: true })).toBeVisible();
    await expect(header).toContainText("Connect trusted Model Context Protocol servers");
    await expect(header.getByRole("button", { name: "Add MCP server" })).toBeVisible();
  });
});
