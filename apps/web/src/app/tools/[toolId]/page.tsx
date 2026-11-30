"use client";

import { ArrowLeft, FlaskConical, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";

import { AppShell } from "../../../components/app-shell";
import { Badge, CodeBlock, PageHeader, StatusBadge } from "../../../components/primary-ui";
import { PrimarySelect } from "../../../components/primary-select";
import { fetchTool, fetchToolVersion, testTool, type Tool, type ToolTestResult, type ToolVersionDetail } from "../../../lib/tools";

const sensitiveConfigKey = /(secret|token|password|authorization|api[_-]?key|credential)/i;

function safeConfigValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeConfigValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, child]) => [
    key,
    sensitiveConfigKey.test(key) ? "[REDACTED]" : safeConfigValue(child),
  ]));
}

export default function ToolDetailPage() {
  const { toolId } = useParams<{ toolId: string }>();
  const [tool, setTool] = useState<Tool | null>(null);
  const [version, setVersion] = useState<ToolVersionDetail | null>(null);
  const [selectedVersionId, setSelectedVersionId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [testArguments, setTestArguments] = useState("{}\n");
  const [testResult, setTestResult] = useState<ToolTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchTool(toolId).then((nextTool) => {
      if (cancelled) return;
      setTool(nextTool);
      const latestVersionId = nextTool.versions[0]?.id ?? "";
      setSelectedVersionId(latestVersionId);
    }).catch((reason: unknown) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : "Unable to load tool details.");
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [toolId]);

  useEffect(() => {
    if (!selectedVersionId || !tool) return;
    let cancelled = false;
    void fetchToolVersion(tool.id, selectedVersionId).then((nextVersion) => {
      if (!cancelled) setVersion(nextVersion);
    }).catch((reason: unknown) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : "Unable to load this tool version.");
    });
    return () => { cancelled = true; };
  }, [selectedVersionId, tool]);

  const versionOptions = useMemo(() => (tool?.versions ?? []).map((item) => ({
    value: item.id,
    label: `Version ${item.version_number}`,
    secondary: item.name,
  })), [tool]);

  async function runToolTest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!version) return;
    let args: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(testArguments);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Arguments must be a JSON object.");
      args = parsed as Record<string, unknown>;
    } catch (reason: unknown) {
      setTestError(reason instanceof Error ? reason.message : "Enter valid JSON arguments.");
      setTestResult(null);
      return;
    }
    setTesting(true);
    setTestError(null);
    setTestResult(null);
    try {
      setTestResult(await testTool(version.id, args));
    } catch (reason: unknown) {
      setTestError(reason instanceof Error ? reason.message : "The tool test failed.");
    } finally {
      setTesting(false);
    }
  }

  return <AppShell><div className="pagination-page resource-detail-page">
    <nav className="detail-breadcrumbs" aria-label="Breadcrumb"><Link href="/tools"><ArrowLeft size={14} aria-hidden="true" />Tools</Link><span aria-hidden="true">/</span><span>{tool?.name ?? "Tool"}</span></nav>
    {loading ? <section className="panel agent-state" role="status"><LoaderCircle className="spin" size={18} aria-hidden="true" />Loading tool details…</section> : error ? <section className="panel agent-empty-state" role="alert"><h1>Tool unavailable</h1><p className="panel-copy">{error}</p><Link className="button secondary-button" href="/tools">Back to Tools</Link></section> : tool ? <>
      <PageHeader title={tool.name} description={tool.description || "Workspace tool configuration and published versions."} actions={<StatusBadge tone={tool.status === "ACTIVE" ? "success" : "muted"}>{tool.status === "ACTIVE" ? "Active" : "Archived"}</StatusBadge>} />
      <section className="resource-detail-grid" aria-label="Tool details">
        <article className="panel resource-detail-panel">
          <div className="resource-detail-config-layout">
            <div className="resource-detail-config-primary">
              <div className="panel-heading">
                <div>
                  <h2>Configuration</h2>
                  <p className="panel-copy">Executor and schema for the selected immutable version.</p>
                </div>
                <Badge tone="brand">{tool.type}</Badge>
              </div>
              {versionOptions.length ? <label className="resource-version-field"><span>Published version</span><PrimarySelect value={selectedVersionId} options={versionOptions} placeholder="Choose a version" ariaLabel="Published tool version" onChange={setSelectedVersionId} /></label> : <p className="panel-copy">No published tool versions are available.</p>}
            </div>
            {version ? <dl className="resource-detail-metadata"><div><dt>Risk</dt><dd>{version.risk_level}</dd></div><div><dt>Executor</dt><dd>{version.executor.type}</dd></div><div><dt>Version</dt><dd>v{version.version_number}</dd></div><div><dt>Timeout</dt><dd>{version.timeout_seconds}s</dd></div><div><dt>Side effects</dt><dd>{version.side_effect ? "Yes" : "No"}</dd></div><div><dt>Idempotent</dt><dd>{version.idempotent ? "Yes" : "No"}</dd></div></dl> : null}
          </div>
        </article>
        {version ? <section className="panel resource-detail-panel">
          <div className="panel-heading"><div><h2>Executor configuration</h2><p className="panel-copy">Connection settings for this immutable version. Sensitive values are hidden.</p></div></div>
          <CodeBlock className="resource-detail-code" label="Redacted executor configuration">{JSON.stringify(safeConfigValue(version.executor.config), null, 2)}</CodeBlock>
          <CodeBlock className="resource-detail-code" label="Retry policy">{JSON.stringify(version.retry_policy, null, 2)}</CodeBlock>
        </section> : null}
        {version ? <section className="resource-schema-grid" aria-label="Version schemas">
          <article className="panel resource-detail-panel">
            <div className="panel-heading"><div><h2>Input schema</h2><p className="panel-copy">The arguments accepted by this version.</p></div></div>
            <CodeBlock className="resource-detail-code" label="Tool input schema">{JSON.stringify(version.input_schema, null, 2)}</CodeBlock>
          </article>
          {version.output_schema ? <article className="panel resource-detail-panel">
            <div className="panel-heading"><div><h2>Output schema</h2><p className="panel-copy">The validated result shape.</p></div></div>
            <CodeBlock className="resource-detail-code" label="Tool output schema">{JSON.stringify(version.output_schema, null, 2)}</CodeBlock>
          </article> : null}
        </section> : null}
        {version && tool && (tool.type === "HTTP" || tool.slug === "web_search") ? <section className="panel resource-detail-panel" aria-labelledby="tool-test-title">
          <div className="panel-heading"><div><h2 id="tool-test-title">Test this tool</h2><p className="panel-copy">Run the selected published version with sample arguments. Credentials remain server-side.</p></div><FlaskConical size={19} aria-hidden="true" /></div>
          <form className="resource-tool-test-form" onSubmit={(event) => void runToolTest(event)}>
            <label htmlFor="tool-detail-test-arguments">Request arguments (JSON)</label>
            <textarea id="tool-detail-test-arguments" value={testArguments} onChange={(event) => { setTestArguments(event.target.value); setTestError(null); }} rows={7} spellCheck={false} aria-invalid={Boolean(testError)} aria-describedby="tool-detail-test-help tool-detail-test-error" />
            <span id="tool-detail-test-help" className="field-helper">Use an object that matches the selected version’s input schema.</span>
            {testError ? <p id="tool-detail-test-error" className="form-error" role="alert">{testError}</p> : null}
            <button className="button primary-button" type="submit" disabled={testing}>{testing ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <FlaskConical size={15} aria-hidden="true" />}{testing ? "Testing…" : "Test version"}</button>
          </form>
          {testResult ? <div className="resource-tool-test-result" role="status"><strong>Test {testResult.status}</strong><CodeBlock className="resource-detail-code" label="Tool test result">{JSON.stringify(testResult, null, 2)}</CodeBlock></div> : null}
        </section> : null}
      </section>
    </> : <section className="panel agent-empty-state" role="status"><h1>Tool not found</h1><Link className="button secondary-button" href="/tools">Back to Tools</Link></section>}
  </div></AppShell>;
}
