function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function findWorkflowMarkdown(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (!isRecord(value)) return null;

  for (const key of ["markdown", "text", "content", "value"]) {
    if (typeof value[key] === "string") return value[key];
  }
  return isRecord(value.output) ? findWorkflowMarkdown(value.output) : null;
}

export function workflowOutputText(value: unknown): string {
  const markdown = findWorkflowMarkdown(value);
  if (markdown !== null) return markdown;
  if (value == null) return "";
  try {
    return JSON.stringify(value, null, 2) ?? "";
  } catch {
    return String(value);
  }
}

export function workflowOutputMarkdown(value: unknown): string {
  const markdown = findWorkflowMarkdown(value);
  if (markdown !== null) return markdown;
  const json = workflowOutputText(value);
  return json ? `\`\`\`json\n${json}\n\`\`\`` : "";
}
