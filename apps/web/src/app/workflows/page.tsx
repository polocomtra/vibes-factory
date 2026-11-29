"use client";

import { GitBranch, LoaderCircle, Plus, Search, Workflow as WorkflowIcon, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import { AppShell, useSelectedWorkspace, useWorkspaceLoadStatus } from "../../components/app-shell";
import { DeleteAction } from "../../components/delete-action";
import { Dialog } from "../../components/dialog";
import { PageHeader, PrimaryButton } from "../../components/primary-ui";
import { readApiError } from "../../lib/api";
import { createWorkflow, deleteWorkflow, fetchWorkflows, type Workflow } from "../../lib/workflows";
import { useCatalogUrlState } from "../../lib/use-catalog-url-state";

export default function WorkflowsPage() {
  const router = useRouter();
  const workspace = useSelectedWorkspace();
  const workspaceStatus = useWorkspaceLoadStatus();
  const [items, setItems] = useState<Workflow[]>([]);
  const [catalog, setCatalog] = useCatalogUrlState({ q: "" });
  const query = catalog.q;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [workflowName, setWorkflowName] = useState("");
  const [workflowDescription, setWorkflowDescription] = useState("");
  const [confirmingWorkflowId, setConfirmingWorkflowId] = useState<string | null>(null);
  const [deletingWorkflowId, setDeletingWorkflowId] = useState<string | null>(null);

  useEffect(() => {
    if (!workspace) { if (workspaceStatus !== "loading") setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    void fetchWorkflows(workspace.id).then((next) => { if (!cancelled) setItems(next); }).catch((reason: unknown) => { if (!cancelled) setError(reason instanceof Error ? reason.message : "Unable to load workflows."); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [workspace, workspaceStatus]);

  const filtered = useMemo(() => items.filter((item) => `${item.name} ${item.slug}`.toLowerCase().includes(query.toLowerCase())), [items, query]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspace || creating) return;
    setCreating(true); setError(null);
    try {
      const name = workflowName.trim();
      const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || "workflow"}-${Date.now().toString(36)}`;
      const workflow = await createWorkflow(workspace.id, { name, slug, description: workflowDescription.trim() || undefined });
      router.push(`/workflows/${workflow.id}`);
    } catch (reason: unknown) { setError(reason instanceof Error ? reason.message : "Unable to create workflow."); } finally { setCreating(false); }
  }

  function openCreateDialog() {
    setWorkflowName("");
    setWorkflowDescription("");
    setError(null);
    setCreateOpen(true);
  }

  async function handleDelete(workflow: Workflow) {
    setDeletingWorkflowId(workflow.id);
    setError(null);
    try {
      await deleteWorkflow(workflow.id);
      setItems((current) => current.filter((item) => item.id !== workflow.id));
      setConfirmingWorkflowId(null);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to delete workflow.");
    } finally {
      setDeletingWorkflowId(null);
    }
  }

  return <AppShell><div className="pagination-page workflow-catalog-page">
    <PageHeader title="Workflows" description="Compose durable, observable multi-agent runs from a deterministic graph." actions={<PrimaryButton variant="primary" type="button" onClick={openCreateDialog} disabled={!workspace}><Plus size={16} aria-hidden="true" />New workflow</PrimaryButton>} />
    {workspaceStatus === "error" ? <div className="form-error agent-alert" role="alert">Workspace information could not be loaded. Use the retry control in the application header.</div> : error ? <div className="form-error agent-alert" role="alert">{error}</div> : null}
    {workspace ? <section className="agent-toolbar"><label className="agent-search"><Search size={16} aria-hidden="true" /><span className="sr-only">Search workflows</span><input value={query} onChange={(event) => setCatalog((current) => ({ ...current, q: event.target.value }))} placeholder="Search workflows…" /></label><span className="agent-toolbar-meta">{items.length} workflows in {workspace.name}</span></section> : null}
    {loading ? <section className="panel agent-state"><LoaderCircle className="spin" size={18} aria-hidden="true" />Loading workflows…</section> : null}
    {!loading && filtered.length === 0 ? <section className="panel agent-empty-state"><GitBranch size={30} aria-hidden="true" /><h2>{items.length ? "No matching workflows" : "No workflows yet"}</h2><p className="panel-copy">Start with a small deterministic flow, then add agents and tools as the run contract becomes clear.</p>{items.length === 0 ? <button className="button primary-button" type="button" onClick={openCreateDialog} disabled={!workspace}><Plus size={15} aria-hidden="true" />Create workflow</button> : null}</section> : null}
    {!loading && filtered.length > 0 ? <section className="agent-grid workflow-grid">{filtered.map((workflow) => <article className="agent-card workflow-card" key={workflow.id}><Link className="agent-card-main" href={`/workflows/${workflow.id}`} aria-label={`Open ${workflow.name}`}><div className="agent-card-top"><span className="agent-avatar"><WorkflowIcon size={17} aria-hidden="true" /></span><span className={`status-badge ${workflow.status === "ACTIVE" ? "success" : "muted"}`}><span />{workflow.status === "ACTIVE" ? "Active" : "Archived"}</span></div><h2>{workflow.name}</h2><p>{workflow.description || "Deterministic workflow graph"}</p><div className="agent-card-meta"><span><small>Latest version</small><b>{workflow.latest_version_number ? `v${workflow.latest_version_number}` : "Draft only"}</b></span></div></Link><footer><span>Updated {new Date(workflow.updated_at).toLocaleDateString()}</span><div className="card-footer-actions"><span className="card-open-arrow" aria-hidden="true">→</span><DeleteAction label={workflow.name} confirming={confirmingWorkflowId === workflow.id} busy={deletingWorkflowId === workflow.id} onRequest={() => setConfirmingWorkflowId(workflow.id)} onCancel={() => setConfirmingWorkflowId(null)} onConfirm={() => void handleDelete(workflow)} /></div></footer></article>)}</section> : null}
  </div><Dialog open={createOpen} onClose={() => setCreateOpen(false)} dismissDisabled={creating} className="feature-help-dialog workflow-create-dialog" labelledBy="workflow-create-title"><header className="feature-help-header"><div><p className="eyebrow">NEW WORKFLOW</p><h2 id="workflow-create-title">Create a workflow</h2><p className="panel-copy">Give this workflow a clear name. You can configure its graph next.</p></div><button className="icon-button modal-close" type="button" aria-label="Close workflow creation" onClick={() => setCreateOpen(false)} disabled={creating}><X size={17} aria-hidden="true" /></button></header><form className="feature-help-body workflow-create-form" onSubmit={(event) => void handleCreate(event)}><label htmlFor="workflow-name">Workflow name</label><input id="workflow-name" className="primary-text-input" value={workflowName} onChange={(event) => setWorkflowName(event.target.value)} maxLength={160} required placeholder="Customer support triage" /><label htmlFor="workflow-description">Description <span>(optional)</span></label><textarea id="workflow-description" className="primary-textarea" value={workflowDescription} onChange={(event) => setWorkflowDescription(event.target.value)} maxLength={1000} rows={3} placeholder="What should this workflow coordinate?" />{error ? <div className="form-error" role="alert">{error}</div> : null}<div className="modal-actions"><button className="button secondary-button" type="button" onClick={() => setCreateOpen(false)} disabled={creating}>Cancel</button><button className="button primary-button" type="submit" disabled={creating || !workflowName.trim()}>{creating ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}{creating ? "Creating…" : "Create workflow"}</button></div></form></Dialog></AppShell>;
}
