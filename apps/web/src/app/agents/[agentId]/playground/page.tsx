"use client";

import {
    ArrowLeft,
    ArrowDown,
    BookOpen,
    BrainCircuit,
    Bot,
    Check,
    ChevronDown,
    CircleAlert,
    Copy,
    Database,
    Download,
    FileText,
    GitBranch,
    LoaderCircle,
    Maximize2,
    Plus,
    Search as SearchIcon,
    Send,
    ShieldCheck,
    X,
} from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import ReactMarkdown, { type Components } from "react-markdown";
import { createPortal } from "react-dom";
import {
    Children,
    isValidElement,
    type ReactElement,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import remarkGfm from "remark-gfm";

import { AppShell, useSelectedWorkspace } from "../../../../components/app-shell";
import { ApprovalDecisionCard } from "../../../../components/approval-decision-card";
import { Dialog } from "../../../../components/dialog";
import { AttachmentControls, AttachmentStatus, MessageAttachments, usePlaygroundAttachments } from "../../../../components/playground-attachments";
import { PrimarySelect } from "../../../../components/primary-select";
import { PrimaryTextArea } from "../../../../components/primary-text-field";
import { fetchApprovals } from "../../../../lib/approvals";
import {
    cancelRun,
    createAsyncRun,
    createRunStream,
    createSession,
    fetchMessages,
    fetchRun,
    fetchRunChildren,
    fetchSessions,
    fetchRunTrace,
    fetchRunPlan,
    fetchRunArtifactContent,
    fetchRunArtifacts,
    fetchSessionTraces,
    fetchSessionPage,
    fetchSpan,
    fetchTraceSpans,
    type Message,
    type Citation,
    type ChildRun,
    type Run,
    type RunPlan,
    type RunArtifact,
    type Session,
    type Span,
    type RunTrace,
    RuntimeApiError,
    type TraceListItem,
} from "../../../../lib/runtime";
import {
    fetchAgent,
    fetchVersion,
    fetchVersions,
    type Agent,
    type AgentVersionSummary,
} from "../../../../lib/agents";
import { supabase } from "../../../../lib/supabase";

function dateLabel(value: string) {
    const date = new Date(value);
    const datePart = new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
    }).format(date);
    const timePart = new Intl.DateTimeFormat(undefined, {
        hour: "numeric",
        minute: "2-digit",
    }).format(date);
    return `${datePart} · ${timePart}`;
}

function fullDateTimeLabel(value: string) {
    return new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
    }).format(new Date(value));
}

function tokenLabel(value: number | undefined) {
    return value === undefined ? "—" : value.toLocaleString();
}

function costLabel(value: string | number | null | undefined) {
    if (value === null || value === undefined || value === "") return "Unknown";
    const amount = Number(value);
    if (!Number.isFinite(amount)) return "Unknown";
    if (amount === 0) return "$0.00 USD";
    if (Math.abs(amount) < 0.01) return "<$0.01 USD";
    return `${new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 4 }).format(amount)} USD`;
}

function deferredTextChunks(text: string) {
    return (text.match(/\S+\s*|\s+/gu) ?? [text]).flatMap((piece) => {
        const characters = Array.from(piece);
        if (characters.length <= 12) return [piece];
        const chunks: string[] = [];
        for (let index = 0; index < characters.length; index += 12) {
            chunks.push(characters.slice(index, index + 12).join(""));
        }
        return chunks;
    });
}

function StatusBadge({ status }: { status: string }) {
    const tone =
        status === "COMPLETED"
            ? "success"
            : status === "FAILED"
              ? "error"
              : status === "RUNNING"
                ? "info"
                : status === "SENDING"
                  ? "info"
                : "muted";
    return (
        <span className={`status-badge ${tone}`}>
            <span aria-hidden="true" />
            {status.replaceAll("_", " ")}
        </span>
    );
}

function textOf(message: Message) {
    return message.content?.text ?? "";
}

type ToolExecutionResult = {
    ok: boolean;
    output?: unknown;
    error?: { code?: string; message?: string };
};

type ToolCallRecord = {
    id: string;
    name: string;
    arguments: Record<string, unknown>;
    createdAt: string;
    result?: ToolExecutionResult;
};

type ConversationItem =
    | { kind: "message"; message: Message; tools: ToolCallRecord[] }
    | { kind: "tools"; tools: ToolCallRecord[] };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function parseToolResult(message: Message): ToolExecutionResult {
    const embedded = message.content.output;
    if (isRecord(embedded) && typeof embedded.ok === "boolean") {
        return embedded as ToolExecutionResult;
    }

    const text = textOf(message);
    try {
        const parsed: unknown = JSON.parse(text);
        if (isRecord(parsed) && typeof parsed.ok === "boolean")
            return parsed as ToolExecutionResult;
    } catch {
        // Older messages may contain a plain text tool result.
    }
    return { ok: true, output: text || undefined };
}

function groupConversation(messages: Message[]): ConversationItem[] {
    const items: ConversationItem[] = [];
    const pendingTools: ToolCallRecord[] = [];
    const callsById = new Map<string, ToolCallRecord>();

    for (const message of messages) {
        if (
            message.role === "ASSISTANT" &&
            message.content.type === "tool_calls"
        ) {
            for (const [index, call] of (
                message.content.tool_calls ?? []
            ).entries()) {
                const record: ToolCallRecord = {
                    id: call.id ?? message.id + "-tool-" + index,
                    name: call.name,
                    arguments: call.arguments,
                    createdAt: message.created_at,
                };
                pendingTools.push(record);
                callsById.set(record.id, record);
            }
            continue;
        }

        if (message.role === "TOOL") {
            const toolCallId =
                typeof message.content.tool_call_id === "string"
                    ? message.content.tool_call_id
                    : null;
            const existing = toolCallId ? callsById.get(toolCallId) : undefined;
            if (existing) {
                existing.result = parseToolResult(message);
            } else {
                pendingTools.push({
                    id: toolCallId ?? message.id,
                    name:
                        typeof message.content.name === "string"
                            ? message.content.name
                            : "tool",
                    arguments: {},
                    createdAt: message.created_at,
                    result: parseToolResult(message),
                });
            }
            continue;
        }

        if (message.role === "ASSISTANT" && message.content.type === "text") {
            items.push({
                kind: "message",
                message,
                tools: pendingTools.splice(0),
            });
            continue;
        }

        items.push({ kind: "message", message, tools: [] });
    }

    if (pendingTools.length > 0)
        items.push({ kind: "tools", tools: pendingTools });
    return items;
}

type MessageReloadPreservation = {
    optimisticMessage: Message;
    runId?: string | null;
};

type ChildAgentActivity = {
    id: string;
    alias: string;
    childAgentId: string | null;
    childAgentVersionId: string | null;
    childRunId: string | null;
    status: "RUNNING" | "COMPLETED" | "FAILED";
    durationMs: number | null;
    errorCode?: string | null;
};

function childActivityId(
    childAgentId: string | null | undefined,
    alias: string,
) {
    return `${childAgentId ?? "unknown"}:${alias}`;
}

function persistedChildActivity(
    child: ChildRun,
    childSpans: Span[],
    existing: ChildAgentActivity | undefined,
    index: number,
): ChildAgentActivity {
    const span =
        childSpans.find((candidate) => {
            const attributeRunId = candidate.attributes.child_run_id;
            const runId = candidate.output?.run_id;
            return (
                (typeof attributeRunId === "string" &&
                    attributeRunId === child.id) ||
                (typeof runId === "string" && runId === child.id)
            );
        }) ??
        (existing?.alias
            ? childSpans.find((candidate) => candidate.name === existing.alias)
            : undefined);
    const durationMs =
        child.started_at && child.completed_at
            ? Math.max(
                  0,
                  Math.round(
                      new Date(child.completed_at).getTime() -
                          new Date(child.started_at).getTime(),
                  ),
              )
            : existing?.durationMs ?? span?.duration_ms ?? null;
    return {
        id: child.id,
        alias: existing?.alias || span?.name || `Child agent ${index + 1}`,
        childAgentId: child.agent_id,
        childAgentVersionId: child.agent_version_id,
        childRunId: child.id,
        status:
            child.status === "COMPLETED"
                ? "COMPLETED"
                : child.status === "FAILED"
                  ? "FAILED"
                  : "RUNNING",
        durationMs,
        errorCode: child.error?.code ?? null,
    };
}

function mergeReloadedMessages(
    history: Message[],
    current: Message[],
    preservation?: MessageReloadPreservation,
): Message[] {
    if (!preservation) return history;

    const persistedPrompt = preservation.runId
        ? history.some(
              (message) =>
                  message.role === "USER" &&
                  message.run_id === preservation.runId,
          )
        : false;
    if (persistedPrompt) return history;

    const optimistic =
        current.find((message) => message.id === preservation.optimisticMessage.id) ??
        preservation.optimisticMessage;
    const merged = [...history, optimistic];
    return merged.sort((left, right) => {
        if (left.sequence_no !== right.sequence_no)
            return left.sequence_no - right.sequence_no;
        return left.created_at.localeCompare(right.created_at);
    });
}

function toolResultLabel(tool: ToolCallRecord) {
    if (!tool.result) return "Running";
    if (!tool.result.ok) return "Failed";
    if (
        isRecord(tool.result.output) &&
        Array.isArray(tool.result.output.results)
    ) {
        const count = tool.result.output.results.length;
        return count + (count === 1 ? " result" : " results");
    }
    return "Completed";
}

function toolResultError(tool: ToolCallRecord) {
    const error = tool.result?.error;
    return isRecord(error) && typeof error.message === "string"
        ? error.message
        : "Tool execution failed.";
}

function ToolActivityGroup({ tools }: { tools: ToolCallRecord[] }) {
    const groups = tools.reduce<
        Array<{ name: string; calls: ToolCallRecord[] }>
    >((accumulator, tool) => {
        const key = tool.name.toLowerCase();
        const group = accumulator.find(
            (item) => item.name.toLowerCase() === key,
        );
        if (group) group.calls.push(tool);
        else accumulator.push({ name: tool.name, calls: [tool] });
        return accumulator;
    }, []);

    return (
        <section className="inline-tool-activity" aria-label="Tool activity">
            <div className="inline-tool-activity-header">
                <SearchIcon size={13} aria-hidden="true" />
                <span>Tool activity</span>
                <span className="tool-activity-count">
                    {tools.length} {tools.length === 1 ? "call" : "calls"}
                </span>
            </div>
            <div className="tool-activity-groups">
                {groups.map((group) => {
                    const failedCount = group.calls.filter(
                        (call) => call.result && !call.result.ok,
                    ).length;
                    return (
                        <details
                            className="tool-activity-group"
                            key={group.name}
                        >
                            <summary>
                                <span className="tool-group-icon">
                                    <SearchIcon size={13} aria-hidden="true" />
                                </span>
                                <span className="tool-group-copy">
                                    <strong>{group.name}</strong>
                                    <small>
                                        {group.calls.length}{" "}
                                        {group.calls.length === 1
                                            ? "invocation"
                                            : "invocations"}
                                    </small>
                                </span>
                                <span
                                    className={
                                        "tool-group-status" +
                                        (failedCount > 0 ? " failed" : "")
                                    }
                                >
                                    {failedCount > 0
                                        ? failedCount + " failed"
                                        : "Completed"}
                                </span>
                                <ChevronDown
                                    className="tool-group-chevron"
                                    size={14}
                                    aria-hidden="true"
                                />
                            </summary>
                            <div className="tool-call-list">
                                {group.calls.map((tool, index) => {
                                    const query =
                                        typeof tool.arguments.query === "string"
                                            ? tool.arguments.query
                                            : JSON.stringify(tool.arguments);
                                    return (
                                        <div
                                            className="tool-call-entry"
                                            key={tool.id}
                                        >
                                            <div className="tool-call-meta">
                                                <span>Call {index + 1}</span>
                                                <code title={query}>
                                                    {query}
                                                </code>
                                                <span
                                                    className={
                                                        "tool-call-status" +
                                                        (tool.result &&
                                                        !tool.result.ok
                                                            ? " failed"
                                                            : "")
                                                    }
                                                >
                                                    {toolResultLabel(tool)}
                                                </span>
                                            </div>
                                            {tool.result && !tool.result.ok ? (
                                                <p className="tool-call-output error">
                                                    {toolResultError(tool)}
                                                </p>
                                            ) : null}
                                        </div>
                                    );
                                })}
                            </div>
                        </details>
                    );
                })}
            </div>
        </section>
    );
}

