"use client";

import { ArrowLeft, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { AppShell } from "../../../components/app-shell";
import { Badge, CodeBlock, PageHeader } from "../../../components/primary-ui";
import { PrimarySelect } from "../../../components/primary-select";
import { fetchGuardrailPolicy, fetchGuardrailVersions, type GuardrailPolicy, type GuardrailVersion } from "../../../lib/guardrails";

export default function GuardrailDetailPage() {
  const { policyId } = useParams<{ policyId: string }>();
  const [policy, setPolicy] = useState<GuardrailPolicy | null>(null);
  const [versions, setVersions] = useState<GuardrailVersion[]>([]);
  const [selectedVersionId, setSelectedVersionId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void Promise.all([fetchGuardrailPolicy(policyId), fetchGuardrailVersions(policyId)])
      .then(([nextPolicy, nextVersions]) => {
        if (cancelled) return;
        setPolicy(nextPolicy);
        setVersions(nextVersions);
        setSelectedVersionId(nextVersions[0]?.id ?? "");
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Unable to load guardrail policy.");
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [policyId]);

  const selectedVersion = versions.find((version) => version.id === selectedVersionId) ?? null;
  const versionOptions = useMemo(() => versions.map((version) => ({
    value: version.id,
    label: `Version ${version.version_number}`,
    secondary: new Date(version.created_at).toLocaleDateString(),
  })), [versions]);

  return <AppShell><div className="pagination-page resource-detail-page">
    <nav className="detail-breadcrumbs" aria-label="Breadcrumb"><Link href="/guardrails"><ArrowLeft size={14} aria-hidden="true" />Guardrails</Link><span aria-hidden="true">/</span><span>{policy?.name ?? "Policy"}</span></nav>
    {loading ? <section className="panel agent-state" role="status"><LoaderCircle className="spin" size={18} aria-hidden="true" />Loading guardrail details…</section> : error ? <section className="panel agent-empty-state" role="alert"><h1>Guardrail unavailable</h1><p className="panel-copy">{error}</p><Link className="button secondary-button" href="/guardrails">Back to Guardrails</Link></section> : policy ? <>
      <PageHeader title={policy.name} description={policy.description || "Workspace guardrail policy and immutable versions."} actions={<Badge tone="brand">Rule set</Badge>} />
      <section className="resource-detail-grid" aria-label="Guardrail details">
        <article className="panel resource-detail-panel"><div className="panel-heading"><div><h2>Policy activity</h2><p className="panel-copy">Usage and published policy versions.</p></div></div>
          <dl className="resource-detail-metadata"><div><dt>Usage</dt><dd>{policy.usage_count} bindings</dd></div><div><dt>Published versions</dt><dd>{versions.length}</dd></div><div><dt>Latest version</dt><dd>{policy.latest_version_number ? `v${policy.latest_version_number}` : "None"}</dd></div></dl>
          {versionOptions.length ? <label className="resource-version-field"><span>Published version</span><PrimarySelect value={selectedVersionId} options={versionOptions} placeholder="Choose a version" ariaLabel="Published guardrail version" onChange={setSelectedVersionId} /></label> : null}
        </article>
        {selectedVersion ? <article className="panel resource-detail-panel"><div className="panel-heading"><div><h2>Version {selectedVersion.version_number}</h2><p className="panel-copy">Immutable rule configuration.</p></div></div><CodeBlock className="resource-detail-code" label="Guardrail configuration">{JSON.stringify(selectedVersion.configuration, null, 2)}</CodeBlock></article> : <section className="panel agent-empty-state"><h2>No published versions</h2><p className="panel-copy">This policy has no immutable version to inspect.</p></section>}
      </section>
    </> : <section className="panel agent-empty-state" role="status"><h1>Guardrail not found</h1><Link className="button secondary-button" href="/guardrails">Back to Guardrails</Link></section>}
  </div></AppShell>;
}
