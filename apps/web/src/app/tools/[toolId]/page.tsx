"use client";

import { ArrowLeft, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { AppShell } from "../../../components/app-shell";
import { Badge, CodeBlock, PageHeader, StatusBadge } from "../../../components/primary-ui";
import { PrimarySelect } from "../../../components/primary-select";
import { fetchTool, fetchToolVersion, type Tool, type ToolVersionDetail } from "../../../lib/tools";

export default function ToolDetailPage() {
  const { toolId } = useParams<{ toolId: string }>();
  const [tool, setTool] = useState<Tool | null>(null);
  const [version, setVersion] = useState<ToolVersionDetail | null>(null);
  const [selectedVersionId, setSelectedVersionId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
            {version ? <dl className="resource-detail-metadata"><div><dt>Risk</dt><dd>{version.risk_level}</dd></div><div><dt>Executor</dt><dd>{version.executor.type}</dd></div><div><dt>Version</dt><dd>v{version.version_number}</dd></div></dl> : null}
          </div>
        </article>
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
      </section>
    </> : <section className="panel agent-empty-state" role="status"><h1>Tool not found</h1><Link className="button secondary-button" href="/tools">Back to Tools</Link></section>}
  </div></AppShell>;
}