function CopyButton({
    text,
    label = "Copy message",
}: {
    text: string;
    label?: string;
}) {
    const [copied, setCopied] = useState(false);

    async function copy() {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
        } catch {
            setCopied(false);
        }
    }

    return (
        <button
            className="message-copy-button"
            type="button"
            onClick={() => void copy()}
            aria-label={copied ? `${label} copied` : label}
            title={copied ? "Copied" : label}
        >
            <span aria-hidden="true">
                {copied ? <Check size={13} /> : <Copy size={13} />}
            </span>
            <span className="sr-only">{copied ? "Copied" : "Copy"}</span>
        </button>
    );
}

const markdownComponents: Components = {
    a: ({ children, href }) => (
        <a href={href} target="_blank" rel="noreferrer">
            {children}
        </a>
    ),
    code: ({ children, className, ...props }) => (
        <code className={className || "markdown-inline-code"} {...props}>
            {children}
        </code>
    ),
    pre: ({ children }) => {
        const child = Children.toArray(children)[0];
        const codeElement = isValidElement(child)
            ? (child as ReactElement<{
                  children?: unknown;
                  className?: string;
              }>)
            : null;
        const language =
            codeElement?.props.className?.match(/language-(\w+)/)?.[1] ??
            "code";
        const code = String(codeElement?.props.children ?? "").replace(
            /\n$/,
            "",
        );
        return (
            <div className="markdown-code-block">
                <div className="markdown-code-toolbar">
                    <span>{language}</span>
                    <CopyButton text={code} label={`Copy ${language} block`} />
                </div>
                <pre tabIndex={0}>
                    <code className={codeElement?.props.className}>{code}</code>
                </pre>
            </div>
        );
    },
    table: ({ children }) => (
        <div
            className="workflow-output-table-scroll"
            role="region"
            aria-label="Scrollable response table"
            tabIndex={0}
        >
            <table>{children}</table>
        </div>
    ),
};

function MessageContent({ message }: { message: Message }) {
    const content = textOf(message);
    return (
        <div className="message-content">
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={markdownComponents}
            >
                {content}
            </ReactMarkdown>
        </div>
    );
}

function citationsOf(message: Message): Citation[] {
    const citations = message.content.citations;
    return Array.isArray(citations) ? (citations as Citation[]) : [];
}

function ResearchSourceCard({
    citation,
    runId,
}: {
    citation: Citation;
    runId: string | null;
}) {
    const [snapshot, setSnapshot] = useState("");
    const [nextOffset, setNextOffset] = useState(0);
    const [hasMore, setHasMore] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const loadSnapshot = async (append: boolean) => {
        if (!runId || !citation.artifact_id || loading) return;
        setLoading(true);
        setError(null);
        try {
            const result = await fetchRunArtifactContent(
                runId,
                citation.artifact_id,
                append ? nextOffset : 0,
            );
            setSnapshot((current) => append ? current + result.content : result.content);
            setNextOffset(result.next_offset ?? result.offset + result.content.length);
            setHasMore(result.has_more);
        } catch {
            setError("Could not load the stored source. Try again.");
        } finally {
            setLoading(false);
        }
    };

    return (
        <article className="source-card">
            <span className={`source-marker${citation.attachment_id ? " attachment-source-marker" : ""}`} aria-hidden="true">
                {citation.attachment_id ? <FileText size={14} /> : citation.marker}
            </span>
            <span className="source-card-content">
                <strong>
                    {citation.source_name}
                    {citation.page ? ` · p.${citation.page}` : ""}
                </strong>
                <small>{citation.excerpt}</small>
                {citation.attachment_id ? <small>Attached file</small> : null}
                {citation.score !== null && citation.score !== undefined ? (
                    <small>
                        Score {citation.score.toFixed(3)}
                        {citation.generation !== null && citation.generation !== undefined
                            ? ` · generation ${citation.generation}`
                            : ""}
                    </small>
                ) : null}
                {citation.source_url ? (
                    <a className="source-url" href={citation.source_url} target="_blank" rel="noreferrer">
                        Open original source
                    </a>
                ) : null}
                {citation.artifact_id && runId ? (
                    <div className="source-snapshot">
                        <button
                            type="button"
                            className="source-snapshot-button"
                            aria-expanded={snapshot.length > 0}
                            onClick={() => snapshot ? setSnapshot("") : void loadSnapshot(false)}
                            disabled={loading}
                        >
                            {loading ? "Loading source snapshot…" : snapshot ? "Hide inspected snapshot" : "Inspect stored snapshot"}
                        </button>
                        {error ? <p className="source-snapshot-error" role="alert">{error}</p> : null}
                        {snapshot ? (
                            <>
                                <pre tabIndex={0} className="source-snapshot-content">{snapshot}</pre>
                                {hasMore ? (
                                    <button
                                        type="button"
                                        className="source-snapshot-button"
                                        onClick={() => void loadSnapshot(true)}
                                        disabled={loading}
                                    >
                                        {loading ? "Loading…" : "Load next section"}
                                    </button>
                                ) : null}
                            </>
                        ) : null}
                    </div>
                ) : null}
            </span>
        </article>
    );
}

function SourcesPanel({ citations, runId }: { citations: Citation[]; runId: string | null }) {
    if (citations.length === 0) return null;
    return (
        <details className="sources-panel">
            <summary className="sources-panel-summary">
                <span className="sources-panel-title">
                    <BookOpen size={14} aria-hidden="true" />
                    <span>
                        <span className="panel-kicker">Grounded response</span>
                        <strong>Sources</strong>
                    </span>
                </span>
                <span className="sources-panel-meta">
                    <span className="status-badge info">
                        <span aria-hidden="true" />
                        {citations.length}
                    </span>
                    <span className="sources-panel-toggle sources-panel-toggle-closed">
                        Show sources
                    </span>
                    <span className="sources-panel-toggle sources-panel-toggle-open">
                        Hide sources
                    </span>
                    <ChevronDown
                        className="sources-panel-chevron"
                        size={15}
                        aria-hidden="true"
                    />
                </span>
            </summary>
            <div className="sources-list" aria-label="Retrieved sources">
                {citations.map((citation) => (
                    <ResearchSourceCard key={citation.marker} citation={citation} runId={runId} />
                ))}
            </div>
        </details>
    );
}

