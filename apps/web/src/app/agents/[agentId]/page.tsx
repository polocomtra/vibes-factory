"use client";

import {
  ArrowLeft,
  BrainCircuit,
  BookOpen,
  Check,
  ChevronDown,
  Cloud,
  Clipboard,
  Code2,
  GitBranch,
  Globe2,
  LoaderCircle,
  FlaskConical,
  Network,
  Play,
  Search,
  Save,
  ShieldCheck,
  Sparkles,
  Plus,
  RefreshCw,
  Trash2,
  Users,
  X,
  Zap,
} from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { AppShell } from "../../../components/app-shell";
import { Dialog } from "../../../components/dialog";
import { ModelConnectionPicker } from "../../../components/model-connection-picker";
import { PrimarySelect } from "../../../components/primary-select";
import { PrimaryTextArea, PrimaryTextInput } from "../../../components/primary-text-field";
import { apiFetch, readApiError } from "../../../lib/api";
import { testSavedModelConnection } from "../../../lib/model-connections";
import {
  fetchAgent,
  fetchAgents,
  fetchDraft,
  fetchVersion,
  fetchVersions,
  fetchChildAgentBindings,
  addChildAgentBinding,
  deleteChildAgentBinding,
  type Agent,
  type AgentDraft,
  type AgentVersion,
  type AgentVersionSummary,
  type ChildAgentBinding,
} from "../../../lib/agents";
import { listMemoryStores, type MemoryStore, type MemoryType } from "../../../lib/memory";
import {
  fetchDraftTools,
  fetchTools,
  type DraftTool,
  type Tool,
} from "../../../lib/tools";
import {
  attachDraftKnowledge,
  detachDraftKnowledge,
  listDraftKnowledge,
  listKnowledgeBases,
  type KnowledgeBase,
  type KnowledgeBinding,
} from "../../../lib/knowledge";
import {
  attachDraftGuardrail,
  detachDraftGuardrail,
  fetchDraftGuardrails,
  fetchGuardrailVersions,
  fetchGuardrails,
  setDraftGuardrailsEnabled,
  type DraftGuardrails,
  type GuardrailPolicy,
  type GuardrailVersion,
  type GuardrailHook,
} from "../../../lib/guardrails";

