import { expect, test, type Page, type Route } from "@playwright/test";

const agentId = "attachment-agent";
const sessionId = "attachment-session";
const versionId = "attachment-version";
const now = "2026-11-28T00:00:00Z";
const empty = { data: [], pagination: { next_cursor: null, has_more: false } };
const file = {
  id: "attachment-one", session_id: sessionId, filename: "report.txt",
  mime_type: "text/plain", size_bytes: 5, status: "READY",
  error_message: null, message_id: null, detached_at: null,
};

async function fixture(page: Page, attachmentRoute: (route: Route) => Promise<void>) {
  await page.route("**/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === `/v1/sessions/${sessionId}/attachments`) return attachmentRoute(route);
    if (path === "/v1/me") return route.fulfill({ json: { email: "attachment@example.test" } });
    if (path === "/v1/workspaces") return route.fulfill({ json: { ...empty, data: [{ id: "workspace-one", name: "Test workspace", role: "OWNER" }] } });
    if (path === `/v1/agents/${agentId}`) return route.fulfill({ json: { id: agentId, workspace_id: "workspace-one", name: "Attachment agent", status: "ACTIVE", created_at: now, updated_at: now } });
    if (path === `/v1/agents/${agentId}/versions`) return route.fulfill({ json: { ...empty, data: [{ id: versionId, agent_id: agentId, version_number: 1, created_at: now }] } });
    if (path === `/v1/agents/${agentId}/versions/${versionId}`) return route.fulfill({ json: { id: versionId, version_number: 1, model: { provider: "openai", name: "test" }, runtime_config: { execution_strategy: "REACTIVE" }, child_agent_bindings: [] } });
    if (path === `/v1/agents/${agentId}/sessions`) return route.fulfill({ json: { ...empty, data: [{ id: sessionId, agent_id: agentId, title: "Attachment test", created_at: now, last_activity_at: now }] } });
    return route.fulfill({ json: empty });
  });
  const loaded = page.waitForResponse((response) => response.url().endsWith(`/v1/sessions/${sessionId}/attachments`) && response.request().method() === "GET");
  await page.goto(`/agents/${agentId}/playground?session_id=${sessionId}`);
  await loaded;
  await expect(page.getByRole("button", { name: "Attach files", exact: true })).toBeVisible();
}