function RunArtifactsPanel({
    runId,
    refreshKey,
}: {
    runId: string | null;
    refreshKey: string;
}) {
    const [artifacts, setArtifacts] = useState<RunArtifact[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const [contents, setContents] = useState<Record<string, string>>({});
    const [nextOffsets, setNextOffsets] = useState<Record<string, number>>({});
    const [hasMore, setHasMore] = useState<Record<string, boolean>>({});
    const [contentLoading, setContentLoading] = useState<string | null>(null);
    const [downloadingId, setDownloadingId] = useState<string | null>(null);
    const [fullViewArtifact, setFullViewArtifact] = useState<RunArtifact | null>(null);
    const [fullViewContent, setFullViewContent] = useState<string | null>(null);
    const [fullViewLoading, setFullViewLoading] = useState(false);

    const fetchCompleteContent = async (artifactId: string) => {
        if (!runId) throw new Error("No run is selected.");
        const chunks: string[] = [];
        let offset = 0;
        let hasNext = true;
        while (hasNext) {
            const result = await fetchRunArtifactContent(runId, artifactId, offset, 16_000);
            chunks.push(result.content);
            hasNext = result.has_more;
            const nextOffset = result.next_offset ?? offset + result.content.length;
            if (nextOffset <= offset && hasNext) {
                throw new Error("Artifact content could not be read completely.");
            }
            offset = nextOffset;
        }
        return chunks.join("");
    };

    const openFullView = async (artifact: RunArtifact) => {
        setFullViewArtifact(artifact);
        setFullViewContent(null);
        setFullViewLoading(true);
        try {
            setFullViewContent(await fetchCompleteContent(artifact.id));
        } catch {
            setError("Could not load the complete artifact. Try again.");
            setFullViewArtifact(null);
        } finally {
            setFullViewLoading(false);
        }
    };

    const downloadArtifact = async (artifact: RunArtifact) => {
        if (downloadingId) return;
        setDownloadingId(artifact.id);
        setError(null);
        try {
            const content = await fetchCompleteContent(artifact.id);
            const mediaType = artifact.mime_type.split(";", 1)[0].trim().toLowerCase();
            const extension = mediaType === "text/markdown"
                ? ".md"
                : mediaType === "application/pdf"
                  ? ".pdf"
                  : mediaType === "text/html"
                    ? ".html"
                    : ".txt";
            const safeTitle = artifact.title
                .normalize("NFKD")
                .replace(/[\u0300-\u036f]/g, "")
                .replace(/[^a-zA-Z0-9._-]+/g, "-")
                .replace(/^[.-]+|[.-]+$/g, "") || "artifact";
            const filename = /\.(md|txt|html|pdf)$/i.test(safeTitle)
                ? safeTitle
                : `${safeTitle}${extension}`;
            const blob = new Blob([content], { type: artifact.mime_type || "text/plain" });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = filename;
            document.body.append(link);
            link.click();
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
        } catch {
            setError("Could not download this artifact. Try again.");
        } finally {
            setDownloadingId(null);
        }
    };

    const closeFullView = useCallback(() => setFullViewArtifact(null), []);

    useEffect(() => {
        let cancelled = false;
        setArtifacts([]);
        setContents({});
        setExpandedId(null);
        setError(null);
        if (!runId) return;
        setLoading(true);
        void fetchRunArtifacts(runId)
            .then((result) => {
                if (!cancelled) setArtifacts(result);
            })
            .catch(() => {
                if (!cancelled) setError("Could not load artifacts for this run.");
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => { cancelled = true; };
    }, [runId, refreshKey]);

    const loadContent = async (artifact: RunArtifact, append = false) => {
        if (!runId || contentLoading) return;
        setContentLoading(artifact.id);
        try {
            const result = await fetchRunArtifactContent(
                runId,
                artifact.id,
                append ? (nextOffsets[artifact.id] ?? 0) : 0,
                4_000,
            );
            setContents((current) => ({
                ...current,
                [artifact.id]: append
                    ? (current[artifact.id] ?? "") + result.content
                    : result.content,
            }));
            setNextOffsets((current) => ({
                ...current,
                [artifact.id]: result.next_offset ?? result.offset + result.content.length,
            }));
            setHasMore((current) => ({ ...current, [artifact.id]: result.has_more }));
        } catch {
            setError("Could not load artifact content. Try again.");
        } finally {
            setContentLoading(null);
        }
    };

    if (!runId) return null;
    return (
        <section className="run-artifacts-panel" aria-label="Run artifacts">
            <div className="panel-heading">
                <div>
                    <span className="panel-kicker">Research output</span>
                    <h2>Artifacts</h2>
                </div>
                <span className="session-trace-count">{artifacts.length}</span>
            </div>
            {loading ? <p className="panel-copy" role="status">Loading artifacts…</p> : null}
            {error ? <p className="run-artifacts-error" role="alert">{error}</p> : null}
            {!loading && !error && artifacts.length === 0 ? (
                <p className="panel-copy">No artifacts were saved for this run.</p>
            ) : null}
            <ul className="run-artifact-list">
                {artifacts.map((artifact) => {
                    const open = expandedId === artifact.id;
                    const content = contents[artifact.id];
                    const sourceUrl = artifact.metadata.source_url;
                    return (
                        <li className="run-artifact" key={artifact.id}>
                            <button
                                className="run-artifact-toggle"
                                type="button"
                                aria-expanded={open}
                                onClick={() => {
                                    if (open) {
                                        setExpandedId(null);
                                    } else {
                                        setExpandedId(artifact.id);
                                        if (content === undefined) void loadContent(artifact);
                                    }
                                }}
                            >
                                <FileText size={15} aria-hidden="true" />
                                <span>
                                    <strong>{artifact.title}</strong>
                                    <small>{artifact.artifact_type.replaceAll("_", " ")}</small>
                                </span>
                                <ChevronDown size={14} aria-hidden="true" />
                            </button>
                            {open ? (
                                <div className="run-artifact-detail">
                                    {typeof sourceUrl === "string" && sourceUrl ? (
                                        <a href={sourceUrl} target="_blank" rel="noreferrer">Open original source</a>
                                    ) : null}
                                    {content === undefined || contentLoading === artifact.id ? (
                                        <p className="panel-copy" role="status">Loading saved content…</p>
                                    ) : (
                                        <pre tabIndex={0}>{content}</pre>
                                    )}
                                    <div className="run-artifact-actions">
                                        <button className="button secondary-button" type="button" disabled={contentLoading === artifact.id} onClick={() => void openFullView(artifact)}>
                                            <Maximize2 size={14} aria-hidden="true" />Open full view
                                        </button>
                                        <button className="button secondary-button" type="button" disabled={downloadingId !== null} onClick={() => void downloadArtifact(artifact)}>
                                            <Download size={14} aria-hidden="true" />{downloadingId === artifact.id ? "Preparing…" : "Download"}
                                        </button>
                                    </div>
                                    {content !== undefined && hasMore[artifact.id] ? (
                                        <button
                                            className="source-snapshot-button"
                                            type="button"
                                            disabled={contentLoading !== null}
                                            onClick={() => void loadContent(artifact, true)}
                                        >
                                            {contentLoading === artifact.id ? "Loading…" : "Load next section"}
                                        </button>
                                    ) : null}
                                </div>
                            ) : null}
                        </li>
                    );
                })}
            </ul>
            {fullViewArtifact ? createPortal(
                <Dialog open onClose={closeFullView} closeOnBackdrop className="trace-modal-backdrop workflow-output-modal-backdrop artifact-full-view-backdrop" labelledBy={`artifact-full-view-${fullViewArtifact.id}`}>
                    <section className="workflow-output-modal artifact-full-view-modal">
                        <header className="workflow-output-modal-header">
                            <div><span className="eyebrow">Artifact · {fullViewArtifact.artifact_type.replaceAll("_", " ")}</span><h2 id={`artifact-full-view-${fullViewArtifact.id}`}>{fullViewArtifact.title}</h2></div>
                            <button className="icon-button" type="button" aria-label="Close artifact full view" onClick={closeFullView}><X size={17} aria-hidden="true" /></button>
                        </header>
                        <div className="workflow-output-modal-body">
                            {fullViewLoading ? <p className="panel-copy" role="status">Loading complete artifact…</p> : fullViewContent !== null ? fullViewArtifact.mime_type.includes("markdown") ? <article className="message-content workflow-output-expanded-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{fullViewContent}</ReactMarkdown></article> : <pre tabIndex={0} className="artifact-full-view-plain">{fullViewContent}</pre> : null}
                        </div>
                    </section>
                </Dialog>,
                document.body,
            ) : null}
        </section>
    );
}

function PlaygroundMessage({
    message,
    agentName,
    partial = false,
    tools = [],
    fallbackCitations = [],
    attachments = [],
}: {
    message: Message;
    agentName: string;
    partial?: boolean;
    tools?: ToolCallRecord[];
    fallbackCitations?: Citation[];
    attachments?: import("../../../../lib/attachments").Attachment[];
}) {
    const content = textOf(message);
    const [expandedOutputOpen, setExpandedOutputOpen] = useState(false);
    const canExpandOutput =
        message.role === "ASSISTANT" && content.length >= 1600;
    const closeExpandedOutput = useCallback(() => {
        setExpandedOutputOpen(false);
    }, []);

    if (message.role === "TOOL") return null;
    const usedExternalResearch = tools.some(
        (tool) => tool.name.trim().toLowerCase() === "web_search",
    );
    const messageCitations = citationsOf(message);
    const researchCitations = messageCitations.filter(
        (citation) => Boolean(citation.artifact_id || citation.attachment_id),
    );
    const citations =
        message.role !== "ASSISTANT"
            ? []
            : researchCitations.length > 0
              ? messageCitations
              : !usedExternalResearch
                ? messageCitations.length > 0
                    ? messageCitations
                    : fallbackCitations
                : [];
    return (
        <div
            className={`playground-message-wrap ${message.role.toLowerCase()}`}
        >
            <article
                className={`playground-message ${message.role.toLowerCase()}`}
            >
                <div className="message-meta">
                    <span>
                        {message.role === "USER"
                            ? "You"
                            : message.role === "ASSISTANT"
                              ? agentName
                              : message.role}
                    </span>
                    <time
                        dateTime={message.created_at}
                        aria-label={fullDateTimeLabel(message.created_at)}
                        title={fullDateTimeLabel(message.created_at)}
                    >
                        {dateLabel(message.created_at)}
                    </time>
                    {partial ? <span className="partial-response-label">Partial response</span> : null}
                </div>
                <MessageContent message={message} />
                {message.role === "USER" && Array.isArray(message.content.attachment_ids) ? (
                    <MessageAttachments sessionId={message.session_id} ids={message.content.attachment_ids.filter((id): id is string => typeof id === "string")} items={attachments} />
                ) : null}
            </article>
            {tools.length > 0 ? <ToolActivityGroup tools={tools} /> : null}
            <div className="message-actions">
                {canExpandOutput ? (
                    <button
                        className="message-copy-button message-expand-button"
                        type="button"
                        aria-label="Open full-screen response"
                        title="Open full-screen response"
                        onClick={() => setExpandedOutputOpen(true)}
                    >
                        <Maximize2 size={15} aria-hidden="true" />
                    </button>
                ) : null}
                <CopyButton text={content} />
            </div>
            {citations.length > 0 ? <SourcesPanel citations={citations} runId={message.run_id} /> : null}
            {expandedOutputOpen
                ? createPortal(
                      <Dialog open onClose={closeExpandedOutput} closeOnBackdrop className="trace-modal-backdrop workflow-output-modal-backdrop" labelledBy={`expanded-chat-output-${message.id}`}>
                          <section
                              className="workflow-output-modal"
                              aria-labelledby={`expanded-chat-output-${message.id}`}
                          >
                              <header className="workflow-output-modal-header">
                                  <div>
                                      <span className="eyebrow">
                                          Full-screen response
                                      </span>
                                      <h2 id={`expanded-chat-output-${message.id}`}>
                                          {agentName}
                                      </h2>
                                  </div>
                                  <button
                                      className="icon-button"
                                      type="button"
                                      aria-label="Close full-screen response"
                                      onClick={closeExpandedOutput}
                                  >
                                      <X size={17} aria-hidden="true" />
                                  </button>
                              </header>
                              <div className="workflow-output-modal-body">
                                  <article className="message-content workflow-output-expanded-markdown">
                                      <ReactMarkdown
                                          remarkPlugins={[remarkGfm]}
                                          components={markdownComponents}
                                      >
                                          {content}
                                      </ReactMarkdown>
                                  </article>
                              </div>
                          </section>
                      </Dialog>,
                      document.body,
                  )
                : null}
        </div>
    );
}

function TraceInspector({
    runId,
    onClose,
}: {
    runId: string;
    onClose: () => void;
}) {
    const [trace, setTrace] = useState<RunTrace | null>(null);
    const [spans, setSpans] = useState<Span[]>([]);
    const [selected, setSelected] = useState<Span | null>(null);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        let cancelled = false;
        void (async () => {
            try {
                const runTrace = await fetchRunTrace(runId);
                const items = await fetchTraceSpans(runTrace.trace.id);
                if (cancelled) return;
                setTrace(runTrace);
                setSpans(items);
                setSelected(items[0] ?? null);
            } catch (reason: unknown) {
                if (!cancelled)
                    setError(
                        reason instanceof Error
                            ? reason.message
                            : "Unable to load trace.",
                    );
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [runId]);

    async function selectSpan(span: Span) {
        setSelected(span);
        try {
            setSelected(await fetchSpan(span.id));
        } catch (reason: unknown) {
            setError(
                reason instanceof Error
                    ? reason.message
                    : "Unable to load span.",
            );
        }
    }

    const memoryItems =
        selected?.type === "MEMORY_RETRIEVAL" && selected.output
            ? Array.isArray(selected.output.items)
                ? selected.output.items.filter(
                      (item): item is Record<string, unknown> =>
                          typeof item === "object" && item !== null,
                  )
                : []
            : [];

    return (
        <Dialog open onClose={onClose} closeOnBackdrop className="trace-modal-backdrop" labelledBy="trace-title">
            <section
                className="trace-inspector"
                aria-labelledby="trace-title"
            >
                <header className="trace-inspector-header">
                    <div>
                        <span className="panel-kicker">Observability</span>
                        <h2 id="trace-title">Run trace</h2>
                        <p className="panel-copy">
                            Inspect the persisted execution timeline for{" "}
                            <code>{runId.slice(0, 8)}…</code>.
                        </p>
                    </div>
                    <button
                        className="icon-button"
                        type="button"
                        aria-label="Close trace inspector"
                        onClick={onClose}
                    >
                        <X size={17} aria-hidden="true" />
                    </button>
                </header>
                {error ? (
                    <div className="form-error" role="alert">
                        {error}
                    </div>
                ) : null}
                {!trace ? (
                    <div className="trace-loading">
                        <LoaderCircle
                            className="spin"
                            size={18}
                            aria-hidden="true"
                        />
                        Loading trace…
                    </div>
                ) : (
                    <div className="trace-split-view">
                        <div
                            className="trace-timeline"
                            aria-label="Trace spans"
                        >
                            <div className="trace-summary">
                                <StatusBadge status={trace.trace.status} />
                                <span>{spans.length} spans</span>
                            </div>
                            {spans.map((span) => (
                                <button
                                    className={
                                        selected?.id === span.id
                                            ? "trace-span selected"
                                            : "trace-span"
                                    }
                                    type="button"
                                    key={span.id}
                                    onClick={() => void selectSpan(span)}
                                >
                                    <span
                                        className={`trace-span-icon ${span.type.toLowerCase()}`}
                                        aria-hidden="true"
                                    >
                                        {span.type === "MODEL" ? (
                                            <Bot size={14} />
                                        ) : span.type === "CONTEXT_BUILD" ? (
                                            <FileText size={14} />
                                        ) : span.type === "TOOL" ? (
                                            <SearchIcon size={14} />
                                        ) : span.type === "RETRIEVAL" ? (
                                            <BookOpen size={14} />
                                        ) : span.type === "MEMORY_RETRIEVAL" ? (
                                            <BrainCircuit size={14} />
                                        ) : span.type === "GUARDRAIL" ? (
                                            <ShieldCheck size={14} />
                                        ) : (
                                            <GitBranch size={14} />
                                        )}
                                    </span>
                                    <span className="trace-span-copy">
                                        <strong>{span.name}</strong>
                                        <small>
                                            {span.type} ·{" "}
                                            {span.duration_ms ?? "—"} ms ·{" "}
                                            {tokenLabel(
                                                span.usage.total_tokens,
                                            )}{" "}
                                            tokens
                                        </small>
                                    </span>
                                    <StatusBadge status={span.status} />
                                </button>
                            ))}
                        </div>
                        <div className="trace-detail">
                            {selected ? (
                                <>
                                    <div className="trace-detail-heading">
                                        <div>
                                            <span className="panel-kicker">
                                                Span detail
                                            </span>
                                            <h3>{selected.name}</h3>
                                        </div>
                                        <StatusBadge status={selected.status} />
                                    </div>
                                    <div className="trace-detail-meta">
                                        <span>
                                            <small>Type</small>
                                            <b>{selected.type}</b>
                                        </span>
                                        <span>
                                            <small>Duration</small>
                                            <b>
                                                {selected.duration_ms ?? "—"} ms
                                            </b>
                                        </span>
                                        <span>
                                            <small>Started</small>
                                            <b>
                                                {dateLabel(selected.started_at)}
                                            </b>
                                        </span>
                                    </div>
                                    <section
                                        className="trace-usage-panel"
                                        aria-label="Token usage"
                                    >
                                        <div className="trace-usage-heading">
                                            <h4>Token usage</h4>
                                            {selected.usage
                                                .input_tokens_estimated ? (
                                                <span>Input estimated</span>
                                            ) : null}
                                        </div>
                                        <div className="trace-usage-grid">
                                            <span>
                                                <small>Input</small>
                                                <b>
                                                    {tokenLabel(
                                                        selected.usage
                                                            .input_tokens,
                                                    )}
                                                </b>
                                            </span>
                                            <span>
                                                <small>Output</small>
                                                <b>
                                                    {tokenLabel(
                                                        selected.usage
                                                            .output_tokens,
                                                    )}
                                                </b>
                                            </span>
                                            <span>
                                                <small>Total</small>
                                                <b>
                                                    {tokenLabel(
                                                        selected.usage
                                                            .total_tokens,
                                                    )}
                                                </b>
                                            </span>
                                            <span>
                                                <small>Cached input</small>
                                                <b>
                                                    {tokenLabel(
                                                        selected.usage
                                                            .cached_input_tokens,
                                                    )}
                                                </b>
                                            </span>
                                        </div>
                                    </section>
                                    {selected.type === "MEMORY_RETRIEVAL" ? (
                                        <section
                                            className="trace-memory-panel"
                                            aria-label="Memory retrieval details"
                                        >
                                            <div className="trace-usage-heading">
                                                <h4>Memory retrieval</h4>
                                                <span>
                                                    {memoryItems.length} result
                                                    {memoryItems.length === 1
                                                        ? ""
                                                        : "s"}
                                                </span>
                                            </div>
                                            <div className="trace-memory-meta">
                                                <span>
                                                    <small>Store</small>
                                                    <b>
                                                        {String(
                                                            selected.attributes
                                                                .memory_store_id ??
                                                                "—",
                                                        ).slice(0, 12)}
                                                        …
                                                    </b>
                                                </span>
                                                <span>
                                                    <small>State</small>
                                                    <b>
                                                        {selected.attributes
                                                            .degraded
                                                            ? "Degraded"
                                                            : "Available"}
                                                    </b>
                                                </span>
                                            </div>
                                            {memoryItems.length ? (
                                                <ul className="trace-memory-items">
                                                    {memoryItems.map((item, index) => (
                                                        <li
                                                            key={String(
                                                                item.item_id ??
                                                                    `memory-${index}`,
                                                            )}
                                                        >
                                                            <span>
                                                                {String(
                                                                    item.scope ??
                                                                        "memory",
                                                                )} · score {String(item.score ?? "—")}
                                                            </span>
                                                            <p>
                                                                {String(
                                                                    item.content ??
                                                                        "",
                                                                )}
                                                            </p>
                                                        </li>
                                                    ))}
                                                </ul>
                                            ) : (
                                                <p className="panel-copy">
                                                    No durable memories were
                                                    returned for this input.
                                                </p>
                                            )}
                                        </section>
                                    ) : null}
                                    <h4>Attributes</h4>
                                    <pre tabIndex={0}>
                                        {JSON.stringify(
                                            selected.attributes,
                                            null,
                                            2,
                                        )}
                                    </pre>
                                    {selected.input ? (
                                        <>
                                            <h4>Input</h4>
                                            <pre tabIndex={0}>
                                                {JSON.stringify(
                                                    selected.input,
                                                    null,
                                                    2,
                                                )}
                                            </pre>
                                        </>
                                    ) : null}
                                    {selected.output ? (
                                        <>
                                            <h4>Output</h4>
                                            <pre tabIndex={0}>
                                                {JSON.stringify(
                                                    selected.output,
                                                    null,
                                                    2,
                                                )}
                                            </pre>
                                        </>
                                    ) : null}
                                    {selected.error ? (
                                        <>
                                            <h4>Error</h4>
                                            <pre tabIndex={0}>
                                                {JSON.stringify(
                                                    selected.error,
                                                    null,
                                                    2,
                                                )}
                                            </pre>
                                        </>
                                    ) : null}
                                </>
                            ) : (
                                <div className="trace-empty">
                                    Select a span to inspect its payload.
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </section>
        </Dialog>
    );
}

export default function PlaygroundPage() {
    const params = useParams<{ agentId: string }>();
    const router = useRouter();
    const agentId = params.agentId;
    const workspace = useSelectedWorkspace();
    const [agent, setAgent] = useState<Agent | null>(null);
    const [versions, setVersions] = useState<AgentVersionSummary[]>([]);
    const [selectedVersionId, setSelectedVersionId] = useState("");
    const [selectedVersionSupportsDelegation, setSelectedVersionSupportsDelegation] =
        useState(false);
    const [sessions, setSessions] = useState<Session[]>([]);
    const [sessionId, setSessionId] = useState<string | null>(null);
    const attachmentState = usePlaygroundAttachments(sessionId);
    const [messages, setMessages] = useState<Message[]>([]);
    const [composer, setComposer] = useState("");
    const [lastRun, setLastRun] = useState<Run | null>(null);
    const [runPlan, setRunPlan] = useState<RunPlan | null>(null);
    const planInterrupted = Boolean(
        runPlan?.status === "ACTIVE" &&
        (lastRun?.status === "FAILED" || lastRun?.status === "CANCELLED"),
    );
    const [runDetailsView, setRunDetailsView] = useState<"overview" | "plan" | "artifacts">("overview");
    const [sessionTraces, setSessionTraces] = useState<TraceListItem[]>([]);
    const [tracesLoading, setTracesLoading] = useState(false);
    const [traceRunId, setTraceRunId] = useState<string | null>(null);
    const [status, setStatus] = useState<
        "READY" | "RUNNING" | "CANCELLING" | "WAITING_APPROVAL" | "COMPLETED" | "FAILED" | "CANCELLED"
    >("READY");
    const [streamingText, setStreamingText] = useState("");
    const [revealingDeferredResponse, setRevealingDeferredResponse] = useState(false);
    const [showJumpToLatest, setShowJumpToLatest] = useState(false);
    const [streamRunId, setStreamRunId] = useState<string | null>(null);
    const [toolActivity, setToolActivity] = useState<string | null>(null);
    const [approvalRequestId, setApprovalRequestId] = useState<string | null>(null);
    const [childActivities, setChildActivities] = useState<ChildAgentActivity[]>(
        [],
    );
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [ambiguousSubmission, setAmbiguousSubmission] = useState(false);
    const messageListRef = useRef<HTMLDivElement>(null);
    const composerRef = useRef<HTMLTextAreaElement>(null);
    const autoScrollMessagesRef = useRef(true);
    const abortControllerRef = useRef<AbortController | null>(null);
    const pollingRecoveredRunRef = useRef<string | null>(null);
    const pendingDeltaRef = useRef("");
    const deltaFrameRef = useRef<number | null>(null);
    const inspectorTriggerRef = useRef<HTMLButtonElement>(null);
    const inspectorRef = useRef<HTMLElement>(null);
    const inspectorWasOpenRef = useRef(false);
    const [inspectorOpen, setInspectorOpen] = useState(false);
    const [pendingNavigation, setPendingNavigation] = useState<string | null>(null);
    const [navigationBusy, setNavigationBusy] = useState(false);
    const [navigationError, setNavigationError] = useState<string | null>(null);
    const draftStorageKey = workspace
        ? `vf-playground-draft:${workspace.id}:${agentId}:${sessionId ?? "new"}`
        : null;

    useEffect(() => {
        if (!inspectorOpen) {
            if (inspectorWasOpenRef.current) inspectorTriggerRef.current?.focus({ preventScroll: true });
            inspectorWasOpenRef.current = false;
            return;
        }
        inspectorWasOpenRef.current = true;
        const dialog = inspectorRef.current;
        dialog?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                setInspectorOpen(false);
                return;
            }
            if (event.key !== "Tab" || !dialog) return;
            const items = Array.from(dialog.querySelectorAll<HTMLElement>("a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), h2[tabindex='-1'], [tabindex]:not([tabindex='-1'])"));
            if (!items.length) return;
            if (event.shiftKey && document.activeElement === items[0]) {
                event.preventDefault();
                items[items.length - 1].focus();
            } else if (!event.shiftKey && document.activeElement === items[items.length - 1]) {
                event.preventDefault();
                items[0].focus();
            }
        };
        document.addEventListener("keydown", handleKeyDown);
        return () => document.removeEventListener("keydown", handleKeyDown);
    }, [inspectorOpen]);

    useEffect(() => {
        const guardInternalNavigation = (event: MouseEvent) => {
            if (
                !streamRunId ||
                (status !== "RUNNING" && status !== "CANCELLING") ||
                lastRun?.execution_mode === "async"
            ) return;
            const target = event.target;
            if (!(target instanceof Element)) return;
            const link = target.closest<HTMLAnchorElement>("a[href]");
            if (!link || link.target === "_blank" || event.defaultPrevented) return;
            const destination = new URL(link.href, window.location.href);
            if (destination.origin !== window.location.origin) return;
            if (`${destination.pathname}${destination.search}${destination.hash}` === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
            event.preventDefault();
            event.stopPropagation();
            setNavigationError(null);
            setPendingNavigation(`${destination.pathname}${destination.search}${destination.hash}`);
        };
        document.addEventListener("click", guardInternalNavigation, true);
        return () => document.removeEventListener("click", guardInternalNavigation, true);
    }, [lastRun?.execution_mode, status, streamRunId]);

    useEffect(() => {
        if (!draftStorageKey) return;
        try {
            const saved = window.sessionStorage.getItem(draftStorageKey);
            if (saved) setComposer((current) => current || saved);
        } catch {
            // Storage can be unavailable in hardened browser contexts.
        }
    }, [draftStorageKey]);

    useEffect(() => {
        if (!supabase) return;
        const { data } = supabase.auth.onAuthStateChange((event) => {
            if (event !== "SIGNED_OUT") return;
            try {
                for (let index = window.sessionStorage.length - 1; index >= 0; index -= 1) {
                    const key = window.sessionStorage.key(index);
                    if (key?.startsWith("vf-playground-draft:")) window.sessionStorage.removeItem(key);
                }
            } catch {
                // Ignore unavailable tab storage.
            }
        });
        return () => data.subscription.unsubscribe();
    }, []);

    useEffect(() => {
        const viewport = window.visualViewport;
        const updateHeight = () => {
            const height = viewport?.height ?? window.innerHeight;
            document.documentElement.style.setProperty("--vf-playground-viewport-height", `${height}px`);
        };
        updateHeight();
        viewport?.addEventListener("resize", updateHeight);
        window.addEventListener("resize", updateHeight);
        return () => {
            viewport?.removeEventListener("resize", updateHeight);
            window.removeEventListener("resize", updateHeight);
            document.documentElement.style.removeProperty("--vf-playground-viewport-height");
        };
    }, []);

    const flushDelta = useCallback(() => {
        if (!pendingDeltaRef.current) return;
        const pending = pendingDeltaRef.current;
        pendingDeltaRef.current = "";
        setStreamingText((current) => current + pending);
    }, []);

    const queueDelta = useCallback(
        (delta: string) => {
            pendingDeltaRef.current += delta;
            if (deltaFrameRef.current !== null) return;
            deltaFrameRef.current = window.requestAnimationFrame(() => {
                deltaFrameRef.current = null;
                flushDelta();
            });
        },
        [flushDelta],
    );

    const revealDeferredDelta = useCallback(async (delta: string, signal: AbortSignal) => {
        const chunks = deferredTextChunks(delta);
        const reduceMotion = window.matchMedia(
            "(prefers-reduced-motion: reduce)",
        ).matches;
        if (reduceMotion) {
            if (!signal.aborted) setStreamingText((current) => current + delta);
            return;
        }
        for (const [index, chunk] of chunks.entries()) {
            if (signal.aborted) return;
            setStreamingText((current) => current + chunk);
            if (index < chunks.length - 1) {
                await new Promise<void>((resolve) => window.setTimeout(resolve, 30));
            }
        }
    }, []);

    useEffect(
        () => () => {
            abortControllerRef.current?.abort();
            if (deltaFrameRef.current !== null)
                window.cancelAnimationFrame(deltaFrameRef.current);
        },
        [],
    );

    const reloadMessages = useCallback(
        async (
            id: string,
            preservation?: MessageReloadPreservation,
        ): Promise<Message[]> => {
            const history = await fetchMessages(id);
            setMessages((current) =>
                mergeReloadedMessages(history, current, preservation),
            );
            return history;
        },
        [],
    );

    const restoreLatestRun = useCallback(async (history: Message[], requestedRunId?: string | null) => {
        const latestRunId = requestedRunId ?? [...history]
            .reverse()
            .find((message) => message.run_id)?.run_id;
        if (!latestRunId) {
            setLastRun(null);
            setStatus("READY");
            return;
        }

        try {
            const run = await fetchRun(latestRunId);
            setLastRun(run);
            setStatus(
                run.status === "COMPLETED"
                    ? "COMPLETED"
                    : run.status === "FAILED"
                      ? "FAILED"
                      : run.status === "CANCELLED"
                        ? "CANCELLED"
                      : run.status === "WAITING_APPROVAL"
                        ? "WAITING_APPROVAL"
                      : "RUNNING",
            );
            setError(run.status === "FAILED" ? run.error?.message ?? "The run failed. Try again." : null);
            if (
                run.execution_mode === "async" &&
                !["COMPLETED", "FAILED", "CANCELLED"].includes(run.status)
            ) {
                setStreamRunId(run.id);
            }
            if (run.execution_mode === "async") {
                try {
                    setRunPlan(await fetchRunPlan(run.id));
                } catch {
                    setRunPlan(null);
                }
            }
            const [children, spans] = await Promise.all([
                fetchRunChildren(run.id),
                fetchTraceSpans(run.trace_id),
            ]);
            const childSpans = spans.filter(
                (span) => span.type === "CHILD_AGENT" && span.run_id === run.id,
            );
            setChildActivities(
                children.map((child, index) =>
                    persistedChildActivity(child, childSpans, undefined, index),
                ),
            );
        } catch {
            // Keep the conversation usable if an old run is no longer available.
            setLastRun(null);
            setStatus("READY");
        }
    }, []);

    useEffect(() => {
        if (
            status !== "WAITING_APPROVAL" ||
            approvalRequestId ||
            !lastRun ||
            !agent
        ) {
            return;
        }
        let cancelled = false;
        void fetchApprovals(agent.workspace_id, undefined, undefined, {
            runId: lastRun.id,
        })
            .then((requests) => {
                if (cancelled) return;
                const request =
                    requests.find((item) => item.status === "PENDING") ??
                    requests[0];
                if (request) setApprovalRequestId(request.id);
            })
            .catch(() => {
                // The run remains visible while approval details reconnect.
            });
        return () => {
            cancelled = true;
        };
    }, [status, approvalRequestId, lastRun, agent]);

    const refreshSessionTraces = useCallback(async (id: string) => {
        setTracesLoading(true);
        try {
            setSessionTraces(await fetchSessionTraces(id));
        } catch (reason: unknown) {
            setError(
                reason instanceof Error
                    ? reason.message
                    : "Unable to load session traces.",
            );
        } finally {
            setTracesLoading(false);
        }
    }, []);

    useEffect(() => {
        const element = messageListRef.current;
        if (!element || !autoScrollMessagesRef.current) return;
        const reduceMotion = window.matchMedia(
            "(prefers-reduced-motion: reduce)",
        ).matches;
        element.scrollTo({
            top: element.scrollHeight,
            behavior: reduceMotion ? "auto" : "smooth",
        });
    }, [messages.length, busy, streamingText]);

    useEffect(() => {
        const field = composerRef.current;
        if (!field) return;
        field.style.height = "auto";
        field.style.height = `${Math.min(field.scrollHeight, 144)}px`;
    }, [composer]);

    const handleMessageListScroll = useCallback(() => {
        const element = messageListRef.current;
        if (!element) return;
        const distanceFromLatest =
            element.scrollHeight - element.scrollTop - element.clientHeight;
        const nearLatest = distanceFromLatest < 72;
        autoScrollMessagesRef.current = nearLatest;
        setShowJumpToLatest(!nearLatest);
    }, []);

    const jumpToLatest = useCallback(() => {
        const element = messageListRef.current;
        if (!element) return;
        autoScrollMessagesRef.current = true;
        setShowJumpToLatest(false);
        const reduceMotion = window.matchMedia(
            "(prefers-reduced-motion: reduce)",
        ).matches;
        element.scrollTo({
            top: element.scrollHeight,
            behavior: reduceMotion ? "auto" : "smooth",
        });
    }, []);

    useEffect(() => {
        if (!streamRunId || (status !== "RUNNING" && status !== "CANCELLING")) return;
        let cancelled = false;

        const syncPersistedRun = async () => {
            try {
                const [run, children] = await Promise.all([
                    fetchRun(streamRunId),
                    fetchRunChildren(streamRunId),
                ]);
                if (cancelled) return;

                if (run.execution_mode === "async" && run.status !== "FAILED" && run.status !== "COMPLETED" && run.status !== "CANCELLED") {
                    setLastRun(run);
                    setStatus(run.cancellation_requested_at ? "CANCELLING" : "RUNNING");
                    setToolActivity(run.status === "QUEUED"
                        ? "Queued for background execution…"
                        : run.cancellation_requested_at
                          ? "Stopping the run safely…"
                          : "Research is running in the background…");
                    try {
                        setRunPlan(await fetchRunPlan(run.id));
                    } catch {
                        // The plan is not available until the planner checkpoint commits.
                    }
                }
                const terminalRun =
                    run.status === "COMPLETED" || run.status === "FAILED" || run.status === "CANCELLED";
                if (terminalRun) {
                    setLastRun(run);
                    setToolActivity(null);
                    pollingRecoveredRunRef.current = run.id;
                    if (run.status === "COMPLETED") {
                        setStatus("COMPLETED");
                        setStreamingText("");
                    } else if (run.status === "CANCELLED") {
                        setStatus("CANCELLED");
                        setError(null);
                    } else {
                        setStatus("FAILED");
                        setError(
                            run.error?.message ??
                                "The run failed. Try again.",
                        );
                    }
                } else if (run.status === "WAITING_APPROVAL") {
                    setLastRun(run);
                    setStatus("WAITING_APPROVAL");
                    setToolActivity("Waiting for approval…");
                }

                if (children.length > 0) {
                    setChildActivities((current) => {
                        const merged = [...current];
                        children.forEach((child, index) => {
                            const existingIndex = merged.findIndex(
                                (activity) =>
                                    activity.childRunId === child.id ||
                                    (activity.childRunId === null &&
                                        activity.childAgentId === child.agent_id),
                            );
                            const existing =
                                existingIndex >= 0
                                    ? merged[existingIndex]
                                    : undefined;
                            const activity = persistedChildActivity(
                                child,
                                [],
                                existing,
                                index,
                            );
                            if (existingIndex >= 0) {
                                merged[existingIndex] = activity;
                            } else {
                                merged.push(activity);
                            }
                        });
                        return merged;
                    });
                }
                if (terminalRun) {
                    if (sessionId) {
                        void reloadMessages(sessionId);
                        void refreshSessionTraces(sessionId);
                        void fetchSessionPage(agentId, { sort: "last_activity" }).then((page) => setSessions(page.data)).catch(() => undefined);
                    }
                    if (run.execution_mode === "async") {
                        void fetchRunPlan(run.id)
                            .then(setRunPlan)
                            .catch(() => setRunPlan(null));
                    }
                    setBusy(false);
                    abortControllerRef.current?.abort();
                }
            } catch {
                // SSE remains the primary live channel. Polling is only a
                // best-effort recovery path when the stream is delayed.
            }
        };

        void syncPersistedRun();
        const interval = window.setInterval(() => {
            void syncPersistedRun();
        }, 1200);
        return () => {
            cancelled = true;
            window.clearInterval(interval);
        };
    }, [agentId, busy, status, streamRunId, reloadMessages, refreshSessionTraces, sessionId]);

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            try {
                const [agentData, versionData, sessionData] = await Promise.all(
                    [
                        fetchAgent(agentId),
                        fetchVersions(agentId),
                        fetchSessions(agentId),
                    ],
                );
                if (cancelled) return;
                setAgent(agentData);
                setVersions(versionData);
                setSelectedVersionId(versionData[0]?.id ?? "");
                setSessions(sessionData);
                const querySession = new URLSearchParams(
                    window.location.search,
                ).get("session_id");
                const selected =
                    sessionData.find((item) => item.id === querySession) ??
                    (querySession ? null : sessionData[0]) ??
                    null;
                if (selected) {
                    setSessionId(selected.id);
                    void refreshSessionTraces(selected.id);
                    const history = await reloadMessages(selected.id);
                    if (!cancelled) {
                        const requestedRunId = new URLSearchParams(
                            window.location.search,
                        ).get("run_id");
                        await restoreLatestRun(history, requestedRunId);
                    }
                }
            } catch (reason: unknown) {
                if (!cancelled)
                    setError(
                        reason instanceof Error
                            ? reason.message
                            : "Unable to load playground.",
                    );
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [agentId, refreshSessionTraces, reloadMessages, restoreLatestRun]);

    const selectedVersion = useMemo(
        () =>
            versions.find((version) => version.id === selectedVersionId) ??
            null,
        [versions, selectedVersionId],
    );

    useEffect(() => {
        if (!selectedVersionId) {
            setSelectedVersionSupportsDelegation(false);
            return;
        }

        let cancelled = false;
        setSelectedVersionSupportsDelegation(false);
        void fetchVersion(agentId, selectedVersionId)
            .then((version) => {
                if (!cancelled) {
                    setSelectedVersionSupportsDelegation(
                        (version.child_agent_bindings?.length ?? 0) > 0,
                    );
                }
            })
            .catch(() => {
                if (!cancelled) setSelectedVersionSupportsDelegation(false);
            });

        return () => {
            cancelled = true;
        };
    }, [agentId, selectedVersionId]);

    const conversationItems = useMemo(
        () => groupConversation(messages),
        [messages],
    );
    const hasTerminalRunWithoutDelegation =
        !busy &&
        lastRun !== null &&
        (lastRun.status === "COMPLETED" || lastRun.status === "FAILED" || lastRun.status === "CANCELLED") &&
        childActivities.length === 0;

    async function newSession() {
        setError(null);
        try {
            const created = await createSession(agentId);
            setSessions((items) => [created, ...items]);
            setSessionId(created.id);
            setMessages([]);
            setLastRun(null);
            setSessionTraces([]);
            setStatus("READY");
            setApprovalRequestId(null);
            setStreamingText("");
            setRevealingDeferredResponse(false);
            setStreamRunId(null);
            setChildActivities([]);
            router.replace(
                `/agents/${agentId}/playground?session_id=${created.id}`,
            );
        } catch (reason: unknown) {
            setError(
                reason instanceof Error
                    ? reason.message
                    : "Unable to create session.",
            );
        }
    }

    async function sendMessage() {
        const text = composer.trim();
        const attachmentIds = attachmentState.pending
            .filter((item) => item.status === "READY")
            .map((item) => item.id);
        if (
            !text ||
            !sessionId ||
            !selectedVersionId ||
            busy ||
            status === "RUNNING" ||
            status === "WAITING_APPROVAL" ||
            attachmentState.uploading > 0 ||
            attachmentState.failedUploads.length > 0 ||
            attachmentState.pending.some((item) => item.status !== "READY")
        )
            return;
        const optimisticMessage: Message = {
            id: `optimistic-${crypto.randomUUID()}`,
            session_id: sessionId,
            run_id: null,
            role: "USER",
            sequence_no: messages.length + 1,
            content: { type: "text", text, attachment_ids: attachmentIds },
            token_count: null,
            created_at: new Date().toISOString(),
        };
        try {
            if (draftStorageKey) window.sessionStorage.setItem(draftStorageKey, text);
        } catch {
            // Submission can continue when tab storage is unavailable.
        }
        setMessages((items) => [...items, optimisticMessage]);
        setBusy(true);
        setStatus("RUNNING");
        setError(null);
        setAmbiguousSubmission(false);
        setLastRun(null);
        setRunPlan(null);
        setApprovalRequestId(null);
        setStreamingText("");
        setRevealingDeferredResponse(false);
        setStreamRunId(null);
        setToolActivity(null);
        setChildActivities([]);
        pendingDeltaRef.current = "";
        const controller = new AbortController();
        abortControllerRef.current = controller;
        let activeRunId: string | null = null;
        try {
            let terminal: "COMPLETED" | "FAILED" | "CANCELLED" | null = null;
            let failureMessage: string | null = null;
            const versionConfig = await fetchVersion(agentId, selectedVersionId);
            if (versionConfig.runtime_config.execution_strategy === "PLAN_AND_EXECUTE") {
                setToolActivity("Planning tasks and assessing progress…");
                const run = await createAsyncRun(
                    agentId,
                    sessionId,
                    selectedVersionId,
                    text,
                    crypto.randomUUID(),
                    controller.signal,
                    attachmentIds,
                );
                void attachmentState.refresh(sessionId);
                activeRunId = run.id;
                try { if (draftStorageKey) window.sessionStorage.removeItem(draftStorageKey); } catch { /* optional recovery storage */ }
                setComposer("");
                setStreamRunId(run.id);
                setLastRun(run);
                setStatus(
                    run.status === "COMPLETED"
                        ? "COMPLETED"
                        : run.status === "FAILED"
                          ? "FAILED"
                          : "RUNNING",
                );
                router.replace(
                    `/agents/${agentId}/playground?session_id=${sessionId}&run_id=${run.id}`,
                    { scroll: false },
                );
                terminal = run.status === "COMPLETED" ? "COMPLETED" : run.status === "FAILED" ? "FAILED" : null;
                failureMessage = run.error?.message ?? null;
                setStreamingText(run.output?.text ?? "");
            } else {
            for await (const event of createRunStream(
                agentId,
                sessionId,
                selectedVersionId,
                text,
                controller.signal,
                attachmentIds,
            )) {
                if (event.event === "run.started") {
                    activeRunId = event.data.run_id;
                    try { if (draftStorageKey) window.sessionStorage.removeItem(draftStorageKey); } catch { /* optional recovery storage */ }
                    setComposer("");
                    setStreamRunId(activeRunId);
                    setStatus("RUNNING");
                    void attachmentState.refresh(sessionId);
                } else if (event.event === "retrieval.started") {
                    setToolActivity("Retrieving knowledge sources…");
                } else if (event.event === "retrieval.completed") {
                    setToolActivity(null);
                } else if (event.event === "retrieval.failed") {
                    setToolActivity(null);
                } else if (event.event === "memory.retrieved") {
                    setToolActivity(
                        event.data.degraded
                            ? "Memory unavailable; continuing without it…"
                            : event.data.memory_count
                              ? `Loaded ${event.data.memory_count} memory ${event.data.memory_count === 1 ? "item" : "items"}…`
                              : null,
                    );
                } else if (event.event === "guardrail.triggered") {
                    setToolActivity(
                        event.data.decision === "REDACT"
                            ? `Guardrail redacted ${event.data.hook.toLowerCase().replace("_", " ")} content.`
                            : event.data.decision === "REQUIRE_APPROVAL"
                              ? `Approval requested for ${event.data.hook.toLowerCase().replace("_", " ")} action.`
                              : `Guardrail blocked ${event.data.hook.toLowerCase().replace("_", " ")} content.`,
                    );
                } else if (event.event === "approval.required") {
                    setApprovalRequestId(event.data.approval_request_id);
                    setStatus("WAITING_APPROVAL");
                    setToolActivity("Waiting for approval…");
                } else if (event.event === "message.delta") {
                    if (event.data.deferred) {
                        setRevealingDeferredResponse(true);
                        await revealDeferredDelta(event.data.delta, controller.signal);
                    } else {
                        queueDelta(event.data.delta);
                    }
                } else if (event.event === "child_agent.started") {
                    const alias = event.data.tool?.trim() || "child agent";
                    const id = childActivityId(
                        event.data.child_agent_id,
                        alias,
                    );
                    setChildActivities((current) => [
                        ...current.filter((activity) => activity.id !== id),
                        {
                            id,
                            alias,
                            childAgentId: event.data.child_agent_id ?? null,
                            childAgentVersionId:
                                event.data.child_agent_version_id ?? null,
                            childRunId: null,
                            status: "RUNNING",
                            durationMs: null,
                        },
                    ]);
                    setToolActivity(`Delegating to ${alias}…`);
                } else if (
                    event.event === "child_agent.completed" ||
                    event.event === "child_agent.failed"
                ) {
                    const alias = event.data.tool?.trim() || "child agent";
                    const id = childActivityId(
                        event.data.child_agent_id,
                        alias,
                    );
                    setChildActivities((current) => {
                        const existing = current.find(
                            (activity) => activity.id === id,
                        );
                        return [
                            ...current.filter((activity) => activity.id !== id),
                            {
                                id,
                                alias,
                                childAgentId: event.data.child_agent_id ?? null,
                                childAgentVersionId:
                                    event.data.child_agent_version_id ??
                                    existing?.childAgentVersionId ??
                                    null,
                                childRunId:
                                    event.data.child_run_id ??
                                    existing?.childRunId ??
                                    null,
                                status:
                                    event.event === "child_agent.completed"
                                        ? "COMPLETED"
                                        : "FAILED",
                                durationMs: event.data.duration_ms ?? null,
                                errorCode: event.data.error_code,
                            },
                        ];
                    });
                    setToolActivity(
                        event.event === "child_agent.completed"
                            ? `${alias} completed`
                            : `${alias} failed`,
                    );
                } else if (event.event === "tool.started") {
                    const toolName = event.data.tool?.trim() || "tool";
                    setToolActivity(`Calling ${toolName}…`);
                } else if (
                    event.event === "tool.completed" ||
                    event.event === "tool.failed"
                ) {
                    setToolActivity(null);
                } else if (event.event === "run.completed") {
                    terminal = "COMPLETED";
                    break;
                } else if (event.event === "run.failed") {
                    terminal = event.data.error.code === "RUN_CANCELLED" ? "CANCELLED" : "FAILED";
                    failureMessage = terminal === "CANCELLED"
                        ? null
                        : event.data.error.code.startsWith("GUARDRAIL") || event.data.error.code.startsWith("TOOL_") && event.data.error.code.includes("GUARDRAIL")
                          ? `${event.data.error.message} Review the agent's Guardrails tab to adjust the next published version.`
                          : event.data.error.message;
                    break;
                }
            }
            }
            flushDelta();
            let resolvedStatus: "COMPLETED" | "FAILED" | "CANCELLED" | "WAITING_APPROVAL" | null = terminal;
            if (activeRunId) {
                const run = await fetchRun(activeRunId);
                setLastRun(run);
                if (versionConfig.runtime_config.execution_strategy === "PLAN_AND_EXECUTE") {
                    try {
                        setRunPlan(await fetchRunPlan(run.id));
                    } catch {
                        setRunPlan(null);
                    }
                }
                resolvedStatus =
                    run.status === "COMPLETED"
                        ? "COMPLETED"
                        : run.status === "FAILED"
                          ? "FAILED"
                          : run.status === "CANCELLED"
                            ? "CANCELLED"
                          : run.status === "WAITING_APPROVAL"
                            ? "WAITING_APPROVAL"
                          : terminal;
                setStatus(resolvedStatus ?? "RUNNING");
                failureMessage = failureMessage ?? run.error?.message ?? null;
                const [children, spans] = await Promise.all([
                    fetchRunChildren(run.id),
                    fetchTraceSpans(run.trace_id),
                ]);
                const childSpans = spans.filter(
                    (span) => span.type === "CHILD_AGENT" && span.run_id === run.id,
                );
                setChildActivities((current) =>
                    children.map((child, index) =>
                        persistedChildActivity(
                            child,
                            childSpans,
                            current.find(
                                (activity) =>
                                    activity.childRunId === child.id ||
                                    activity.childAgentId === child.agent_id,
                            ),
                            index,
                        ),
                    ),
                );
            }
            await reloadMessages(sessionId, {
                optimisticMessage,
                runId: activeRunId,
            });
            setRevealingDeferredResponse(false);
            await refreshSessionTraces(sessionId);
            void fetchSessionPage(agentId, { sort: "last_activity" }).then((page) => setSessions(page.data)).catch(() => undefined);
            // Keep any partial assistant text visible when the provider fails after
            // emitting deltas. A failed run should explain what happened without
            // making the user's response disappear behind tool activity.
            if (resolvedStatus === "COMPLETED") setStreamingText("");
            setToolActivity(null);
            if (resolvedStatus === "FAILED")
                setError(failureMessage ?? "The run failed. Try again.");
            else if (resolvedStatus === "CANCELLED") setError(null);
        } catch (reason: unknown) {
            if (
                activeRunId &&
                pollingRecoveredRunRef.current === activeRunId
            ) {
                pollingRecoveredRunRef.current = null;
                return;
            }
            setStatus("FAILED");
            setRevealingDeferredResponse(false);
            if (!activeRunId) setComposer(text);
            if (!activeRunId) setAmbiguousSubmission(true);
            // The live activity label is only meaningful while a run is active.
            // Clear it on request failures so a failed run cannot leave its
            // spinner visible beside the terminal error state.
            setToolActivity(null);
            try {
                await reloadMessages(sessionId, {
                    optimisticMessage,
                    runId: activeRunId,
                });
                await refreshSessionTraces(sessionId);
            } catch {
                // Keep the optimistic query visible if the history refresh also fails.
            }
            if (reason instanceof RuntimeApiError && reason.runId) {
                try { if (draftStorageKey) window.sessionStorage.removeItem(draftStorageKey); } catch { /* optional recovery storage */ }
                setComposer("");
                setAmbiguousSubmission(false);
                try {
                    setLastRun(await fetchRun(reason.runId));
                } catch {
                    setLastRun({
                        id: reason.runId,
                        trace_id: reason.traceId ?? "",
                        status: "FAILED",
                    } as Run);
                }
            }
            if (
                reason instanceof RuntimeApiError &&
                reason.code === "SESSION_RUN_IN_PROGRESS"
            ) {
                setMessages((current) =>
                    current.filter((message) => message.id !== optimisticMessage.id),
                );
                setStatus("RUNNING");
            }
            setError(
                reason instanceof RuntimeApiError &&
                    reason.code === "SESSION_RUN_IN_PROGRESS"
                    ? "This session is still running. Wait for it to finish or start a new session."
                    : !activeRunId && !(reason instanceof RuntimeApiError && reason.runId)
                    ? "We could not confirm whether this run started. Your draft is saved. Check the session before resubmitting."
                    : reason instanceof Error
                    ? reason.message
                    : "The run failed. Try again.",
            );
        } finally {
            abortControllerRef.current = null;
            setBusy(false);
        }
    }

    async function reconcileSubmission() {
        if (!sessionId || busy) return;
        setBusy(true);
        setError(null);
        try {
            const [history, traces] = await Promise.all([
                fetchMessages(sessionId),
                fetchSessionTraces(sessionId),
            ]);
            setMessages(history);
            setSessionTraces(traces);
            const runId = [...history].reverse().find((message) => message.run_id)?.run_id
                ?? traces.find((trace) => trace.run_id)?.run_id;
            if (runId) {
                try { if (draftStorageKey) window.sessionStorage.removeItem(draftStorageKey); } catch { /* optional recovery storage */ }
                setComposer("");
                setAmbiguousSubmission(false);
                await restoreLatestRun(history, runId);
                router.replace(`/agents/${agentId}/playground?session_id=${sessionId}&run_id=${runId}`, { scroll: false });
            } else {
                setStatus("READY");
                setAmbiguousSubmission(false);
            }
        } catch (reason: unknown) {
            setError(reason instanceof Error ? reason.message : "Unable to reconcile this session.");
        } finally {
            setBusy(false);
        }
    }

    async function stopAndLeave() {
        if (!pendingNavigation || !streamRunId || navigationBusy) return;
        setNavigationBusy(true);
        setNavigationError(null);
        setStatus("CANCELLING");
        setToolActivity("Stopping at a safe boundary before leaving…");
        try {
            await cancelRun(streamRunId);
            for (let attempt = 0; attempt < 40; attempt += 1) {
                const run = await fetchRun(streamRunId);
                setLastRun(run);
                if (run.status === "CANCELLED") {
                    setPendingNavigation(null);
                    router.push(pendingNavigation);
                    return;
                }
                if (run.status === "FAILED" || run.status === "COMPLETED") {
                    setStatus(run.status);
                    setPendingNavigation(null);
                    router.push(pendingNavigation);
                    return;
                }
                await new Promise((resolve) => window.setTimeout(resolve, 500));
            }
            setStatus("RUNNING");
            setNavigationError("The run has not reached a safe stop point yet. Stay here and try again shortly.");
        } catch (reason: unknown) {
            setStatus("RUNNING");
            setNavigationError(reason instanceof Error ? reason.message : "Unable to stop this run.");
        } finally {
            setToolActivity(null);
            setNavigationBusy(false);
        }
    }

    function requestNavigation(destination: string) {
        if (
            streamRunId &&
            (status === "RUNNING" || status === "CANCELLING") &&
            lastRun?.execution_mode !== "async"
        ) {
            setNavigationError(null);
            setPendingNavigation(destination);
        } else {
            router.push(destination);
        }
    }

    if (loading)
        return (
            <AppShell>
                <section className="panel agent-state">
                    <LoaderCircle
                        className="spin"
                        size={18}
                        aria-hidden="true"
                    />
                    Loading playground…
                </section>
            </AppShell>
        );
    if (!agent)
        return (
            <AppShell>
                <section className="panel agent-empty-state">
                    <CircleAlert size={28} aria-hidden="true" />
                    <h2>Playground unavailable</h2>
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
            <div className="playground-page">
                <header className="page-header playground-header">
                    <div>
                        <button
                            className="text-button"
                            type="button"
                            onClick={() => requestNavigation(`/agents/${agentId}`)}
                        >
                            <ArrowLeft size={14} aria-hidden="true" />
                            Back to agent
                        </button>
                        <p className="eyebrow agent-eyebrow">
                            VibesFactory / Runtime
                        </p>
                        <div className="playground-title">
                            <span className="agent-avatar large">
                                <Bot size={19} aria-hidden="true" />
                            </span>
                            <div>
                                <h1>{agent.name} playground</h1>
                                <p className="page-description">
                                    Run a published immutable version against a
                                    persisted session.
                                </p>
                            </div>
                        </div>
                    </div>
                    <div className="header-controls playground-controls">
                        <label className="playground-version-select">
                            <span>Agent version</span>
                            <PrimarySelect
                                value={selectedVersionId}
                                options={versions.map((version) => ({
                                    value: version.id,
                                    label: `v${version.version_number}`,
                                    secondary: version.change_note || version.id.slice(0, 8),
                                }))}
                                placeholder="Select published version"
                                ariaLabel="Agent version"
                                onChange={setSelectedVersionId}
                                disabled={busy || versions.length === 0}
                            />
                        </label>
                        <button
                            className="button secondary-button"
                            type="button"
                            onClick={() => void newSession()}
                            disabled={busy}
                        >
                            <Plus size={15} aria-hidden="true" />
                            New session
                        </button>
                    </div>
                </header>
                {error && lastRun?.status !== "FAILED" ? (
                    <div className="form-error playground-alert" role="alert">
                        <CircleAlert size={15} aria-hidden="true" />
                        {error}
                        {ambiguousSubmission ? <button className="button secondary-button" type="button" onClick={() => void reconcileSubmission()} disabled={busy}>{busy ? "Checking…" : "Check session before resubmitting"}</button> : null}
                        {lastRun?.id && lastRun.trace_id ? (
                            <button
                                className="text-button"
                                type="button"
                                onClick={() => setTraceRunId(lastRun.id)}
                            >
                                Open failed trace
                            </button>
                        ) : null}
                    </div>
                ) : null}
                {!selectedVersion ? (
                    <section className="panel agent-empty-state playground-empty">
                        <GitBranch size={28} aria-hidden="true" />
                        <h2>Publish a version to run this agent</h2>
                        <p className="panel-copy">
                            The playground never executes mutable draft state.
                            Publish an immutable version from the agent
                            configuration first.
                        </p>
                        <button
                            className="button primary-button"
                            type="button"
                            onClick={() => router.push(`/agents/${agentId}`)}
                        >
                            Open agent configuration
                        </button>
                    </section>
                ) : !sessionId ? (
                    <section className="panel agent-empty-state playground-empty">
                        <Database size={28} aria-hidden="true" />
                        <h2>Start a playground session</h2>
                        <p className="panel-copy">
                            Create a session to persist this conversation and
                            its runtime traces.
                        </p>
                        <button
                            className="button primary-button"
                            type="button"
                            onClick={() => void newSession()}
                        >
                            <Plus size={15} aria-hidden="true" />
                            New session
                        </button>
                    </section>
                ) : (
                    <section className="playground-layout">
                        <section className="panel playground-chat-panel">
                            <div className="playground-panel-heading">
                                <div>
                                    <span className="panel-kicker">
                                        Conversation
                                    </span>
                                    <h2>
                                        {sessions.find(
                                            (item) => item.id === sessionId,
                                        )?.title || "Playground session"}
                                    </h2>
                                    <p>
                                        <code>{sessionId.slice(0, 8)}…</code> ·{" "}
                                        {messages.length} messages · Published v{selectedVersion.version_number}
                                    </p>
                                </div>
                                <button ref={inspectorTriggerRef} className="button subtle-button playground-inspector-trigger" type="button" aria-expanded={inspectorOpen} aria-controls="playground-run-details" onClick={() => setInspectorOpen(true)}><GitBranch size={14} aria-hidden="true" />Run details</button>
                                <div className="run-status-area">
                                    <StatusBadge status={busy && !lastRun && !streamRunId ? "SENDING" : status} />
                                {lastRun?.execution_mode === "async" &&
                                (status === "RUNNING" || status === "CANCELLING") ? (
                                    <button
                                        className="button danger-button playground-stop-run-button"
                                        type="button"
                                        disabled={status === "CANCELLING"}
                                        onClick={() => {
                                            if (!lastRun) return;
                                            setStatus("CANCELLING");
                                            setToolActivity("Stopping the run safely…");
                                            void cancelRun(lastRun.id)
                                                .then((run) => {
                                                    setLastRun(run);
                                                    if (run.status === "CANCELLED") {
                                                        setStatus("CANCELLED");
                                                        setBusy(false);
                                                        setToolActivity(null);
                                                    }
                                                })
                                                .catch((reason: unknown) => {
                                                    setStatus("RUNNING");
                                                    setError(
                                                    reason instanceof Error
                                                            ? reason.message
                                                            : "Unable to cancel this run.",
                                                    );
                                                });
                                        }}
                                    >
                                        {status === "CANCELLING" ? "Stopping…" : "Stop run"}
                                    </button>
                                ) : null}
                                    <span
                                        className="sr-only"
                                        role="status"
                                        aria-live="polite"
                                        aria-atomic="true"
                                    >
                                        {busy || status === "RUNNING" || status === "CANCELLING"
                                            ? (toolActivity ??
                                              (revealingDeferredResponse
                                                  ? "Revealing verified response"
                                                  : streamingText
                                                  ? "Generating response"
                                                  : "Starting run"))
                                            : status === "COMPLETED"
                                              ? "Response complete"
                                              : status === "FAILED"
                                                ? "Response failed"
                                                : status === "WAITING_APPROVAL"
                                                  ? "Waiting for approval"
                                                : "Ready"}
                                    </span>
                                    {lastRun?.usage?.total_tokens ? (
                                        <span className="token-summary">
                                            {lastRun.usage.total_tokens.toLocaleString()}{" "}
                                            tokens
                                        </span>
                                    ) : null}
                                </div>
                            </div>
                            {approvalRequestId &&
                            (status === "WAITING_APPROVAL" || busy) ? (
                                <ApprovalDecisionCard
                                    approvalId={approvalRequestId}
                                    onResolved={() => {
                                        if (!lastRun) return;
                                        setStatus("RUNNING");
                                        setBusy(true);
                                        setStreamRunId(lastRun.id);
                                        setToolActivity("Decision recorded. Resuming run…");
                                    }}
                                />
                            ) : null}
                            <div
                                className="message-list"
                                ref={messageListRef}
                                role="region"
                                aria-label="Conversation messages"
                                onScroll={handleMessageListScroll}
                            >
                                {messages.length === 0 && !busy ? (
                                    <div className="message-empty">
                                        <Bot size={25} aria-hidden="true" />
                                        <strong>Ready when you are</strong>
                                        <span>
                                            Send a prompt to test version{" "}
                                            {selectedVersion.version_number}.
                                        </span>
                                    </div>
                                ) : (
                                    conversationItems.map((item, index) =>
                                        item.kind === "message" ? (
            <PlaygroundMessage
                                                key={item.message.id}
                                                message={item.message}
                                                agentName={agent.name}
                                                partial={lastRun?.status === "FAILED" && lastRun.id === item.message.run_id && item.message.role === "ASSISTANT"}
                                                tools={item.tools}
                                                fallbackCitations={
                                                    lastRun?.id ===
                                                    item.message.run_id
                                                        ? (lastRun.output
                                                              ?.citations ?? [])
                                                        : []
                                                }

                                                attachments={attachmentState.items}
                                            />
                                        ) : (
                                            <ToolActivityGroup
                                                key={"orphan-tools-" + index}
                                                tools={item.tools}
                                            />
                                        ),
                                    )
                                )}
                                {lastRun?.status === "FAILED" && lastRun.error ? (
                                    <section className="playground-failure-card" role="alert" aria-labelledby="playground-failure-title">
                                        <div className="playground-failure-heading"><CircleAlert size={17} aria-hidden="true" /><h3 id="playground-failure-title">Run failed</h3><StatusBadge status="FAILED" /></div>
                                        <p>{lastRun.error.message}</p>
                                        <div className="playground-failure-actions"><button className="button secondary-button" type="button" onClick={() => setComposer(lastRun.input.text)}>Edit and resubmit</button><button className="text-button" type="button" onClick={() => router.push(`/agents/${agentId}`)}>Review agent configuration</button>{lastRun.error.code.startsWith("GUARDRAIL") ? <button className="text-button" type="button" onClick={() => router.push("/guardrails")}>Review guardrails</button> : null}</div>
                                        <details className="playground-failure-diagnostics"><summary>Technical diagnostics</summary><dl><div><dt>Error code</dt><dd>{lastRun.error.code}</dd></div><div><dt>Run ID</dt><dd><code>{lastRun.id}</code></dd></div><div><dt>Trace ID</dt><dd><code>{lastRun.trace_id}</code></dd></div></dl></details>
                                    </section>
                                ) : null}
                                {toolActivity && (busy || status === "RUNNING" || status === "CANCELLING") ? (
                                    <div
                                        className="tool-runtime-panel tool-runtime-live"
                                        role="status"
                                    >
                                        <LoaderCircle
                                            className="spin"
                                            size={14}
                                            aria-hidden="true"
                                        />
                                        {toolActivity}
                                    </div>
                                ) : null}
                                {streamingText ? (
                                    <article
                                        className="playground-message assistant streaming-message"
                                        aria-label="Streaming assistant response"
                                        aria-live="off"
                                    >
                                        <div className="message-meta">
                                            <span>{agent.name}</span>
                                            <span>{status === "FAILED" ? "Partial response" : "Now"}</span>
                                        </div>
                                        <MessageContent
                                            message={{
                                                id: `streaming-${streamRunId ?? "pending"}`,
                                                session_id: sessionId,
                                                run_id: streamRunId,
                                                role: "ASSISTANT",
                                                sequence_no:
                                                    messages.length + 1,
                                                content: {
                                                    type: "text",
                                                    text: streamingText,
                                                },
                                                token_count: null,
                                                created_at:
                                                    new Date().toISOString(),
                                            }}
                                        />
                                    </article>
                                ) : null}
                                {showJumpToLatest ? <button className="button subtle-button playground-jump-to-latest" type="button" onClick={jumpToLatest}><ArrowDown size={14} aria-hidden="true" />Jump to latest</button> : null}
                                {(busy || status === "RUNNING" || status === "CANCELLING") && !streamingText && !toolActivity ? (
                                    <article className="playground-message assistant processing-message">
                                        <div className="message-meta">
                                            <span>{agent.name}</span>
                                            <span>Now</span>
                                        </div>
                                        <div className="processing-indicator">
                                            <LoaderCircle
                                                className="spin"
                                                size={15}
                                                aria-hidden="true"
                                            />
                                            <span>Agent is processing…</span>
                                        </div>
                                    </article>
                                ) : null}
                            </div>
                            <div className="composer-wrap">
                                <label htmlFor="playground-composer">
                                    Message
                                </label>
                                <AttachmentStatus
                                    disabled={busy || status === "RUNNING" || status === "WAITING_APPROVAL"}
                                    files={attachmentState}
                                />
                                <div
                                    className="composer-row"
                                    onDragOver={(event) => {
                                        if (!busy && status !== "RUNNING" && status !== "WAITING_APPROVAL" && Array.from(event.dataTransfer.types).includes("Files")) event.preventDefault();
                                    }}
                                    onDrop={(event) => {
                                        if (!Array.from(event.dataTransfer.types).includes("Files")) return;
                                        event.preventDefault();
                                        if (!busy && status !== "RUNNING" && status !== "WAITING_APPROVAL") void attachmentState.add(event.dataTransfer.files);
                                    }}
                                >
                                    <PrimaryTextArea
                                        ref={composerRef}
                                        className="composer-textarea"
                                        id="playground-composer"
                                        value={composer}
                                        onChange={(event) => {
                                            const value = event.target.value;
                                            setComposer(value);
                                            event.currentTarget.style.height = "auto";
                                            event.currentTarget.style.height = `${Math.min(event.currentTarget.scrollHeight, 144)}px`;
                                            try {
                                                if (draftStorageKey && value) window.sessionStorage.setItem(draftStorageKey, value);
                                                else if (draftStorageKey) window.sessionStorage.removeItem(draftStorageKey);
                                            } catch {
                                                // The composer remains usable without tab storage.
                                            }
                                        }}
                                        onKeyDown={(event) => {
                                            if (
                                                event.key === "Enter" &&
                                                !event.shiftKey
                                            ) {
                                                event.preventDefault();
                                                void sendMessage();
                                            }
                                        }}
                                        placeholder="Ask your agent something…"
                                        rows={2}
                                        disabled={
                                            busy ||
                                            status === "RUNNING" ||
                                            status === "WAITING_APPROVAL"
                                        }
                                    />
                                    <div className="composer-footer">
                                        <span className="field-helper">
                                            Enter to send · Shift + Enter for a new line
                                        </span>
                                        <div className="composer-actions">
                                            <AttachmentControls
                                                disabled={busy || status === "RUNNING" || status === "WAITING_APPROVAL"}
                                                files={attachmentState}
                                            />
                                            <button
                                                className="button primary-button send-button"
                                                type="button"
                                                onClick={() => void sendMessage()}
                                                disabled={
                                                    busy ||
                                                    status === "RUNNING" ||
                                                    status === "WAITING_APPROVAL" ||
                                                    attachmentState.uploading > 0 ||
                                                    attachmentState.failedUploads.length > 0 ||
                                                    attachmentState.pending.some((item) => item.status !== "READY") ||
                                                    !composer.trim()
                                                }
                                                aria-label={
                                                    busy
                                                        ? "Sending message"
                                                        : "Send message"
                                                }
                                            >
                                            {busy ? (
                                                <LoaderCircle
                                                    className="spin"
                                                    size={16}
                                                    aria-hidden="true"
                                                />
                                            ) : (
                                                <Send
                                                    size={16}
                                                    aria-hidden="true"
                                                />
                                            )}
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </section>
                        {inspectorOpen ? <button className="run-details-scrim" type="button" aria-label="Close run details" onClick={() => setInspectorOpen(false)} /> : null}
                        <aside id="playground-run-details" ref={inspectorRef} className={`playground-side-column${inspectorOpen ? " inspector-open" : ""}`} aria-label="Run details" role={inspectorOpen ? "dialog" : undefined} aria-modal={inspectorOpen ? true : undefined}>
                            <section className="panel run-details-panel" aria-label="Run details">
                                <header className="run-details-header">
                                    <div className="run-details-title">
                                        <div>
                                            <span className="panel-kicker">Run details</span>
                                            <h2 tabIndex={-1}>{lastRun ? "Execution inspector" : "Playground overview"}</h2>
                                        </div>
                                        {lastRun ? <StatusBadge status={lastRun.result_status === "PARTIAL" ? "PARTIAL" : lastRun.status} /> : null}
                                        <button className="icon-button run-details-close" type="button" aria-label="Close run details" onClick={() => setInspectorOpen(false)}><X size={16} aria-hidden="true" /></button>
                                    </div>
                                    <dl className="run-details-summary">
                                        <div><dt>Version</dt><dd>v{selectedVersion.version_number}</dd></div>
                                        <div><dt>Usage</dt><dd>{lastRun?.usage?.total_tokens?.toLocaleString() ?? "—"} tokens</dd></div>
                                        <div><dt>Cost</dt><dd>{costLabel(lastRun?.estimated_cost)}</dd></div>
                                    </dl>
                                    <div className="run-details-nav" role="group" aria-label="Run detail views" style={{ gridTemplateColumns: `repeat(${1 + (lastRun ? 1 : 0) + (lastRun?.execution_mode === "async" ? 1 : 0)}, minmax(0, 1fr))` }}>
                                        <button type="button" aria-pressed={runDetailsView === "overview"} className={runDetailsView === "overview" ? "active" : ""} onClick={() => setRunDetailsView("overview")}>Overview <span>{sessionTraces.length}</span></button>
                                        {lastRun?.execution_mode === "async" ? <button type="button" aria-pressed={runDetailsView === "plan"} className={runDetailsView === "plan" ? "active" : ""} onClick={() => setRunDetailsView("plan")}>Plan{runPlan ? <span>{runPlan.tasks.filter((task) => task.status === "COMPLETED").length}/{runPlan.tasks.length}</span> : null}</button> : null}
                                        {lastRun ? <button type="button" aria-pressed={runDetailsView === "artifacts"} className={runDetailsView === "artifacts" ? "active" : ""} onClick={() => setRunDetailsView("artifacts")}>Artifacts</button> : null}
                                    </div>
                                </header>
                                <div className="run-details-content">
                                    {runDetailsView === "overview" ? (
                                        <div className="run-details-overview">
                                            <dl className="run-details-extra">
                                                <div><dt>Version ID</dt><dd title={selectedVersion.id}>{selectedVersion.id.slice(0, 8)}…</dd></div>
                                                <div><dt>Session</dt><dd title={sessionId}>{sessionId.slice(0, 8)}…</dd></div>
                                                <div><dt>Child runs</dt><dd>{lastRun?.usage?.child_runs ?? "—"}</dd></div>
                                            </dl>
                            <section
                                className="recent-run-panel"
                                aria-busy={tracesLoading}
                            >
                                <div className="panel-heading">
                                    <div>
                                        <span className="panel-kicker">
                                            Observability
                                        </span>
                                        <h2>Session runs</h2>
                                        <p className="panel-copy">
                                            Trace and span history for this
                                            session.
                                        </p>
                                    </div>
                                    <span className="session-trace-count">
                                        {sessionTraces.length}
                                    </span>
                                </div>
                                {selectedVersionSupportsDelegation ? (
                                    <section
                                        className="child-agent-activity"
                                        aria-label="Child-agent activity"
                                        aria-live="polite"
                                    >
                                        <div className="child-agent-activity-heading">
                                            <div>
                                                <span className="panel-kicker">
                                                    Delegation
                                                </span>
                                                <h3>Child-agent activity</h3>
                                            </div>
                                            {childActivities.some(
                                                (activity) =>
                                                    activity.status === "RUNNING",
                                            ) ? (
                                                <span className="status-badge info">
                                                    <span aria-hidden="true" />
                                                    Running
                                                </span>
                                            ) : hasTerminalRunWithoutDelegation ? (
                                                <span className="status-badge muted">
                                                    <span aria-hidden="true" />
                                                    Not invoked
                                                </span>
                                            ) : busy ? (
                                                <span className="status-badge info">
                                                    <span aria-hidden="true" />
                                                    Evaluating
                                                </span>
                                            ) : null}
                                        </div>
                                        {childActivities.length > 0 ? (
                                            <div className="child-agent-activity-list">
                                                {childActivities.map((activity) => (
                                                    <article
                                                        className={`child-agent-activity-item ${activity.status.toLowerCase()}`}
                                                        key={activity.id}
                                                    >
                                                        <div className="child-agent-activity-icon">
                                                            {activity.status ===
                                                            "RUNNING" ? (
                                                                <LoaderCircle
                                                                    className="spin"
                                                                    size={14}
                                                                    aria-hidden="true"
                                                                />
                                                            ) : activity.status ===
                                                              "COMPLETED" ? (
                                                                <Check
                                                                    size={14}
                                                                    aria-hidden="true"
                                                                />
                                                            ) : (
                                                                <CircleAlert
                                                                    size={14}
                                                                    aria-hidden="true"
                                                                />
                                                            )}
                                                        </div>
                                                        <div className="child-agent-activity-copy">
                                                            <strong>{activity.alias}</strong>
                                                            <span>
                                                                {activity.status ===
                                                                "RUNNING"
                                                                    ? "Executing child agent…"
                                                                    : activity.status ===
                                                                        "COMPLETED"
                                                                      ? "Child response received"
                                                                      : `Failed${activity.errorCode ? ` · ${activity.errorCode}` : ""}`}
                                                            </span>
                                                            {activity.childRunId ? (
                                                                <code>
                                                                    run {activity.childRunId.slice(0, 8)}…
                                                                </code>
                                                            ) : null}
                                                        </div>
                                                        {activity.durationMs !== null ? (
                                                            <time>
                                                                {activity.durationMs} ms
                                                            </time>
                                                        ) : null}
                                                    </article>
                                                ))}
                                            </div>
                                        ) : busy ? (
                                            <div className="child-agent-activity-waiting">
                                                <LoaderCircle
                                                    className="spin"
                                                    size={14}
                                                    aria-hidden="true"
                                                />
                                                Supervisor is evaluating the request; no child agent has been called yet…
                                            </div>
                                        ) : (
                                            <div className="child-agent-activity-waiting no-delegation">
                                                <CircleAlert
                                                    size={14}
                                                    aria-hidden="true"
                                                />
                                                No child agent was invoked in this run. Try a concrete task such as “Ask researcher for three factual considerations and analyst for the main tradeoffs.”
                                            </div>
                                        )}
                                    </section>
                                ) : null}
                                {tracesLoading ? (
                                    <div
                                        className="session-trace-loading"
                                        role="status"
                                    >
                                        <LoaderCircle
                                            className="spin"
                                            size={15}
                                            aria-hidden="true"
                                        />
                                        Loading executions…
                                    </div>
                                ) : sessionTraces.length > 0 ? (
                                    <div className="session-trace-list">
                                        {sessionTraces.map((trace) => (
                                            <article
                                                className={
                                                    "session-trace-item" +
                                                    (trace.run_id ===
                                                    lastRun?.id
                                                        ? " current"
                                                        : "")
                                                }
                                                key={trace.run_id ?? trace.id}
                                            >
                                                <div className="session-trace-item-heading">
                                                    <StatusBadge
                                                        status={trace.status}
                                                    />
                                                    <code>
                                                        {trace.run_id
                                                            ? `${trace.run_id.slice(0, 12)}…`
                                                            : "Trace-only"}
                                                    </code>
                                                </div>
                                                <div className="session-trace-item-meta">
                                                    <span>
                                                        {dateLabel(
                                                            trace.started_at,
                                                        )}
                                                    </span>
                                                    {trace.duration_ms !==
                                                    null ? (
                                                        <span>
                                                            {trace.duration_ms}{" "}
                                                            ms
                                                        </span>
                                                    ) : null}
                                                </div>
                                                {trace.input_text ? (
                                                    <p title={trace.input_text}>
                                                        {trace.input_text}
                                                    </p>
                                                ) : null}
                                                {trace.run_id ? (
                                                    <button
                                                        className="button secondary-button full-button"
                                                        type="button"
                                                        onClick={() =>
                                                            setTraceRunId(
                                                                trace.run_id,
                                                            )
                                                        }
                                                    >
                                                        <GitBranch
                                                            size={15}
                                                            aria-hidden="true"
                                                        />
                                                        Inspect trace & spans
                                                    </button>
                                                ) : (
                                                    <span className="trace-no-session">
                                                        No root run
                                                    </span>
                                                )}
                                            </article>
                                        ))}
                                    </div>
                                ) : (
                                    <p className="panel-copy">
                                        Your first run will appear here with its
                                        trace and spans.
                                    </p>
                                )}
                            </section>
                                        </div>
                                    ) : null}
                                    {runDetailsView === "plan" ? (
                                    runPlan ? (
                                <section className="planned-run-panel" aria-label="Execution plan">
                                    <div className="panel-heading">
                                        <div>
                                            <span className="panel-kicker">Plan &amp; Execute</span>
                                            <h2>Task progress</h2>
                                        </div>
                                        <StatusBadge status={planInterrupted ? "INTERRUPTED" : runPlan.status} />
                                    </div>
                                    {planInterrupted ? (
                                        <p className="panel-copy" role="status">
                                            This plan was interrupted when its parent run {lastRun?.status === "CANCELLED" ? "was cancelled" : "failed"}. Historical plan and task records have not been changed.
                                        </p>
                                    ) : null}
                                    <p className="panel-copy">
                                        {runPlan.tasks.filter((task) => task.status === "COMPLETED").length} of {runPlan.tasks.length} tasks completed
                                        {runPlan.replan_count ? ` · ${runPlan.replan_count} replans` : ""}
                                    </p>
                                    <ol className="planned-task-list">
                                        {runPlan.tasks.map((task) => (
                                            <li key={task.id} className={`planned-task ${task.status.toLowerCase()}`}>
                                                <span className="planned-task-status">
                                                    {planInterrupted && task.status === "RUNNING"
                                                        ? "INTERRUPTED"
                                                        : planInterrupted && task.status === "PENDING"
                                                          ? "NOT STARTED"
                                                          : task.status.replaceAll("_", " ")}
                                                </span>
                                                <strong>{task.description}</strong>
                                                {task.result?.summary ? (
                                                    <small className="planned-task-output">
                                                        {task.result.summary}
                                                    </small>
                                                ) : null}
                                            </li>
                                        ))}
                                    </ol>
                                </section>
                                    ) : <p className="panel-copy">Plan details will appear when a run starts.</p>
                                    ) : null}
                                    {runDetailsView === "artifacts" ? (
                                        lastRun ? <RunArtifactsPanel
                                runId={lastRun?.id ?? null}
                                refreshKey={`${lastRun?.status ?? "none"}:${lastRun?.completed_at ?? ""}`}
                            /> : <p className="panel-copy">Artifacts will appear here after a run produces saved research output.</p>
                                    ) : null}
                                </div>
                            </section>
                        </aside>
                    </section>
                )}
                {traceRunId ? (
                    <TraceInspector
                        runId={traceRunId}
                        onClose={() => setTraceRunId(null)}
                    />
                ) : null}
                <Dialog open={pendingNavigation !== null} onClose={() => { if (!navigationBusy) setPendingNavigation(null); }} labelledBy="active-run-navigation-title" closeOnBackdrop dismissDisabled={navigationBusy} className="active-run-navigation-dialog">
                    <section className="active-run-navigation-content"><h2 id="active-run-navigation-title">This run is still active</h2><p className="panel-copy">Stay in the Playground, or stop the run and leave after the server confirms it has reached a safe boundary.</p>{navigationError ? <p className="form-error" role="alert">{navigationError}</p> : null}<div className="active-run-navigation-actions"><button className="button secondary-button" type="button" onClick={() => setPendingNavigation(null)} disabled={navigationBusy}>Stay</button><button className="button danger-button" type="button" onClick={() => void stopAndLeave()} disabled={navigationBusy}>{navigationBusy ? "Stopping…" : "Stop and leave"}</button></div></section>
                </Dialog>
            </div>
        </AppShell>
    );
}
