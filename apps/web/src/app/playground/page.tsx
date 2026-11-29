"use client";

import { Bot, Check, ChevronRight, CircleAlert, Clock3, LoaderCircle, Pencil, Plus, Search, Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState, type FormEvent } from "react";

import { AppShell, useSelectedWorkspace, useWorkspaceLoadStatus } from "../../components/app-shell";
import { Dialog } from "../../components/dialog";
import { PageHeader } from "../../components/primary-ui";
import { type Agent, fetchAgents } from "../../lib/agents";
import { createSession, fetchSessionPage, type Session, updateSession } from "../../lib/runtime";

function dateLabel(value: string) {
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date(value));
}

function AgentAvailability({ agent }: { agent: Agent }) {
  return agent.latest_version_number > 0
    ? <span className="status-badge success"><span aria-hidden="true" />Published v{agent.latest_version_number}</span>
    : <span className="status-badge muted"><span aria-hidden="true" />Draft only</span>;
}

function SessionItem({ session, selected, href, onRename }: { session: Session; selected: boolean; href: string; onRename: (title: string) => Promise<void> }) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(session.title ?? "");
  const [saving, setSaving] = useState(false);

  function cancelRename() {
    setDraft(session.title ?? "");
    setRenaming(false);
  }

  async function saveRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await onRename(draft.trim());
      setRenaming(false);
    } catch {
      // The launcher displays the request error; keep the editor open for retry.
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={selected ? "playground-session-item selected" : "playground-session-item"} role="group" aria-label={`${session.title || "Untitled session"} ${session.id.slice(0, 8)}`}>
      {renaming ? (
        <form className="playground-session-rename-form" onSubmit={(event) => void saveRename(event)}>
          <label className="sr-only" htmlFor={`session-title-${session.id}`}>Session name</label>
          <input id={`session-title-${session.id}`} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") cancelRename(); }} maxLength={255} placeholder="Name this session" disabled={saving} />
          <button className="icon-button session-rename-action" type="submit" disabled={saving} aria-label="Save session name" title="Save name">{saving ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}</button>
          <button className="icon-button session-rename-action" type="button" onClick={cancelRename} disabled={saving} aria-label="Cancel rename" title="Cancel"><X size={16} aria-hidden="true" /></button>
        </form>
      ) : (
        <Link className="playground-session-select" href={href} aria-current={selected ? "page" : undefined} aria-label={`Open ${session.title || "untitled session"}`}>
          <span className="playground-session-icon"><Clock3 size={15} aria-hidden="true" /></span>
          <span className="playground-session-copy"><strong>{session.title || "Untitled session"}</strong><small>{session.last_message_preview || "No messages yet"}</small><span className="playground-session-meta">{session.latest_run ? <span className={`status-badge ${session.latest_run.status === "COMPLETED" ? "success" : session.latest_run.status === "FAILED" ? "error" : session.latest_run.status === "CANCELLED" ? "muted" : "info"}`}><span aria-hidden="true" />{session.latest_run.status}</span> : <span className="status-badge muted"><span aria-hidden="true" />No runs</span>}<time dateTime={session.last_activity_at}>{dateLabel(session.last_activity_at)}</time></span></span>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      )}
      {!renaming ? <button className="icon-button session-rename-action" type="button" onClick={() => { setDraft(session.title ?? ""); setRenaming(true); }} aria-label={`Rename ${session.title || "session"}`} title="Rename session"><Pencil size={15} aria-hidden="true" /></button> : null}
    </div>
  );
}

function PlaygroundLauncherContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const workspace = useSelectedWorkspace();
  const workspaceStatus = useWorkspaceLoadStatus();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState("");
  const [search, setSearch] = useState("");
  const [sessionSearch, setSessionSearch] = useState(searchParams.get("q") ?? "");
  const [sessionCursor, setSessionCursor] = useState<string | null>(null);
  const [hasMoreSessions, setHasMoreSessions] = useState(false);
  const [retrySessions, setRetrySessions] = useState(0);
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedAgent = useMemo(() => agents.find((agent) => agent.id === selectedAgentId) ?? null, [agents, selectedAgentId]);
  const filteredAgents = useMemo(() => {
    const normalized = search.trim().toLowerCase();
    if (!normalized) return agents;
    return agents.filter((agent) => `${agent.name} ${agent.slug} ${agent.description ?? ""}`.toLowerCase().includes(normalized));
  }, [agents, search]);

  useEffect(() => {
    const urlQuery = searchParams.get("q") ?? "";
    if (urlQuery !== sessionSearch) setSessionSearch(urlQuery);
  }, [searchParams, sessionSearch]);

  useEffect(() => {
    let cancelled = false;
    async function loadAgents() {
      try {
        if (!workspace) {
          if (workspaceStatus !== "loading") setLoading(false);
          return;
        }
        if (cancelled) return;
        const items = await fetchAgents(workspace.id);
        if (cancelled) return;
        setAgents(items);
        const queryAgentId = searchParams.get("agent_id");
        const nextAgent = items.find((agent) => agent.id === queryAgentId) ?? items[0] ?? null;
        setSelectedAgentId(nextAgent?.id ?? "");
      } catch (reason: unknown) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Unable to load playground.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadAgents();
    return () => { cancelled = true; };
  }, [searchParams, workspace, workspaceStatus]);

  useEffect(() => {
    if (!selectedAgentId) {
      setSessions([]);
      setSelectedSessionId("");
      return;
    }
    let cancelled = false;
    setSessionsLoading(true);
    setError(null);
    const request = window.setTimeout(() => {
      void fetchSessionPage(selectedAgentId, { query: sessionSearch, sort: "last_activity" })
        .then((page) => {
          if (cancelled) return;
          setSessionsError(null);
          setSessions(page.data);
          setSessionCursor(page.pagination.next_cursor);
          setHasMoreSessions(page.pagination.has_more);
          const querySessionId = searchParams.get("session_id");
          setSelectedSessionId(page.data.find((session) => session.id === querySessionId)?.id ?? "");
        })
        .catch((reason: unknown) => { if (!cancelled) setSessionsError(reason instanceof Error ? reason.message : "Unable to load sessions."); })
        .finally(() => { if (!cancelled) setSessionsLoading(false); });
    }, 180);
    return () => { cancelled = true; window.clearTimeout(request); };
  }, [searchParams, selectedAgentId, sessionSearch, retrySessions]);

  function selectAgent(agentId: string) {
    setSelectedAgentId(agentId);
    setSelectedSessionId("");
    const params = new URLSearchParams(searchParams.toString());
    params.set("agent_id", agentId);
    params.delete("session_id");
    router.replace(`/playground?${params.toString()}`);
  }

  async function loadMoreSessions() {
    if (!selectedAgentId || !sessionCursor || sessionsLoading) return;
    setSessionsLoading(true);
    try {
      const page = await fetchSessionPage(selectedAgentId, { query: sessionSearch, cursor: sessionCursor, sort: "last_activity" });
      setSessions((current) => [...current, ...page.data]);
      setSessionCursor(page.pagination.next_cursor);
      setHasMoreSessions(page.pagination.has_more);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to load more sessions.");
    } finally {
      setSessionsLoading(false);
    }
  }

  function updateSessionSearch(value: string) {
    setSessionSearch(value);
    const params = new URLSearchParams(searchParams.toString());
    if (value.trim()) params.set("q", value.trim());
    else params.delete("q");
    router.replace(`/playground?${params.toString()}`, { scroll: false });
  }

  async function startNewSession() {
    if (!selectedAgent || selectedAgent.latest_version_number === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await createSession(selectedAgent.id);
      router.push(`/agents/${selectedAgent.id}/playground?session_id=${created.id}`);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to create session.");
    } finally {
      setBusy(false);
    }
  }

  async function renameSession(sessionId: string, title: string) {
    setError(null);
    try {
      const updated = await updateSession(sessionId, title);
      setSessions((current) => current.map((item) => item.id === updated.id ? updated : item));
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Unable to rename session.");
      throw reason;
    }
  }

  if (loading || workspaceStatus === "loading") return <AppShell><section className="panel agent-state"><LoaderCircle className="spin" size={18} aria-hidden="true" />Loading playground…</section></AppShell>;

  return (
    <AppShell>
      <PageHeader className="playground-launcher-header" title="Playground" description="Choose an agent, resume a persisted session, or start a fresh conversation." actions={<span className="playground-workspace-label"><span className="status-pulse" aria-hidden="true" />{workspace?.name ?? "No workspace"}</span>} />

      {error ? <div className="form-error playground-alert" role="alert"><CircleAlert size={15} aria-hidden="true" />{error}</div> : null}

      {!workspace && workspaceStatus === "error" ? <section className="form-error agent-alert" role="alert">Workspace information could not be loaded. Use the retry control in the application header.</section> : null}
      {!workspace && workspaceStatus === "ready" ? (
        <section className="panel agent-empty-state playground-empty"><Bot size={30} aria-hidden="true" /><h2>Create a workspace first</h2><p className="panel-copy">Agents and their sessions are isolated by workspace.</p><button className="button primary-button" type="button" onClick={() => router.push("/settings")}>Open settings</button></section>
      ) : agents.length === 0 ? (
        <section className="panel agent-empty-state playground-empty"><Sparkles size={30} aria-hidden="true" /><h2>No agents available</h2><p className="panel-copy">Create and publish an agent before opening a runtime session.</p><button className="button primary-button" type="button" onClick={() => router.push("/agents/new")}>Create agent</button></section>
      ) : (
        <section className="playground-launcher-layout">
          <section className="panel playground-picker-panel" aria-labelledby="agent-picker-title">
            <div className="panel-heading"><div><span className="panel-kicker">Agents</span><h2 id="agent-picker-title">Choose an agent</h2><p className="panel-copy">Only published versions can be executed.</p></div><Bot size={18} aria-hidden="true" /></div>
            <label className="playground-search"><Search size={15} aria-hidden="true" /><span className="sr-only">Search agents</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by name or slug…" /></label>
            <div className="playground-agent-list" role="listbox" aria-label="Agents">
              {filteredAgents.length === 0 ? <p className="playground-list-empty">No agents match your search.</p> : filteredAgents.map((agent) => <button className={agent.id === selectedAgentId ? "playground-agent-option selected" : "playground-agent-option"} type="button" role="option" aria-selected={agent.id === selectedAgentId} key={agent.id} onClick={() => selectAgent(agent.id)}><span className="agent-avatar"><Bot size={16} aria-hidden="true" /></span><span className="playground-agent-copy"><strong>{agent.name}</strong><small>{agent.description || agent.slug}</small></span><AgentAvailability agent={agent} /></button>)}
            </div>
          </section>

          <section className="panel playground-picker-panel session-picker-panel" aria-labelledby="session-picker-title">
            <div className="panel-heading"><div><span className="panel-kicker">Sessions</span><h2 id="session-picker-title">Your sessions</h2><p className="panel-copy">{selectedAgent ? `Recent conversations with ${selectedAgent.name}.` : "Select an agent to load its sessions."}</p></div>{selectedAgent && selectedAgent.latest_version_number > 0 ? <button className="button primary-button session-header-create-button" type="button" onClick={() => void startNewSession()} disabled={busy || sessionsLoading}><Plus size={14} aria-hidden="true" />{busy ? "Creating…" : "New session"}</button> : <Clock3 size={18} aria-hidden="true" />}</div>
            {selectedAgent ? <button type="button" className="playground-mobile-agent-trigger" onClick={() => setAgentPickerOpen(true)}><span className="agent-avatar"><Bot size={16} aria-hidden="true" /></span><span><small>Selected agent</small><strong>{selectedAgent.name}</strong></span><AgentAvailability agent={selectedAgent} /><ChevronRight size={16} aria-hidden="true" /></button> : null}
            <label className="playground-search session-search"><Search size={15} aria-hidden="true" /><span className="sr-only">Search sessions</span><input value={sessionSearch} onChange={(event) => updateSessionSearch(event.target.value)} placeholder="Search sessions or messages…" /></label>
            {!selectedAgent ? <div className="playground-picker-empty"><Bot size={24} aria-hidden="true" /><strong>Select an agent</strong><span>Its sessions will appear here.</span></div> : selectedAgent.latest_version_number === 0 ? <div className="playground-picker-empty"><CircleAlert size={24} aria-hidden="true" /><strong>Publish a version first</strong><span>This agent only has mutable draft state.</span><button className="text-button" type="button" onClick={() => router.push(`/agents/${selectedAgent.id}`)}>Open agent configuration →</button></div> : sessionsLoading && sessions.length === 0 ? <div className="playground-picker-empty" role="status"><LoaderCircle className="spin" size={20} aria-hidden="true" /><span>Loading sessions…</span></div> : sessionsError && sessions.length === 0 ? <div className="playground-picker-empty" role="alert"><CircleAlert size={22} aria-hidden="true" /><strong>Sessions unavailable</strong><span>{sessionsError}</span><button className="button secondary-button" type="button" onClick={() => setRetrySessions((current) => current + 1)}>Retry</button></div> : <div className="session-list" aria-label={`${selectedAgent.name} sessions`}>
              {sessions.length === 0 ? <div className="playground-picker-empty compact" role="status">{sessionSearch ? <><Search size={24} aria-hidden="true" /><strong>No matching sessions</strong><span>Try a different title or message phrase.</span></> : <><Clock3 size={24} aria-hidden="true" /><strong>No sessions yet</strong><span>Start a new conversation for this agent.</span><button className="button primary-button session-create-button" type="button" onClick={() => void startNewSession()} disabled={busy}><Plus size={15} aria-hidden="true" />{busy ? "Creating…" : "New session"}</button></>}</div> : <>{sessions.map((session) => <SessionItem key={session.id} session={session} selected={session.id === selectedSessionId} href={`/agents/${selectedAgent.id}/playground?session_id=${session.id}`} onRename={(title) => renameSession(session.id, title)} />)}{hasMoreSessions ? <button className="button subtle-button session-load-more" type="button" disabled={sessionsLoading} onClick={() => void loadMoreSessions()}>{sessionsLoading ? "Loading…" : "Load more sessions"}</button> : null}</>}
            </div>}
          </section>
        </section>
      )}
      <Dialog open={agentPickerOpen} onClose={() => setAgentPickerOpen(false)} labelledBy="mobile-agent-picker-title" closeOnBackdrop className="playground-agent-dialog">
        <section className="playground-agent-dialog-content"><header><h2 id="mobile-agent-picker-title">Choose an agent</h2><button className="icon-button" type="button" aria-label="Close agent picker" onClick={() => setAgentPickerOpen(false)}><X size={17} aria-hidden="true" /></button></header><label className="playground-search"><Search size={15} aria-hidden="true" /><span className="sr-only">Search agents</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search agents…" /></label><div className="playground-mobile-agent-list">{filteredAgents.map((agent) => <button className="playground-agent-option" type="button" key={agent.id} onClick={() => { selectAgent(agent.id); setAgentPickerOpen(false); }}><span className="agent-avatar"><Bot size={16} aria-hidden="true" /></span><span className="playground-agent-copy"><strong>{agent.name}</strong><small>{agent.description || agent.slug}</small></span><AgentAvailability agent={agent} /></button>)}</div></section>
      </Dialog>
    </AppShell>
  );
}

export default function PlaygroundLauncherPage() {
  return (
    <Suspense fallback={<AppShell><section className="panel agent-state"><LoaderCircle className="spin" size={18} aria-hidden="true" />Loading playground…</section></AppShell>}>
      <PlaygroundLauncherContent />
    </Suspense>
  );
}
