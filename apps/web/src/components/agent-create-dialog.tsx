"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Bot, LoaderCircle, Plus, RefreshCw, X } from "lucide-react";
import { useRouter } from "next/navigation";

import { Dialog } from "./dialog";
import { PrimaryButton } from "./primary-ui";
import { PrimarySelect } from "./primary-select";
import { PrimaryTextArea, PrimaryTextInput } from "./primary-text-field";
import { apiFetch, readApiError } from "../lib/api";
import { fetchAgentTemplates, fetchModels, type AgentTemplate, type ModelDefinition } from "../lib/agents";

type AgentCreateDialogProps = {
  open: boolean;
  onClose: () => void;
};

function makeSlug(name: string) {
  return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export function AgentCreateDialog({ open, onClose }: AgentCreateDialogProps) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [templates, setTemplates] = useState<AgentTemplate[]>([]);
  const [models, setModels] = useState<ModelDefinition[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const slug = useMemo(() => makeSlug(name), [name]);
  const defaultModel = models.find((model) => model.is_default);
  const selectedTemplate = templates.find((template) => template.id === templateId);

  async function loadCatalogs() {
    setLoading(true);
    setCatalogError(null);
    try {
      const [templateCatalog, modelCatalog] = await Promise.all([fetchAgentTemplates(), fetchModels()]);
      setTemplates(templateCatalog);
      setModels(modelCatalog);
      setTemplateId((current) => current && templateCatalog.some((item) => item.id === current) ? current : "");
      if (!modelCatalog.some((model) => model.is_default)) {
        setCatalogError("The platform model catalog does not currently identify a default model. Retry the catalog or choose a model from the agent editor after it loads.");
      }
    } catch (reason: unknown) {
      setCatalogError(reason instanceof Error ? reason.message : "Platform defaults could not be loaded.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) void loadCatalogs();
  }, [open]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!defaultModel) {
      setCatalogError("Load the platform model catalog before creating an agent.");
      return;
    }
    const workspaceId = window.localStorage.getItem("vf-workspace-id");
    if (!workspaceId) {
      setFormError("Choose a workspace before creating an agent.");
      return;
    }
    setBusy(true);
    setFormError(null);
    const response = await apiFetch(`/v1/workspaces/${workspaceId}/agents`, {
      method: "POST",
      body: JSON.stringify({
        name: name.trim(),
        slug,
        description: description.trim() || null,
        instructions: selectedTemplate?.instructions ?? "You are a helpful AI agent. Be concise, accurate, and transparent about uncertainty.",
        model: { provider: defaultModel.provider, name: defaultModel.name, config: {}, reasoning_options: {}, provider_options: {} },
        ...(selectedTemplate ? { template_id: selectedTemplate.id, template_version: selectedTemplate.version } : {}),
      }),
    });
    if (!response.ok) {
      setFormError(await readApiError(response));
      setBusy(false);
      return;
    }
    const agent = await response.json() as { id: string };
    router.push(`/agents/${agent.id}`);
  }

  return (
    <Dialog open={open} onClose={onClose} labelledBy="agent-create-title" describedBy="agent-create-description" closeOnBackdrop={!busy} dismissDisabled={busy} className="legacy-modal-host agent-create-dialog-host">
      <section className="modal-dialog agent-create-dialog" aria-labelledby="agent-create-title" aria-describedby="agent-create-description">
        <div className="modal-heading">
          <div>
            <span className="panel-kicker">Build · New draft</span>
            <h2 id="agent-create-title">Create an agent</h2>
            <p id="agent-create-description" className="panel-copy">Choose a starting point and give the draft a clear identity. You can configure and publish it next.</p>
          </div>
          <button className="icon-button modal-close" type="button" aria-label="Close create agent dialog" onClick={onClose} disabled={busy}><X size={16} aria-hidden="true" /></button>
        </div>

        {catalogError ? <div className="form-error agent-alert" role="alert"><span>{catalogError}</span><PrimaryButton variant="secondary" type="button" onClick={() => void loadCatalogs()} disabled={loading}><RefreshCw size={14} aria-hidden="true" />Retry</PrimaryButton></div> : null}

        <form className="modal-form agent-create-form" onSubmit={(event) => void submit(event)}>
          <label htmlFor="agent-create-template">Template <span className="field-optional">Optional</span></label>
          <PrimarySelect id="agent-create-template" ariaLabel="Agent template" value={templateId} options={templates.map((template) => ({ value: template.id, label: `${template.name} · v${template.version}` }))} placeholder={loading ? "Loading templates…" : "Start from scratch"} onChange={setTemplateId} disabled={loading || busy} searchable emptyMessage="No templates available." />
          <p className="field-helper">Templates start an editable draft. They do not publish automatically.</p>

          {selectedTemplate ? <div className="template-preview agent-create-template-preview"><p>{selectedTemplate.description}</p><div className="template-chips">{selectedTemplate.capabilities.map((capability) => <span key={capability}>{capability.replaceAll("_", " ")}</span>)}</div></div> : null}

          <label htmlFor="agent-create-name">Name</label>
          <PrimaryTextInput id="agent-create-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Research Assistant" required maxLength={255} disabled={busy} aria-describedby="agent-create-slug" />

          <label htmlFor="agent-create-slug">Slug preview</label>
          <PrimaryTextInput id="agent-create-slug" value={slug} readOnly aria-readonly="true" placeholder="generated-from-name" />
          <p className="field-helper">Generated from the name and used in workspace URLs.</p>

          <label htmlFor="agent-create-description-field">Description <span className="field-optional">Optional</span></label>
          <PrimaryTextArea id="agent-create-description-field" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What is this agent responsible for?" rows={3} maxLength={10000} disabled={busy} />

          {defaultModel ? <p className="agent-create-default-model"><Bot size={15} aria-hidden="true" />Platform default: <strong>{defaultModel.display_name}</strong></p> : null}
          {formError ? <div className="form-error" role="alert">{formError}</div> : null}
          <div className="modal-actions">
            <PrimaryButton type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</PrimaryButton>
            <PrimaryButton type="submit" variant="primary" disabled={busy || loading || !defaultModel || !slug} loading={busy}>{busy ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}Create draft</PrimaryButton>
          </div>
        </form>
      </section>
    </Dialog>
  );
}