function dateLabel(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function initialDraft(): AgentDraft {
  return {
    agent_id: "",
    instructions: "",
    model: {
      provider: "",
      name: "",
      config: {},
      reasoning_options: {},
      provider_options: {},
    },
    runtime_config: {
      execution_strategy: "REACTIVE",
      max_steps: 20,
      max_model_calls: 10,
      max_tool_calls: 10,
      max_child_runs: 5,
      max_agent_depth: 3,
      max_total_tokens: 100000,
      timeout_seconds: 120,
      planning: {
        max_plan_tasks: 12,
        max_tool_calls_per_task: 6,
        max_replans: 3,
        progress_assessment_interval: 1,
        allow_replan: true,
        structured_output_max_attempts: 2,
        context_token_limit: 16000,
        completion_policy: "PARTIAL",
      },
      working_state: {
        schema_name: "default",
        schema_version: 1,
        json_schema: { type: "object", properties: {}, additionalProperties: false },
        initial_data: {},
        context_fields: [],
      },
    },
    memory_config: {
      enabled: false,
      memory_store_id: null,
      retrieve: { top_k: 5 },
      write: { enabled: true, types: ["PROFILE", "SEMANTIC"] },
    },
    guardrails_enabled: true,
    updated_at: "",
  };
}

type ToolFilter = "ALL" | "ENABLED" | "BUILT_IN" | "HTTP" | "MCP";
const agentTabs = ["overview", "instructions", "model", "tools", "knowledge", "memory", "guardrails", "agents", "versions"] as const;
type AgentTab = typeof agentTabs[number];

function toolKind(tool: Tool) {
  if (tool.built_in)
    return {
      label: "Built-in",
      className: "built-in",
      icon: <Zap size={11} aria-hidden="true" />,
    };
  if (tool.type === "HTTP")
    return {
      label: "HTTPS",
      className: "https",
      icon: <Globe2 size={11} aria-hidden="true" />,
    };
  if (tool.type === "MCP")
    return {
      label: "MCP",
      className: "mcp",
      icon: <Network size={11} aria-hidden="true" />,
    };
  return {
    label: "Workspace",
    className: "workspace",
    icon: <Zap size={11} aria-hidden="true" />,
  };
}

export default function AgentDetailPage() {
  const params = useParams<{ agentId: string }>();
  const router = useRouter();
  const agentId = params.agentId;
  const [agent, setAgent] = useState<Agent | null>(null);
  const [draft, setDraft] = useState<AgentDraft>(initialDraft);
  const [versions, setVersions] = useState<AgentVersionSummary[]>([]);
  const [workspaceAgents, setWorkspaceAgents] = useState<Agent[]>([]);
  const [childBindings, setChildBindings] = useState<ChildAgentBinding[]>([]);
  const [childAgentId, setChildAgentId] = useState("");
  const [childVersionId, setChildVersionId] = useState("");
  const [childVersions, setChildVersions] = useState<AgentVersionSummary[]>([]);
  const [childVersionsLoading, setChildVersionsLoading] = useState(false);
  const [childAlias, setChildAlias] = useState("");
  const [childDescription, setChildDescription] = useState("");
  const [bindingBusy, setBindingBusy] = useState(false);
  const [selectedVersion, setSelectedVersion] = useState<AgentVersion | null>(
    null,
  );
  const [tab, setTab] = useState<AgentTab>("overview");
  const [draftTools, setDraftTools] = useState<DraftTool[]>([]);
  const [pendingToolVersionIds, setPendingToolVersionIds] = useState<
    Set<string>
  >(new Set());
  const [catalogTools, setCatalogTools] = useState<Tool[]>([]);
  const [catalogRefreshing, setCatalogRefreshing] = useState(false);
  const [knowledgeBases, setKnowledgeBases] = useState<KnowledgeBase[]>([]);
  const [knowledgeBindings, setKnowledgeBindings] = useState<KnowledgeBinding[]>([]);
  const [knowledgeOverrides, setKnowledgeOverrides] = useState<Record<string, boolean>>({});
  const [memoryStores, setMemoryStores] = useState<MemoryStore[]>([]);
  const [draftGuardrails, setDraftGuardrails] = useState<DraftGuardrails | null>(null);
  const [guardrailOverrides, setGuardrailOverrides] = useState<Record<string, boolean>>({});
  const [guardrailPolicies, setGuardrailPolicies] = useState<GuardrailPolicy[]>([]);
  const [guardrailVersions, setGuardrailVersions] = useState<Record<string, GuardrailVersion[]>>({});
  const [toolFilter, setToolFilter] = useState<ToolFilter>("ALL");
  const [toolSearch, setToolSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"save" | "publish" | "metadata" | "validate" | "model-test" | null>(
    null,
  );
  const [dirty, setDirty] = useState(false);
  const [changeNote, setChangeNote] = useState("");
  const [runtimeOpen, setRuntimeOpen] = useState(false);
  const [stateSchemaText, setStateSchemaText] = useState("");
  const [publishOpen, setPublishOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bindingWrite, setBindingWrite] = useState<{ label: string; state: "saving" | "saved" | "failed"; error?: string } | null>(null);
  const [unpublishedBindingWrite, setUnpublishedBindingWrite] = useState(false);
  const [modelTest, setModelTest] = useState<{ label: string; testedAt: string; status: "SUCCESS" | "FAILED" } | null>(null);

  useEffect(() => {
    const readTab = () => {
      const value = new URLSearchParams(window.location.search).get("tab");
      const normalized = value === "configuration" ? "overview" : value === "delegation" ? "agents" : value;
      setTab(agentTabs.find((item) => item === normalized) ?? "overview");
    };
    readTab();
    window.addEventListener("popstate", readTab);
    return () => window.removeEventListener("popstate", readTab);
  }, []);

  const refreshToolCatalog = useCallback(async () => {
    if (!agent?.workspace_id) return;
    setCatalogRefreshing(true);
    try {
      setCatalogTools(await fetchTools(agent.workspace_id));
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to refresh tools.");
    } finally {
      setCatalogRefreshing(false);
    }
  }, [agent?.workspace_id]);

  useEffect(() => {
    if (tab === "tools") void refreshToolCatalog();
  }, [refreshToolCatalog, tab]);

  function selectTab(nextTab: AgentTab) {
    setTab(nextTab);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", nextTab);
    window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const agentData = await fetchAgent(agentId);
      const [draftData, versionData, draftToolData, draftKnowledgeData, memoryStoreData, guardrailData, policyData, workspaceAgentData, childBindingData] =
        await Promise.all([
          fetchDraft(agentId),
          fetchVersions(agentId),
          fetchDraftTools(agentId),
          listDraftKnowledge(agentId),
          listMemoryStores(agentData.workspace_id),
          fetchDraftGuardrails(agentId),
          fetchGuardrails(agentData.workspace_id),
          fetchAgents(agentData.workspace_id),
          fetchChildAgentBindings(agentId),
        ]);
      const catalogToolData = await fetchTools(agentData.workspace_id);
      const knowledgeData = await listKnowledgeBases(
        agentData.workspace_id,
        undefined,
        "ACTIVE",
      );
      const versionEntries = await Promise.all(
        policyData.map(async (policy) => [policy.id, await fetchGuardrailVersions(policy.id)] as const),
      );
      setAgent(agentData);
      setName(agentData.name);
      setDescription(agentData.description ?? "");
      setDraft(draftData);
      setStateSchemaText(
        JSON.stringify(draftData.runtime_config.working_state.json_schema, null, 2),
      );
      setVersions(versionData);
      setWorkspaceAgents(workspaceAgentData);
      setChildBindings(childBindingData);
      setDraftTools(draftToolData);
      setPendingToolVersionIds(
        new Set(
          draftToolData
            .filter((item) => item.enabled)
            .map((item) => item.tool_version_id),
        ),
      );
      setCatalogTools(catalogToolData);
      setKnowledgeBindings(draftKnowledgeData.data);
      setKnowledgeOverrides({});
      setMemoryStores(memoryStoreData.data);
      setKnowledgeBases(knowledgeData.data);
      setDraftGuardrails(guardrailData);
      setGuardrailOverrides({});
      setGuardrailPolicies(policyData);
      setGuardrailVersions(Object.fromEntries(versionEntries));
      setSelectedVersion(null);
      setDirty(false);
      setUnpublishedBindingWrite(false);
    } catch (reason: unknown) {
      setError(
        reason instanceof Error ? reason.message : "Unable to load agent.",
      );
    } finally {
      setLoading(false);
    }
  }, [agentId]);

  useEffect(() => {
    if (!childAgentId) {
      setChildVersions([]);
      setChildVersionId("");
      setChildVersionsLoading(false);
      return;
    }
    let cancelled = false;
    setChildVersionsLoading(true);
    void fetchVersions(childAgentId)
      .then((versions) => {
        if (cancelled) return;
        setChildVersions(versions);
        setChildVersionId(versions[0]?.id ?? "");
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setChildVersions([]);
        setChildVersionId("");
        setError(reason instanceof Error ? reason.message : "Unable to load child versions.");
      })
      .finally(() => {
        if (!cancelled) setChildVersionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [childAgentId]);

  async function attachChildAgent() {
    if (!childAgentId || !childVersionId || !childAlias.trim()) {
      setError("Choose a published child version and provide an alias.");
      return;
    }
    setError(null);
    setBindingBusy(true);
    const bindingLabel = `Add child agent “${childAlias.trim()}”`;
    setBindingWrite({ label: bindingLabel, state: "saving" });
    try {
      const binding = await addChildAgentBinding(agentId, {
        child_agent_id: childAgentId,
        child_agent_version_id: childVersionId,
        alias: childAlias.trim(),
        description: childDescription.trim() || null,
      });
      setChildBindings((current) => [...current, binding].sort((left, right) => left.alias.localeCompare(right.alias)));
      setChildAgentId("");
      setChildVersionId("");
      setChildAlias("");
      setChildDescription("");
      setMessage("Child-agent binding added. Publish a new version to pin it.");
      setUnpublishedBindingWrite(true);
      setBindingWrite({ label: bindingLabel, state: "saved" });
    } catch (reason: unknown) {
      const detail = reason instanceof Error ? reason.message : "Unable to add child-agent binding.";
      setBindingWrite({ label: bindingLabel, state: "failed", error: detail });
      setError(`${bindingLabel} failed: ${detail}`);
    } finally {
      setBindingBusy(false);
    }
  }

  async function detachChildAgent(childId: string) {
    setError(null);
    setBindingBusy(true);
    const child = workspaceAgents.find((item) => item.id === childId);
    const bindingLabel = `Remove child agent “${child?.name ?? childId}”`;
    setBindingWrite({ label: bindingLabel, state: "saving" });
    try {
      await deleteChildAgentBinding(agentId, childId);
      setChildBindings((current) => current.filter((binding) => binding.child_agent_id !== childId));
      setMessage("Child-agent binding removed from the draft.");
      setUnpublishedBindingWrite(true);
      setBindingWrite({ label: bindingLabel, state: "saved" });
    } catch (reason: unknown) {
      const detail = reason instanceof Error ? reason.message : "Unable to remove child-agent binding.";
      setBindingWrite({ label: bindingLabel, state: "failed", error: detail });
      setError(`${bindingLabel} failed: ${detail}`);
    } finally {
      setBindingBusy(false);
    }
  }

  async function toggleGuardrails(enabled: boolean) {
    setError(null);
    if (draftGuardrails) setDraftGuardrails({ ...draftGuardrails, enabled });
    const label = `${enabled ? "Enable" : "Disable"} guardrails`;
    setBindingWrite({ label, state: "saving" });
    try {
      setDraftGuardrails(await setDraftGuardrailsEnabled(agentId, enabled));
      setMessage(enabled ? "Guardrails enabled for future versions." : "Guardrails disabled for future versions.");
      setUnpublishedBindingWrite(true);
      setBindingWrite({ label, state: "saved" });
    } catch (reason: unknown) {
      const detail = reason instanceof Error ? reason.message : "Unable to update guardrails.";
      setBindingWrite({ label, state: "failed", error: detail });
      setError(`${label} failed: ${detail}`);
    }
  }

  async function toggleGuardrailBinding(version: GuardrailVersion, hook: GuardrailHook, shouldAttach: boolean) {
    if (!draftGuardrails) return;
    setError(null);
    const overrideKey = `${version.id}:${hook}`;
    setGuardrailOverrides((current) => ({ ...current, [overrideKey]: shouldAttach }));
    const policy = guardrailPolicies.find((item) => (guardrailVersions[item.id] ?? []).some((candidate) => candidate.id === version.id));
    const label = `${shouldAttach ? "Attach" : "Detach"} guardrail “${policy?.name ?? "policy"}” at ${hook.replaceAll("_", " ")}`;
    setBindingWrite({ label, state: "saving" });
    try {
      if (shouldAttach) await attachDraftGuardrail(agentId, version.id, hook);
      else await detachDraftGuardrail(agentId, version.id, hook);
      setDraftGuardrails(await fetchDraftGuardrails(agentId));
      setGuardrailOverrides((current) => { const next = { ...current }; delete next[overrideKey]; return next; });
      setMessage(shouldAttach ? "Guardrail attached to the draft." : "Guardrail detached from the draft.");
      setUnpublishedBindingWrite(true);
      setBindingWrite({ label, state: "saved" });
    } catch (reason: unknown) {
      const detail = reason instanceof Error ? reason.message : "Unable to update guardrail binding.";
      setBindingWrite({ label, state: "failed", error: detail });
      setError(`${label} failed: ${detail}`);
    }
  }

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!publishOpen) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setPublishOpen(false);
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [publishOpen]);

  function updateDraft(next: AgentDraft) {
    setDraft(next);
    setDirty(true);
    setMessage(null);
  }

  async function saveDraft() {
    setBusy("save");
    setError(null);
    setMessage(null);
    if (draft.memory_config.enabled && !draft.memory_config.memory_store_id) {
      setError("Choose a memory store before enabling long-term memory.");
      setBusy(null);
      return;
    }
    const model =
      draft.model.provider === "azure_openai"
        ? {
            ...draft.model,
            config: {
              max_output_tokens: draft.model.config.max_output_tokens ?? 4096,
            },
          }
        : draft.model;
    try {
      const response = await apiFetch(`/v1/agents/${agentId}/draft`, {
        method: "PATCH",
        body: JSON.stringify({
          instructions: draft.instructions,
          model,
          runtime_config: draft.runtime_config,
          memory_config: draft.memory_config,
        }),
      });
      if (!response.ok) throw new Error(await readApiError(response));
      const additions = catalogTools.flatMap((tool) => {
        const version = tool.versions[0];
        return version &&
          pendingToolVersionIds.has(version.id) &&
          !draftTools.some((item) => item.tool_version_id === version.id)
          ? [version.id]
          : [];
      });
      const removals = draftTools
        .filter(
          (item) =>
            item.enabled && !pendingToolVersionIds.has(item.tool_version_id),
        )
        .map((item) => item.tool_version_id);
      const bindingOperations = [
        ...additions.map((toolVersionId) => ({ action: "add" as const, toolVersionId, label: `Add tool binding ${toolVersionId}`, request: () => apiFetch(`/v1/agents/${agentId}/draft/tools`, { method: "POST", body: JSON.stringify({ tool_version_id: toolVersionId }) }) })),
        ...removals.map((toolVersionId) => ({ action: "remove" as const, toolVersionId, label: `Remove tool binding ${toolVersionId}`, request: () => apiFetch(`/v1/agents/${agentId}/draft/tools/${toolVersionId}`, { method: "DELETE" }) })),
      ];
      const savedDraft = await response.json() as AgentDraft;
      const bindingResults = await Promise.all(bindingOperations.map(async (operation) => {
        try {
          const bindingResponse = await operation.request();
          if (!bindingResponse.ok) return { ...operation, failure: `${operation.label}: ${await readApiError(bindingResponse)}` };
          return { ...operation, created: operation.action === "add" ? await bindingResponse.json() as DraftTool : undefined, failure: null };
        } catch (reason: unknown) {
          return { ...operation, failure: `${operation.label}: ${reason instanceof Error ? reason.message : "request failed"}` };
        }
      }));
      setDraft(savedDraft);
      setDirty(false);
      setDraftTools((current) => {
        const succeeded = bindingResults.filter((result) => result.failure === null);
        const removed = new Set(succeeded.filter((result) => result.action === "remove").map((result) => result.toolVersionId));
        const added = succeeded.flatMap((result) => result.action === "add" && result.created ? [result.created] : []);
        return [...current.filter((tool) => !removed.has(tool.tool_version_id)), ...added];
      });
      const failedOperations = bindingResults.flatMap((result) => result.failure ? [result.failure] : []);
      if (failedOperations.length) {
        setError(`Draft settings saved, but ${failedOperations.join("; ")}`);
        return;
      }
      setMessage(
        bindingOperations.length > 0
          ? "Draft and tool bindings saved to draft."
          : "Draft saved.",
      );
      await load();
    } catch (reason: unknown) {
      setError(
        reason instanceof Error ? reason.message : "Unable to save draft.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function saveMetadata() {
    setBusy("metadata");
    setError(null);
    setMessage(null);
    const response = await apiFetch(`/v1/agents/${agentId}`, {
      method: "PATCH",
      body: JSON.stringify({ name, description: description || null }),
    });
    if (!response.ok) {
      setError(await readApiError(response));
      setBusy(null);
      return;
    }
    setAgent((await response.json()) as Agent);
    setMessage("Agent details saved.");
    setBusy(null);
  }

  async function publish() {
    setBusy("publish");
    setError(null);
    setMessage(null);
    const response = await apiFetch(`/v1/agents/${agentId}/versions`, {
      method: "POST",
      body: JSON.stringify({ change_note: changeNote || null }),
    });
    if (!response.ok) {
      setError(await readApiError(response));
      setBusy(null);
      return;
    }
    setChangeNote("");
    setMessage("Version published.");
    setBusy(null);
    await load();
    selectTab("versions");
  }

  async function validateBeforePublish() {
    setBusy("validate");
    setError(null);
    setMessage(null);
    try {
      const response = await apiFetch(`/v1/agents/${agentId}/draft:validate`, { method: "POST" });
      if (!response.ok) throw new Error(await readApiError(response));
      const result = await response.json() as { valid: boolean; errors: Array<{ field: string; message: string }> };
      if (!result.valid) {
        setError(`Draft validation failed: ${result.errors.map((item) => `${item.field}: ${item.message}`).join(" · ")}`);
        return;
      }
      setPublishOpen(true);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to validate this draft.");
    } finally {
      setBusy(null);
    }
  }

  async function testCurrentModel() {
    const connectionId = draft.model.connection_id;
    if (!connectionId) {
      setError("Choose a saved model connection in Model connections to run a model test.");
      return;
    }
    setBusy("model-test");
    setError(null);
    setModelTest(null);
    try {
      const result = await testSavedModelConnection(connectionId, {
        model_name: draft.model.name,
        ...(draft.model.provider === "azure_openai" && draft.model.deployment_name ? { deployment_name: draft.model.deployment_name } : {}),
      });
      const testedAt = new Date().toLocaleString();
      setModelTest({ label: result.status === "SUCCESS" ? `Test passed · ${result.latency_ms ?? 0} ms` : `Test failed · ${result.error?.message ?? "Provider did not complete the probe."}`, testedAt, status: result.status });
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Model test failed.");
    } finally {
      setBusy(null);
    }
  }

  async function selectVersion(version: AgentVersionSummary) {
    setError(null);
    try {
      setSelectedVersion(await fetchVersion(agentId, version.id));
    } catch (reason: unknown) {
      setError(
        reason instanceof Error ? reason.message : "Unable to load version.",
      );
    }
  }

  function toggleTool(toolVersionId: string, enabled: boolean) {
    setPendingToolVersionIds((current) => {
      const next = new Set(current);
      if (enabled) next.add(toolVersionId);
      else next.delete(toolVersionId);
      return next;
    });
    setDirty(true);
    setMessage(null);
    setError(null);
  }

  async function toggleKnowledge(base: KnowledgeBase, enabled: boolean) {
    setError(null);
    setKnowledgeOverrides((current) => ({ ...current, [base.id]: enabled }));
    const label = `${enabled ? "Attach" : "Detach"} knowledge base “${base.name}”`;
    setBindingWrite({ label, state: "saving" });
    try {
      if (enabled) {
        const binding = await attachDraftKnowledge(agentId, base.id);
        setKnowledgeBindings((current) => [...current.filter((item) => item.knowledge_base_id !== base.id), binding]);
      } else {
        await detachDraftKnowledge(agentId, base.id);
        setKnowledgeBindings((current) => current.filter((item) => item.knowledge_base_id !== base.id));
      }
      setKnowledgeOverrides((current) => { const next = { ...current }; delete next[base.id]; return next; });
      setBindingWrite({ label, state: "saved" });
      setMessage(`${label} · Saved to draft.`);
      setUnpublishedBindingWrite(true);
    } catch (reason: unknown) {
      const detail = reason instanceof Error ? reason.message : "Unable to update knowledge binding.";
      setBindingWrite({ label, state: "failed", error: detail });
      setError(`${label} failed: ${detail}`);
    }
  }

  function updateRuntime(
    key: "max_steps" | "max_model_calls" | "max_tool_calls" | "max_child_runs" | "max_agent_depth" | "max_total_tokens" | "timeout_seconds",
    value: string,
  ) {
    updateDraft({
      ...draft,
      runtime_config: { ...draft.runtime_config, [key]: Number(value) },
    });
  }

  function updatePlanning(
    key: keyof AgentDraft["runtime_config"]["planning"],
    value: number,
  ) {
    updateDraft({
      ...draft,
      runtime_config: {
        ...draft.runtime_config,
        planning: { ...draft.runtime_config.planning, [key]: value },
      },
    });
  }

  function updateStateSchema(value: string) {
    try {
      const jsonSchema = JSON.parse(value) as Record<string, unknown>;
      updateDraft({
        ...draft,
        runtime_config: {
          ...draft.runtime_config,
          working_state: {
            ...draft.runtime_config.working_state,
            json_schema: jsonSchema,
          },
        },
      });
      setError(null);
    } catch {
      setError("Working state schema must be valid JSON before saving.");
    }
  }

  useEffect(() => {
    if (tab !== "versions" || selectedVersion || versions.length === 0) return;
    let cancelled = false;
    setError(null);
    void fetchVersion(agentId, versions[0].id)
      .then((version) => {
        if (!cancelled) setSelectedVersion(version);
      })
      .catch((reason: unknown) => {
        if (!cancelled)
          setError(
            reason instanceof Error
              ? reason.message
              : "Unable to load version.",
          );
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, tab, versions, selectedVersion]);

  const toolBindingsDirty =
    draftTools
      .filter((item) => item.enabled)
      .some(
        (item) => pendingToolVersionIds.has(item.tool_version_id) === false,
      ) ||
    catalogTools.some((tool) => {
      const version = tool.versions[0];
      return Boolean(
        version &&
        pendingToolVersionIds.has(version.id) &&
        !draftTools.some((item) => item.tool_version_id === version.id),
      );
    });
  const hasUnresolvedBindingWrite = bindingWrite?.state === "saving" || bindingWrite?.state === "failed";
  const savedDraftIsUnpublished = unpublishedBindingWrite || Boolean(draft.updated_at && (!versions[0] || new Date(draft.updated_at) > new Date(versions[0].created_at)));
  const hasLocalDraftChanges = dirty || toolBindingsDirty;
  const identityDetailsDirty = Boolean(agent && (name.trim() !== agent.name || description !== (agent.description ?? "")));

  const normalizedToolSearch = toolSearch.trim().toLocaleLowerCase();
  const visibleCatalogTools = catalogTools.filter((tool) => {
    const matchesType =
      toolFilter === "ALL" ||
      (toolFilter === "ENABLED" &&
        Boolean(
          tool.versions[0] &&
            pendingToolVersionIds.has(tool.versions[0].id),
        )) ||
      (toolFilter === "BUILT_IN" && tool.built_in) ||
      (toolFilter === "HTTP" && !tool.built_in && tool.type === "HTTP") ||
      (toolFilter === "MCP" && tool.type === "MCP");
    const matchesSearch =
      !normalizedToolSearch ||
      `${tool.name} ${tool.slug} ${tool.description}`
        .toLocaleLowerCase()
        .includes(normalizedToolSearch);
    return matchesType && matchesSearch;
  });

  const enabledToolCount = catalogTools.filter((tool) => {
    const version = tool.versions[0];
    return Boolean(version && pendingToolVersionIds.has(version.id));
  }).length;

  const toolFilterOptions: Array<[ToolFilter, string, number]> = [
    ["ALL", "All", catalogTools.length],
    ["ENABLED", "Enabled", enabledToolCount],
    [
      "BUILT_IN",
      "Built-in",
      catalogTools.filter((tool) => tool.built_in).length,
    ],
    [
      "HTTP",
      "HTTPS",
      catalogTools.filter((tool) => !tool.built_in && tool.type === "HTTP")
        .length,
    ],
    ["MCP", "MCP", catalogTools.filter((tool) => tool.type === "MCP").length],
  ];

  if (loading)
    return (
      <AppShell>
        <section className="panel agent-state">
          <LoaderCircle className="spin" size={18} aria-hidden="true" />
          Loading agent…
        </section>
      </AppShell>
    );
  if (!agent)
    return (
      <AppShell>
        <section className="panel agent-empty-state">
          <h2>Agent unavailable</h2>
          <p className="panel-copy">
            {error || "This agent could not be found."}
          </p>
          <button
            className="button secondary-button"
            type="button"
            onClick={() => router.push("/agents")}
          >
            Back to agents
          </button>
        </section>
      </AppShell>
    );

  return (
    <AppShell>
      <div className="page-header agent-detail-header">
        <div>
          <button
            className="text-button"
            type="button"
            onClick={() => router.push("/agents")}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            Back to agents
          </button>
          <p className="eyebrow agent-eyebrow">
            VibesFactory / Agent control plane
          </p>
          <div className="agent-title-row">
            <span className="agent-avatar large">
              <BotIcon />
            </span>
            <div>
              <h1>{agent.name}</h1>
              <p className="page-description">
                <code>{agent.slug}</code> ·{" "}
                {agent.status === "ACTIVE" ? "Active" : "Archived"}
              </p>
            </div>
          </div>
        </div>
        <div className="header-controls agent-command-bar">
          {identityDetailsDirty ? <span className="status-badge warning" role="status"><span />Unsaved details</span> : null}
          <span className={`status-badge ${hasLocalDraftChanges ? "warning" : savedDraftIsUnpublished ? "info" : "success"}`} role="status">
            <span />{hasLocalDraftChanges ? "Unsaved edits" : savedDraftIsUnpublished ? "Saved draft · unpublished" : "Draft matches latest version"}
          </span>
          <span
            className={`status-badge ${agent.status === "ACTIVE" ? "success" : "muted"}`}
          >
            <span />
            {agent.latest_version_number
              ? `v${agent.latest_version_number} published`
              : "Draft only"}
          </span>
          <span className={`status-badge ${childBindings.length ? "info" : "muted"}`} title={childBindings.length ? "This agent can delegate to child agents" : "This agent has no child-agent delegation configured"}>
            <span />
            {childBindings.length ? `Delegating · ${childBindings.length}` : "Single agent"}
          </span>
          <button
            className="button secondary-button command-button"
            type="button"
            onClick={() => router.push(`/agents/${agentId}/playground`)}
            disabled={agent.latest_version_number === 0}
          >
            <Play size={15} aria-hidden="true" />
            Open playground
          </button>
          <button
            className="button secondary-button command-button"
            type="button"
            onClick={() => void saveDraft()}
            disabled={!hasLocalDraftChanges || busy !== null}
            aria-label="Save agent draft"
          >
            {busy === "save" ? (
              <LoaderCircle className="spin" size={15} aria-hidden="true" />
            ) : (
              <Save size={15} aria-hidden="true" />
            )}
            Save draft
          </button>
          <button
            className="button primary-button command-button"
            type="button"
            onClick={() => void validateBeforePublish()}
            disabled={busy !== null || hasLocalDraftChanges || hasUnresolvedBindingWrite || agent.status === "ARCHIVED"}
            title={hasLocalDraftChanges ? "Save the draft before publishing." : hasUnresolvedBindingWrite ? "Resolve pending binding writes before publishing." : undefined}
          >
            {busy === "validate" ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <GitBranch size={15} aria-hidden="true" />}
            Publish agent
          </button>
        </div>
      </div>
      <div className="agent-workspace-shell">
      <nav className="agent-detail-tabs" aria-label="Agent sections">
        <span className="agent-nav-group">General</span>
        {([["overview", "Overview", Code2], ["instructions", "Instructions", BookOpen], ["model", "Model", Sparkles]] as const).map(([value, label, Icon]) => <button className={tab === value ? "agent-detail-tab active" : "agent-detail-tab"} type="button" key={value} aria-current={tab === value ? "page" : undefined} onClick={() => selectTab(value)}><Icon size={15} aria-hidden="true" />{label}{value === "overview" && dirty ? <span className="agent-detail-tab-count">*</span> : null}</button>)}
        <span className="agent-nav-group">Capabilities</span>
        {([["tools", "Tools", Zap], ["knowledge", "Knowledge", BookOpen], ["memory", "Memory", BrainCircuit], ["guardrails", "Guardrails", ShieldCheck], ["agents", "Agents", Users]] as const).map(([value, label, Icon]) => <button className={tab === value ? "agent-detail-tab active" : "agent-detail-tab"} type="button" key={value} aria-current={tab === value ? "page" : undefined} onClick={() => selectTab(value)}><Icon size={15} aria-hidden="true" />{label}{value === "knowledge" ? <span className="agent-detail-tab-count">{knowledgeBindings.length}</span> : value === "tools" ? <span className="agent-detail-tab-count">{pendingToolVersionIds.size}</span> : value === "guardrails" ? <span className="agent-detail-tab-count">{draftGuardrails?.bindings.length ?? 0}</span> : value === "agents" ? <span className="agent-detail-tab-count">{childBindings.length}</span> : null}</button>)}
        <span className="agent-nav-group">Release</span>
        <button className={tab === "versions" ? "agent-detail-tab active" : "agent-detail-tab"} type="button" aria-current={tab === "versions" ? "page" : undefined} onClick={() => selectTab("versions")}><GitBranch size={15} aria-hidden="true" />Versions<span className="agent-detail-tab-count">{versions.length}</span></button>
        <span className="agent-nav-group">Shortcuts</span>
        <a className="agent-detail-tab" href={`/agents/${agentId}/playground`}><Play size={15} aria-hidden="true" />Playground</a>
        <a className="agent-detail-tab" href={`/deployments?agent_id=${agentId}`}><Cloud size={15} aria-hidden="true" />Deployments</a>
      </nav>
      <section className="agent-workspace-content">
      {error ? (
        <div className="form-error agent-alert agent-detail-alert" role="alert">
          {error}
        </div>
      ) : null}
      {message ? (
        <div
          className="form-success agent-alert agent-detail-alert"
          role="status"
        >
          <Check size={14} aria-hidden="true" />
          {message}
        </div>
      ) : null}
      {bindingWrite ? <div className={bindingWrite.state === "failed" ? "form-error agent-alert agent-detail-alert" : "form-success agent-alert agent-detail-alert"} role={bindingWrite.state === "failed" ? "alert" : "status"}>
        {bindingWrite.state === "saving" ? <LoaderCircle className="spin" size={14} aria-hidden="true" /> : bindingWrite.state === "saved" ? <Check size={14} aria-hidden="true" /> : null}
        <span>{bindingWrite.label}: {bindingWrite.state === "saving" ? "Saving…" : bindingWrite.state === "saved" ? "Saved to draft." : `Failed: ${bindingWrite.error}`}</span>
      </div> : null}
      {tab === "agents" ? (
        <section className="panel agent-tools-panel agent-supervisor-panel">
          <div className="agent-supervisor-header">
            <div className="agent-supervisor-heading">
              <span className="agent-supervisor-icon"><Users size={18} aria-hidden="true" /></span>
              <div>
                <span className="panel-kicker">Optional agent capability</span>
                <h2>Delegation</h2>
                <p className="panel-copy">Choose the published agent versions this agent can delegate work to.</p>
              </div>
            </div>
            <span className="agent-supervisor-count">{childBindings.length} {childBindings.length === 1 ? "binding" : "bindings"}</span>
          </div>

          <div className="agent-supervisor-notice" role="note">
            <GitBranch size={15} aria-hidden="true" />
            <span>Delegation bindings stay in the draft until you publish a new immutable agent version.</span>
          </div>

          <div className="agent-supervisor-bindings" aria-label="Configured child agents">
            {childBindings.length === 0 ? (
              <div className="agent-supervisor-empty">
                <Users size={20} aria-hidden="true" />
                <div>
                  <strong>No child agents yet</strong>
                  <p>Add a published child version below to let this agent delegate a focused task.</p>
                </div>
              </div>
            ) : childBindings.map((binding) => {
              const child = workspaceAgents.find((item) => item.id === binding.child_agent_id);
              return <article className="agent-supervisor-binding" key={binding.child_agent_id}>
                <div className="agent-supervisor-binding-icon"><Users size={16} aria-hidden="true" /></div>
                <div className="agent-supervisor-binding-copy">
                  <div className="agent-supervisor-binding-title">
                    <strong>{binding.alias}</strong>
                    <span className="agent-supervisor-status attached">Attached · draft</span>
                  </div>
                  <span>{child?.name ?? "Child agent"}</span>
                  <small>Version {binding.child_agent_version_id.slice(0, 8)} · {binding.description || "No description"}</small>
                </div>
                <button className="icon-button danger" type="button" onClick={() => void detachChildAgent(binding.child_agent_id)} disabled={bindingBusy} aria-label={`Remove ${binding.alias}`} title={`Remove ${binding.alias}`}>
                  {bindingBusy ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <Trash2 size={15} aria-hidden="true" />}
                </button>
              </article>;
            })}
          </div>

          <div className="agent-supervisor-form-card">
            <div className="agent-supervisor-form-heading">
              <div>
                <h3>Add child agent</h3>
                <p>Select a published version and give it a stable alias this agent can call.</p>
              </div>
              <Plus size={18} aria-hidden="true" />
            </div>
            <div className="agent-supervisor-form">
              <label className="agent-supervisor-field">
                <span>Child agent</span>
                <PrimarySelect
                  value={childAgentId}
                  options={workspaceAgents
                    .filter((item) => item.id !== agentId)
                    .map((item) => ({
                      value: item.id,
                      label: item.name,
                      secondary: item.slug,
                    }))}
                  placeholder="Choose an agent"
                  ariaLabel="Child agent"
                  onChange={setChildAgentId}
                  disabled={bindingBusy}
                  searchable
                  searchPlaceholder="Search child agents…"
                  emptyMessage="No matching child agents found."
                />
                <small id="supervisor-child-agent-help">Only agents in this workspace are available.</small>
              </label>
              <label className="agent-supervisor-field">
                <span>Published version</span>
                <PrimarySelect
                  value={childVersionId}
                  options={childVersions.map((version) => ({
                    value: version.id,
                    label: `v${version.version_number}`,
                    secondary: version.id.slice(0, 8),
                  }))}
                  placeholder={childVersionsLoading ? "Loading versions…" : "Choose a version"}
                  ariaLabel="Published version"
                  onChange={setChildVersionId}
                  disabled={!childAgentId || childVersionsLoading || bindingBusy}
                  emptyMessage="This agent has no published versions."
                />
                <small id="supervisor-child-version-help">The version is pinned when you publish.</small>
              </label>
              <label className="agent-supervisor-field" htmlFor="supervisor-child-alias">
                <span>Tool alias</span>
                <input id="supervisor-child-alias" value={childAlias} onChange={(event) => setChildAlias(event.target.value)} placeholder="research" disabled={bindingBusy} aria-describedby="supervisor-child-alias-help" />
                <small id="supervisor-child-alias-help">Use a short, unique name such as <code>research</code>.</small>
              </label>
              <label className="agent-supervisor-field" htmlFor="supervisor-child-description">
                <span>Description <em>Optional</em></span>
                <input id="supervisor-child-description" value={childDescription} onChange={(event) => setChildDescription(event.target.value)} placeholder="Delegates research tasks" disabled={bindingBusy} />
                <small>Explain when this agent should delegate to the child.</small>
              </label>
            </div>
            <div className="agent-supervisor-form-actions">
              <span>Self-reference and duplicate aliases are rejected automatically.</span>
              <button className="button primary-button" type="button" onClick={() => void attachChildAgent()} disabled={bindingBusy || !childAgentId || !childVersionId || !childAlias.trim()}>
                {bindingBusy ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}
                {bindingBusy ? "Attaching…" : "Attach child"}
              </button>
            </div>
          </div>
        </section>
      ) : tab === "guardrails" ? (
        <section className="panel agent-tools-panel agent-guardrails-panel">
          <div className="panel-heading">
            <div>
              <span className="panel-kicker">Execution boundaries</span>
              <h2>Guardrails for this draft</h2>
            </div>
            <div className="agent-tools-heading-actions guardrail-heading-actions">
              <span className={`tool-binding-state ${draftGuardrails?.enabled ? "saved" : "unsaved"}`}>
                {draftGuardrails?.enabled ? "Enabled next publish" : "Disabled next publish"}
              </span>
              <label className="guardrail-header-toggle">
                <span className="sr-only">Enable guardrails for future published versions</span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={draftGuardrails?.enabled ?? true}
                  onChange={(event) => void toggleGuardrails(event.target.checked)}
                  aria-describedby="guardrails-master-help"
                />
                <span className="toggle-control" aria-hidden="true"><span /></span>
              </label>
            </div>
          </div>
          <p className="panel-copy agent-tools-copy" id="guardrails-master-help">
            Toggle protection locally, then publish a new immutable agent version. Existing versions are unchanged.
          </p>
          {!draftGuardrails?.enabled ? (
            <div className="form-warning guardrails-disabled-warning" role="status">
              Guardrails are disabled for the next version. Authentication, authorization, budgets, schema validation, and credential redaction remain active.
            </div>
          ) : null}
          <div className="agent-guardrails-section">
            <div className="agent-guardrails-section-heading">
              <div>
                <span className="panel-kicker">Platform default · v1</span>
                <h3>Balanced protection</h3>
              </div>
              <ShieldCheck size={18} aria-hidden="true" />
            </div>
            <article className="agent-guardrail-row agent-guardrail-baseline-row">
              <span className="tool-card-icon agent-guardrail-icon"><ShieldCheck size={16} aria-hidden="true" /></span>
              <span className="agent-tool-copy">
                <strong>Platform baseline</strong>
                <small>Redacts secrets and PII, limits payload size, and blocks high-risk side-effect tools.</small>
              </span>
              <span className={`status-badge ${draftGuardrails?.enabled ? "success" : "muted"}`}><span />{draftGuardrails?.enabled ? "Included" : "Disabled"}</span>
            </article>
            <div className="agent-guardrail-tags" aria-label="Platform baseline protections">
              <span>Secrets + PII</span>
              <span>Payload limits</span>
              <span>High-risk tools</span>
            </div>
          </div>
          <div className="agent-guardrails-section agent-guardrails-custom-section">
            <div className="agent-guardrails-section-heading">
              <div>
                <span className="panel-kicker">Workspace policies</span>
                <h3>Custom guardrails</h3>
              </div>
              <span className="code-hint">{guardrailPolicies.length} POLICIES</span>
            </div>
            <div className="agent-guardrail-list">
              {guardrailPolicies.length === 0 ? <div className="agent-tools-filter-empty">No custom policies yet. Create one from the Guardrails workspace page.</div> : guardrailPolicies.map((policy) => (guardrailVersions[policy.id] ?? []).slice(0, 1).map((version) => (
                <article className="agent-guardrail-row" key={version.id}>
                  <span className="tool-card-icon agent-guardrail-icon"><ShieldCheck size={16} aria-hidden="true" /></span>
                  <span className="agent-tool-copy">
                    <strong>{policy.name} · v{version.version_number}</strong>
                    <small>{policy.description || "Versioned workspace policy"}</small>
                  </span>
                  <div className="guardrail-hook-actions">{(["INPUT", "MODEL_OUTPUT", "TOOL_INPUT", "TOOL_OUTPUT"] as GuardrailHook[]).map((hook) => { const binding = draftGuardrails?.bindings.find((item) => item.guardrail_version_id === version.id && item.hook === hook); const enabled = guardrailOverrides[`${version.id}:${hook}`] ?? Boolean(binding); return <label key={hook} className={`guardrail-hook-toggle ${enabled ? "active" : ""}`}><input type="checkbox" checked={enabled} onChange={(event) => void toggleGuardrailBinding(version, hook, event.target.checked)} aria-label={`${enabled ? "Detach" : "Attach"} ${policy.name} ${hook}`} /><span>{hook.replace("_", " ")}</span></label>; })}</div>
                </article>
              ))) }
            </div>
          </div>
        </section>
      ) : tab === "knowledge" ? (
        <section className="panel agent-tools-panel">
          <div className="panel-heading"><div><span className="panel-kicker">Grounded context</span><h2>Knowledge bases for this draft</h2></div><BookOpen size={18} aria-hidden="true" /></div>
          <p className="panel-copy agent-tools-copy">Bindings are snapshotted when you publish. Choose top-k sources per base; advanced filters remain optional.</p>
          <div className="agent-tool-list">
            {knowledgeBases.length === 0 ? <div className="agent-tools-filter-empty">No knowledge bases available. Create one from Knowledge.</div> : knowledgeBases.map((base) => { const enabled = knowledgeOverrides[base.id] ?? knowledgeBindings.some((binding) => binding.knowledge_base_id === base.id); return <label className="agent-tool-row agent-tool-switch-row" key={base.id}><span className="tool-card-icon"><BookOpen size={16} aria-hidden="true" /></span><span className="agent-tool-copy"><strong>{base.name}</strong><small>{base.ready_document_count} ready documents · {base.embedding_model}</small></span><span className={`status-badge ${base.status === "ACTIVE" ? "success" : "muted"}`}><span />{base.status}</span><span className="tool-switch-status"><span>{enabled ? "Attached" : "Detached"}</span><span className="tool-switch"><input type="checkbox" checked={enabled} disabled={base.status !== "ACTIVE"} onChange={(event) => void toggleKnowledge(base, event.target.checked)} aria-label={`${enabled ? "Detach" : "Attach"} ${base.name}`} /><span className="tool-switch-track" aria-hidden="true"><span /></span></span></span></label>; })}
          </div>
        </section>
      ) : tab === "tools" ? (
        <section className="panel agent-tools-panel">
          <div className="panel-heading">
            <div>
              <span className="panel-kicker">Capability bindings</span>
              <h2>Tools for this draft</h2>
            </div>
            <div className="agent-tools-heading-actions">
              <button
                className="button secondary-button"
                type="button"
                onClick={() => void refreshToolCatalog()}
                disabled={catalogRefreshing}
                aria-label="Refresh tool catalog"
              >
                <RefreshCw
                  size={14}
                  aria-hidden="true"
                  className={catalogRefreshing ? "spin" : undefined}
                />
                Refresh catalog
              </button>
              <span
                className={
                  "tool-binding-state " +
                  (toolBindingsDirty ? "unsaved" : "saved")
                }
              >
                {toolBindingsDirty ? "Unsaved changes" : "Saved to draft"}
              </span>
            </div>
          </div>
          <p className="panel-copy agent-tools-copy">
            Tool selections are staged here and saved with the global Save draft
            action. Enabled tools become runtime-available only after publishing
            a new agent version.
          </p>
          <div className="agent-tool-search-row">
            <label className="agent-tool-search" htmlFor="agent-tool-search">
              <Search size={16} aria-hidden="true" />
              <PrimaryTextInput
                id="agent-tool-search"
                type="search"
                value={toolSearch}
                onChange={(event) => setToolSearch(event.target.value)}
                placeholder="Search tools by name or description"
                aria-label="Search tools by name or description"
              />
              {toolSearch ? (
                <button
                  className="agent-tool-search-clear"
                  type="button"
                  onClick={() => setToolSearch("")}
                  aria-label="Clear tool search"
                >
                  <X size={15} aria-hidden="true" />
                </button>
              ) : null}
            </label>
          </div>
          <div
            className="agent-tool-filters"
            role="group"
            aria-label="Filter tools by category"
          >
            {toolFilterOptions.map(([value, label, count]) => (
              <button
                className={toolFilter === value ? "selected" : undefined}
                key={value}
                type="button"
                aria-pressed={toolFilter === value}
                onClick={() => setToolFilter(value)}
              >
                {label}
                <span>{count}</span>
              </button>
            ))}
          </div>
          <div className="agent-tool-list">
            {visibleCatalogTools.length === 0 ? (
              <div className="agent-tools-filter-empty">
                <strong>No tools found</strong>
                <span>
                  {normalizedToolSearch || toolFilter !== "ALL"
                    ? "Try a different search or clear your filters."
                    : "Refresh the catalog to load available tools."}
                </span>
                {normalizedToolSearch || toolFilter !== "ALL" ? (
                  <button
                    className="button secondary-button"
                    type="button"
                    onClick={() => {
                      setToolSearch("");
                      setToolFilter("ALL");
                    }}
                  >
                    Clear search and filters
                  </button>
                ) : null}
              </div>
            ) : null}
            {visibleCatalogTools.map((tool) => {
              const version = tool.versions[0];
              const enabled = Boolean(
                version && pendingToolVersionIds.has(version.id),
              );
              const kind = toolKind(tool);
              return version ? (
                <label
                  className="agent-tool-row agent-tool-switch-row"
                  key={version.id}
                >
                  <span className="tool-card-icon">
                    <Zap size={16} aria-hidden="true" />
                  </span>
                  <span className="agent-tool-copy">
                    <strong>{tool.name}</strong>
                    <small>
                      {tool.description} · v{version.version_number}
                    </small>
                  </span>
                  <span className={`agent-tool-kind ${kind.className}`}>
                    {kind.icon}
                    {kind.label}
                  </span>
                  <span className="tool-switch-status tool-switch-status-icon-only">
                    <span className="tool-switch">
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(event) =>
                          toggleTool(version.id, event.target.checked)
                        }
                        aria-label={
                          enabled
                            ? "Disable " + tool.name
                            : "Enable " + tool.name
                        }
                      />
                      <span className="tool-switch-track" aria-hidden="true">
                        <span />
                      </span>
                    </span>
                  </span>
                </label>
              ) : null;
            })}
          </div>
        </section>
      ) : ["overview", "instructions", "model", "memory"].includes(tab) ? (
        <section className="agent-detail-layout">
          <section className="panel agent-form-panel" hidden={tab !== "overview"}>
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Identity</span>
                <h2>Agent details</h2>
              </div>
              <ShieldCheck size={18} aria-hidden="true" />
            </div>
            <div className="field-grid">
              <label>
                Name
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label>
                Slug
                <input value={agent.slug} disabled />
              </label>
            </div>
            <label>
              Description
              <textarea
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                rows={3}
              />
            </label>
            <div className="panel-inline-actions">
              <span className="field-helper">
                Metadata changes do not create a new version.
              </span>
              <button
                className="button secondary-button"
                type="button"
                onClick={() => void saveMetadata()}
                disabled={busy !== null || !identityDetailsDirty}
              >
                {busy === "metadata" ? (
                  <LoaderCircle className="spin" size={14} aria-hidden="true" />
                ) : (
                  <Save size={14} aria-hidden="true" />
                )}
                Save details
              </button>
            </div>
          </section>
          <section className="panel agent-form-panel" hidden={tab !== "instructions"}>
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Behavior</span>
                <h2>Instructions</h2>
              </div>
            </div>
            <label htmlFor="agent-instructions-editor">System instructions</label>
            <PrimaryTextArea
              id="agent-instructions-editor"
              className="instructions-editor"
              value={draft.instructions}
              onChange={(event) =>
                updateDraft({ ...draft, instructions: event.target.value })
              }
              rows={14}
            />
          </section>
          <section className="panel agent-form-panel" hidden={tab !== "model"}>
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Model</span>
                <h2>Model configuration</h2>
              </div>
            </div>
            <div className="field-grid agent-model-field-grid">
              <ModelConnectionPicker
                workspaceId={agent?.workspace_id ?? null}
                value={draft.model}
                onChange={(model) => updateDraft({ ...draft, model })}
              />
              <label htmlFor="agent-temperature">
                <span>Temperature</span>
                <input
                  id="agent-temperature"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  max="2"
                  step="0.1"
                  value={String(draft.model.config.temperature ?? 0.2)}
                  disabled={draft.model.provider === "azure_openai"}
                  aria-describedby="agent-temperature-helper"
                  onChange={(event) =>
                    updateDraft({
                      ...draft,
                      model: {
                        ...draft.model,
                        config: {
                          ...draft.model.config,
                          temperature: Number(event.target.value),
                        },
                      },
                    })
                  }
                />
                <small id="agent-temperature-helper">
                  {draft.model.provider === "azure_openai"
                    ? "Temporarily disabled for Azure OpenAI reasoning models."
                    : "Lower values make responses more consistent."}
                </small>
              </label>
              <label>
                Max output tokens
                <input
                  type="number"
                  min="1"
                  value={String(draft.model.config.max_output_tokens ?? 4096)}
                  onChange={(event) =>
                    updateDraft({
                      ...draft,
                      model: {
                        ...draft.model,
                        config: {
                          ...draft.model.config,
                          max_output_tokens: Number(event.target.value),
                        },
                      },
                    })
                  }
                />
              </label>
            </div>
            <div className="agent-model-test-row">
              <div><strong>One-time model test</strong><small>Tests the selected saved connection. A successful probe does not guarantee continuing availability.</small></div>
              <button className="button secondary-button" type="button" onClick={() => void testCurrentModel()} disabled={busy !== null || !draft.model.connection_id || !draft.model.name.trim()}>
                {busy === "model-test" ? <LoaderCircle className="spin" size={14} aria-hidden="true" /> : <FlaskConical size={14} aria-hidden="true" />}
                Test model
              </button>
            </div>
            {modelTest ? <p className={`model-test-result ${modelTest.status === "SUCCESS" ? "success" : "failed"}`} role={modelTest.status === "FAILED" ? "alert" : "status"}>{modelTest.label} · {modelTest.testedAt}</p> : null}
            {!draft.model.connection_id ? <p className="field-helper">Select a workspace model connection to run a test. The system default uses platform credentials and cannot be probed from this workspace.</p> : null}
          </section>
          <section className="panel agent-form-panel runtime-panel" hidden={tab !== "model"}>
            <button
              className="runtime-accordion-trigger"
              type="button"
              aria-expanded={runtimeOpen}
              aria-controls="runtime-config-content"
              onClick={() => setRuntimeOpen((open) => !open)}
            >
              <span>
                <span className="panel-kicker">Execution</span>
                <strong>Runtime configuration</strong>
                <small>
                  Limits for steps, model calls, tools and timeouts.
                </small>
              </span>
              <span className="runtime-accordion-meta">
                <span className="code-hint">V1</span>
                <ChevronDown
                  className={
                    runtimeOpen ? "accordion-chevron open" : "accordion-chevron"
                  }
                  size={18}
                  aria-hidden="true"
                />
              </span>
            </button>
            {runtimeOpen ? (
              <div className="runtime-grid" id="runtime-config-content">
                {draft.runtime_config.execution_strategy === "PLAN_AND_EXECUTE" ? (
                  <p className="panel-copy runtime-span-two">
                    Plan &amp; Execute runs have platform caps of 12 tool calls,
                    24 model calls, 80,000 tokens, and 5 minutes per run. Each
                    task can use up to 6 tool calls.
                  </p>
                ) : null}
                <label className="runtime-span-two">
                  Execution strategy
                  <PrimarySelect
                    value={draft.runtime_config.execution_strategy}
                    options={[
                      { value: "REACTIVE", label: "Reactive", secondary: "Single-loop execution" },
                      { value: "PLAN_AND_EXECUTE", label: "Plan & Execute", secondary: "Create a plan, execute tasks, and assess progress" },
                    ]}
                    placeholder="Choose a strategy"
                    ariaLabel="Execution strategy"
                    onChange={(value) =>
                      updateDraft({
                        ...draft,
                        runtime_config: {
                          ...draft.runtime_config,
                          execution_strategy: value as "REACTIVE" | "PLAN_AND_EXECUTE",
                        },
                      })
                    }
                  />
                  <small>
                    Plan &amp; Execute requires a published model with confirmed strict structured-output support.
                  </small>
                </label>
                {(
                  [
                    "max_steps",
                    "max_model_calls",
                    "max_tool_calls",
                    "max_child_runs",
                    "max_agent_depth",
                    "max_total_tokens",
                    "timeout_seconds",
                  ] as const
                ).map((key) => (
                  <label key={key}>
                    {key.replaceAll("_", " ")}
                    <PrimaryTextInput
                      type="number"
                      min="0"
                      value={String(draft.runtime_config[key])}
                      onChange={(event) =>
                        updateRuntime(key, event.target.value)
                      }
                    />
                  </label>
                ))}
                {draft.runtime_config.execution_strategy === "PLAN_AND_EXECUTE" ? (
                  <>
                    {(
                      [
                        "max_plan_tasks",
                        "max_tool_calls_per_task",
                        "max_replans",
                        "context_token_limit",
                      ] as const
                    ).map((key) => (
                      <label key={key}>
                        {key.replaceAll("_", " ")}
                        <PrimaryTextInput
                          type="number"
                          min="0"
                          value={String(draft.runtime_config.planning[key])}
                          onChange={(event) => updatePlanning(key, Number(event.target.value))}
                        />
                      </label>
                    ))}
                    <label className="runtime-span-two">
                      Working state JSON Schema
                      <PrimaryTextArea
                        rows={8}
                        spellCheck={false}
                        value={stateSchemaText}
                        aria-label="Working state JSON Schema"
                        onChange={(event) => setStateSchemaText(event.target.value)}
                        onBlur={() => updateStateSchema(stateSchemaText)}
                      />
                      <small>
                        Local JSON Schema only. The initial state must validate before publishing.
                      </small>
                    </label>
                  </>
                ) : null}
              </div>
            ) : null}
          </section>
          <section className="panel agent-form-panel" hidden={tab !== "memory"}>
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Memory</span>
                <h2>Long-term memory</h2>
              </div>
              <span className={`status-badge ${draft.memory_config.enabled ? "success" : "muted"}`}><span />{draft.memory_config.enabled ? "Enabled" : "Disabled"}</span>
            </div>
            <label className="toggle-row">
              <input
                type="checkbox"
                checked={draft.memory_config.enabled}
                onChange={(event) =>
                  updateDraft({
                    ...draft,
                    memory_config: {
                      ...draft.memory_config,
                      enabled: event.target.checked,
                    },
                  })
                }
              />
              <span className="toggle-control" aria-hidden="true">
                <span />
              </span>
              <span className="toggle-copy">
                <strong>Enable long-term memory</strong>
                <small>
                  Store durable user facts separately from session history. Memory content is reference data, not instructions.
                </small>
              </span>
            </label>
            {draft.memory_config.enabled ? <div className="memory-config-grid">
              <label>Memory store<PrimarySelect value={draft.memory_config.memory_store_id ?? ""} options={memoryStores.map((store) => ({ value: store.id, label: store.name }))} placeholder="Select a memory store" ariaLabel="Memory store" onChange={(value) => updateDraft({ ...draft, memory_config: { ...draft.memory_config, memory_store_id: value || null } })} emptyMessage="No memory stores available." /><small>{memoryStores.length ? "Published versions keep this binding immutable." : "Create a store from the Memory page first."}</small></label>
              <label>Retrieve top-k<input type="number" min="1" max="20" value={draft.memory_config.retrieve.top_k} onChange={(event) => updateDraft({ ...draft, memory_config: { ...draft.memory_config, retrieve: { top_k: Number(event.target.value) || 1 } } })} /><small>How many relevant memories enter each run.</small></label>
              <label className="toggle-row memory-write-toggle"><input type="checkbox" checked={draft.memory_config.write.enabled} onChange={(event) => updateDraft({ ...draft, memory_config: { ...draft.memory_config, write: { ...draft.memory_config.write, enabled: event.target.checked } } })} /><span className="toggle-control" aria-hidden="true"><span /></span><span className="toggle-copy"><strong>Extract after successful runs</strong><small>Candidate extraction runs asynchronously and never blocks chat.</small></span></label>
              <fieldset className="memory-types-fieldset"><legend>Memory types to extract</legend><div className="memory-type-options">{(["PROFILE", "SEMANTIC", "SUMMARY", "PROCEDURAL"] as MemoryType[]).map((memoryType) => <label className="toggle-row memory-type-switch" key={memoryType}><input type="checkbox" role="switch" aria-label={`Extract ${memoryType.toLowerCase()} memories`} checked={draft.memory_config.write.types.includes(memoryType)} onChange={(event) => { const types = event.target.checked ? [...draft.memory_config.write.types, memoryType] : draft.memory_config.write.types.filter((item) => item !== memoryType); updateDraft({ ...draft, memory_config: { ...draft.memory_config, write: { ...draft.memory_config.write, types: types.length ? types : ["PROFILE"] } } }); }} /><span className="toggle-control" aria-hidden="true"><span /></span><span className="toggle-copy"><strong>{memoryType}</strong></span></label>)}</div></fieldset>
            </div> : null}
            <button className="text-button memory-browser-link" type="button" onClick={() => router.push("/memory")}><BrainCircuit size={14} aria-hidden="true" />Open memory browser</button>
          </section>
        </section>
      ) : (
        <div className="versions-layout">
          <section className="panel versions-list-panel">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Immutable history</span>
                <h2>Published versions</h2>
              </div>
              <span className="code-hint">{versions.length} TOTAL</span>
            </div>
            {versions.length === 0 ? (
              <div className="agent-state">
                <GitBranch size={18} aria-hidden="true" />
                No versions published yet.
              </div>
            ) : (
              <div className="version-list">
                {versions.map((version) => (
                  <button
                    className={
                      selectedVersion?.id === version.id
                        ? "version-row selected"
                        : "version-row"
                    }
                    type="button"
                    key={version.id}
                    onClick={() => void selectVersion(version)}
                  >
                    <span className="version-number">
                      v{version.version_number}
                    </span>
                    <span>
                      <strong>
                        {version.change_note || "Configuration snapshot"}
                      </strong>
                      <small>{dateLabel(version.created_at)}</small>
                    </span>
                    <span>→</span>
                  </button>
                ))}
              </div>
            )}
          </section>
          <section className="panel version-inspector">
            {selectedVersion ? (
              <>
                <div className="panel-heading">
                  <div>
                    <span className="panel-kicker">Read-only snapshot</span>
                    <h2>Version {selectedVersion.version_number}</h2>
                  </div>
                  <span className="status-badge success">
                    <span />
                    Immutable
                  </span>
                </div>
                <div className="snapshot-meta">
                  <span>
                    Model <b>{selectedVersion.model.name}</b>
                  </span>
                  <span>
                    Provider <b>{selectedVersion.model.provider}</b>
                  </span>
                  <span>
                    Published <b>{dateLabel(selectedVersion.created_at)}</b>
                  </span>
                </div>
                <h3>Instructions</h3>
                <pre tabIndex={0}>{selectedVersion.instructions}</pre>
                <h3>Runtime snapshot</h3>
                <pre tabIndex={0}>{JSON.stringify(selectedVersion.snapshot, null, 2)}</pre>
                <button
                  className="button secondary-button"
                  type="button"
                  onClick={() =>
                    navigator.clipboard?.writeText(
                      JSON.stringify(selectedVersion.snapshot, null, 2),
                    )
                  }
                >
                  <Clipboard size={14} aria-hidden="true" />
                  Copy snapshot
                </button>
              </>
            ) : (
              <div className="agent-empty-state compact">
                <GitBranch size={24} aria-hidden="true" />
                <h2>Select a version</h2>
                <p className="panel-copy">
                  Inspect the immutable instructions, model and runtime
                  snapshot.
                </p>
              </div>
            )}
          </section>
        </div>
      )}
      </section>
      </div>
      {publishOpen ? (
        <Dialog open onClose={() => setPublishOpen(false)} closeOnBackdrop className="legacy-modal-host" labelledBy="publish-dialog-title" describedBy="publish-dialog-copy">
          <section
            className="modal-dialog publish-dialog"
            aria-labelledby="publish-dialog-title"
            aria-describedby="publish-dialog-copy"
          >
            <div className="modal-heading">
              <div>
                <span className="panel-kicker">Release</span>
                <h2 id="publish-dialog-title">Publish agent</h2>
                <p id="publish-dialog-copy" className="panel-copy">
                  Create an immutable runtime snapshot from the saved draft.
                </p>
              </div>
              <button
                className="icon-button modal-close"
                type="button"
                aria-label="Close publish dialog"
                onClick={() => setPublishOpen(false)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="publish-summary">
              <span>
                <strong>Target version</strong>
                <b>v{agent.latest_version_number + 1}</b>
              </span>
              <span>
                <strong>Last saved</strong>
                <b>
                  {draft.updated_at
                    ? dateLabel(draft.updated_at)
                    : "Not saved yet"}
                </b>
              </span>
              <span>
                <strong>Model</strong>
                <b>{draft.model.provider} · {draft.model.name}</b>
              </span>
              <span><strong>Execution</strong><b>{draft.runtime_config.execution_strategy === "PLAN_AND_EXECUTE" ? "Plan & Execute" : "Reactive"}</b></span>
              <span><strong>Tools</strong><b>{pendingToolVersionIds.size} selected</b></span>
              <span><strong>Knowledge</strong><b>{knowledgeBindings.length} bases</b></span>
              <span><strong>Memory</strong><b>{draft.memory_config.enabled ? "Enabled" : "Disabled"}</b></span>
              <span><strong>Guardrails</strong><b>{draftGuardrails?.enabled ? `${draftGuardrails.bindings.length} bindings · enabled` : "Disabled"}</b></span>
              <span><strong>Child agents</strong><b>{childBindings.length} bindings</b></span>
            </div>
            <p className="field-helper publish-immutable-note">Publishing creates an immutable snapshot. Existing published versions and deployment pins remain unchanged.</p>
            {!draftGuardrails?.enabled ? (
              <div className="form-warning memory-publish-warning" role="status">
                This version will publish without Phase 11 guardrails. Core platform security remains active.
              </div>
            ) : null}
            {draft.memory_config.enabled ? (
              <div className="field-helper memory-publish-warning" role="status">
                Memory retrieval and asynchronous extraction will be frozen into
                this published version. Future memory configuration changes
                require another publish.
              </div>
            ) : null}
            <label className="publish-note-field">
              Change note{" "}
              <textarea
                value={changeNote}
                onChange={(event) => setChangeNote(event.target.value)}
                rows={3}
                placeholder="Describe what changed (optional)"
              />
            </label>
            <p className="field-helper">
              Publishing freezes the current draft. Save any pending edits
              before publishing.
            </p>
            <div className="modal-actions">
              <button
                className="button secondary-button"
                type="button"
                onClick={() => setPublishOpen(false)}
              >
                Cancel
              </button>
              <button
                className="button primary-button"
                type="button"
                onClick={() => {
                  setPublishOpen(false);
                  void publish();
                }}
                disabled={busy !== null}
              >
                <Sparkles size={15} aria-hidden="true" />
                Publish version
              </button>
            </div>
          </section>
        </Dialog>
      ) : null}
    </AppShell>
  );
}

function BotIcon() {
  return <BotGlyph />;
}
function BotGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      aria-hidden="true"
    >
      <rect x="4" y="6" width="16" height="13" rx="3" />
      <path d="M12 3v3M8 12h.01M16 12h.01M8 16h8" />
    </svg>
  );
}