test("keeps a successful upload when status refresh fails and clears the recovered error", async ({ page }) => {
  let uploaded = false;
  let recover = false;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await fixture(page, async (route) => {
    if (route.request().method() === "POST") {
      uploaded = true;
      return route.fulfill({ status: 202, json: file });
    }
    if (uploaded && !recover) return route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE", message: "Status temporarily unavailable" } } });
    return route.fulfill({ json: { ...empty, data: uploaded ? [file] : [], limits: { max_message_count: 5 } } });
  });
  await page.getByLabel("Message", { exact: true }).fill("Summarize the report");
  await page.locator('input[type="file"]').setInputFiles({ name: "report.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(page.getByText("Status temporarily unavailable", { exact: true })).toBeVisible();
  await expect(page.locator(".attachment-file-name")).toHaveText("report.txt");
  await expect(page.locator(".attachment-upload-failure")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeEnabled();
  recover = true;
  await expect(page.getByText("Status temporarily unavailable", { exact: true })).toHaveCount(0, { timeout: 7000 });
  expect(errors).toEqual([]);
});

test("uses the server file limit and reserves in-flight uploads against repeated selection", async ({ page }) => {
  let uploadCount = 0;
  let finishUpload: (() => void) | undefined;
  const uploadGate = new Promise<void>((resolve) => { finishUpload = resolve; });
  await fixture(page, async (route) => {
    if (route.request().method() === "POST") {
      uploadCount += 1;
      await uploadGate;
      return route.fulfill({ status: 202, json: file });
    }
    return route.fulfill({ json: { ...empty, limits: { max_message_count: 1 } } });
  });
  const picker = page.locator('input[type="file"]');
  await picker.setInputFiles({ name: "report.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect.poll(() => uploadCount).toBe(1);
  await picker.setInputFiles({ name: "second.txt", mimeType: "text/plain", buffer: Buffer.from("world") });
  await expect(page.getByText("Choose up to 1 file for one message.", { exact: true })).toBeVisible();
  expect(uploadCount).toBe(1);
  finishUpload?.();
  await expect(page.getByText("Uploading 1 file(s)…", { exact: true })).toHaveCount(0);
});

test("submits new file IDs, renders historical download cards, and detaches submitted files", async ({ page }) => {
  let submitted = false;
  let detached = false;
  let selectedIds: string[] = [];
  const runId = "attachment-run";
  const message = { id: "user-message", session_id: sessionId, run_id: runId, role: "USER", sequence_no: 1, content: { type: "text", text: "Summarize", attachment_ids: [file.id] }, created_at: now };
  await fixture(page, async (route) => route.fulfill({ json: { ...empty, data: [{ ...file, message_id: submitted ? message.id : null, detached_at: detached ? now : null }], limits: { max_message_count: 5 } } }));
  await page.route(`**/v1/agents/${agentId}/runs:stream`, async (route) => {
    selectedIds = route.request().postDataJSON().attachment_ids;
    submitted = true;
    return route.fulfill({ contentType: "text/event-stream", body: `event: run.started\ndata: ${JSON.stringify({ run_id: runId, trace_id: "trace-one", agent_version_id: versionId })}\n\nevent: run.completed\ndata: ${JSON.stringify({ run_id: runId })}\n\n` });
  });
  await page.route(`**/v1/runs/${runId}`, (route) => route.fulfill({ json: { id: runId, trace_id: "trace-one", status: "COMPLETED", usage: {}, output: { text: "Summary" } } }));
  await page.route(`**/v1/sessions/${sessionId}/messages`, (route) => route.fulfill({ json: { ...empty, data: submitted ? [message] : [] } }));
  await page.route(`**/v1/sessions/${sessionId}/attachments/${file.id}`, async (route) => {
    expect(route.request().method()).toBe("PATCH");
    expect(route.request().postDataJSON()).toEqual({ included_in_context: false });
    detached = true;
    return route.fulfill({ json: { ...file, message_id: message.id, detached_at: now } });
  });
  await expect(page.locator(".attachment-file-name")).toHaveText("report.txt");
  await page.getByLabel("Message", { exact: true }).fill("Summarize");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByRole("button", { name: "Download report.txt" })).toBeVisible();
  expect(selectedIds).toEqual([file.id]);
  await page.getByRole("button", { name: "Remove from context report.txt" }).click();
  await expect(page.getByRole("button", { name: "Remove from context report.txt" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Download report.txt" })).toBeVisible();
  await page.route(`**/v1/sessions/${sessionId}/attachments/${file.id}/content`, (route) => route.fulfill({ contentType: "text/plain", body: "hello" }));
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download report.txt" }).click();
  expect((await download).suggestedFilename()).toBe("report.txt");
});

test("ignores a stale poll that completes after a successful upload refresh", async ({ page }) => {
  let listCount = 0;
  let uploaded = false;
  let releaseStale: (() => void) | undefined;
  const staleGate = new Promise<void>((resolve) => { releaseStale = resolve; });
  await fixture(page, async (route) => {
    if (route.request().method() === "POST") {
      uploaded = true;
      return route.fulfill({ status: 202, json: file });
    }
    listCount += 1;
    if (listCount === 2) {
      await staleGate;
      return route.fulfill({ headers: { "X-Test-Stale": "true" }, json: { ...empty, limits: { max_message_count: 5 } } });
    }
    return route.fulfill({ json: { ...empty, data: uploaded ? [file] : [], limits: { max_message_count: 5 } } });
  });
  await expect.poll(() => listCount, { timeout: 7000 }).toBe(2);
  await page.locator('input[type="file"]').setInputFiles({ name: "report.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(page.locator(".attachment-file-name")).toHaveText("report.txt");
  const staleResponse = page.waitForResponse((response) => response.headers()["x-test-stale"] === "true");
  releaseStale?.();
  await staleResponse;
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.locator(".attachment-file-name")).toHaveText("report.txt");
});

test("applies a completed poll while a newer poll is still pending", async ({ page }) => {
  let listCount = 0;
  let finishSecond: (() => void) | undefined;
  let finishThird: (() => void) | undefined;
  const secondGate = new Promise<void>((resolve) => { finishSecond = resolve; });
  const thirdGate = new Promise<void>((resolve) => { finishThird = resolve; });
  await fixture(page, async (route) => {
    const requestNumber = ++listCount;
    if (requestNumber === 2) await secondGate;
    if (requestNumber >= 3) await thirdGate;
    if (page.isClosed()) return;
    return route.fulfill({ json: { ...empty, data: requestNumber > 1 ? [file] : [], limits: { max_message_count: 5 } } });
  });
  await expect.poll(() => listCount, { timeout: 9000 }).toBeGreaterThanOrEqual(3);
  finishSecond?.();
  await expect(page.locator(".attachment-file-name")).toHaveText("report.txt", { timeout: 2000 });
  finishThird?.();
});
