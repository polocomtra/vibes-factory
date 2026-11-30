"use client";

import { PrimarySelectCompat } from "../../components/primary-select";

import {
    Bot,
    CalendarDays,
    Check,
    CircleAlert,
    Grid2X2,
    List,
    LoaderCircle,
    RotateCcw,
    Search,
    SlidersHorizontal,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";

import { AppShell } from "../../components/app-shell";
import { PaginationControls } from "../../components/pagination-controls";
import { PageHeader } from "../../components/primary-ui";
import { apiFetch } from "../../lib/api";
import { fetchTraces, type TraceListItem } from "../../lib/runtime";

type LayoutMode = "grid" | "list";
type TimeRange = "all" | "24h" | "7d" | "30d";
type TraceSessionItem = Omit<TraceListItem, "input_text"> & {
    first_user_message: string | null;
    latest_user_message: string | null;
    trace_count: number;
};

function dateLabel(value: string) {
    return new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
    }).format(new Date(value));
}

function durationLabel(value: number | null) {
    if (value === null) return "—";
    if (value < 1000) return `${value} ms`;
    return `${(value / 1000).toFixed(1)} s`;
}

function shortId(value: string | null, length: number) {
    return value ? `${value.slice(0, length)}…` : "—";
}

function traceSubject(trace: TraceSessionItem) {
    return trace.agent_name || "Workflow execution";
}

function traceRunLabel(trace: TraceSessionItem) {
    if (trace.run_id) return `Run ${shortId(trace.run_id, 10)}`;
    if (trace.workflow_run_id)
        return `Workflow run ${shortId(trace.workflow_run_id, 10)}`;
    return `Trace ${shortId(trace.id, 10)}`;
}

function statusTone(status: TraceListItem["status"]) {
    return status === "COMPLETED"
        ? "success"
        : status === "FAILED"
          ? "error"
          : "info";
}

function TraceStatus({ status }: { status: TraceListItem["status"] }) {
    return (
        <span className={`status-badge ${statusTone(status)}`}>
            <span aria-hidden="true" />
            {status.replaceAll("_", " ")}
        </span>
    );
}

function rangeStart(range: TimeRange) {
    if (range === "all") return undefined;
    const start = new Date();
    start.setHours(
        start.getHours() -
            (range === "24h" ? 24 : range === "7d" ? 24 * 7 : 24 * 30),
    );
    return start.toISOString();
}

function TracePreview({ trace }: { trace: TraceSessionItem }) {
    const hasDifferentMessages =
        trace.first_user_message !== trace.latest_user_message;
    return (
        <div className="trace-message-summary">
            <div>
                <small>First user message</small>
                <p>{trace.first_user_message || "No input recorded."}</p>
            </div>
            {hasDifferentMessages ? (
                <div>
                    <small>Latest user message</small>
                    <p>{trace.latest_user_message || "No input recorded."}</p>
                </div>
            ) : null}
        </div>
    );
}

function TraceGridCard({
    trace,
    onOpenTrace,
}: {
    trace: TraceSessionItem;
    onOpenTrace: (trace: TraceSessionItem) => void;
}) {
    return (
        <article className="trace-card">
            <div className="trace-card-topline">
                <span className="trace-agent-mark">
                    <Bot size={15} aria-hidden="true" />
                </span>
                <TraceStatus status={trace.status} />
            </div>
            <div className="trace-card-heading">
                <div>
                    <h2>{traceSubject(trace)}</h2>
                    <p>
                        {trace.trace_count}{" "}
                        {trace.trace_count === 1 ? "run" : "runs"} ·{" "}
                        <code>{traceRunLabel(trace)}</code>
                    </p>
                </div>
                <span className="trace-duration">
                    {durationLabel(trace.duration_ms)}
                </span>
            </div>
            <TracePreview trace={trace} />
            <div className="trace-card-meta">
                <span>
                    <small>Latest activity</small>
                    <b>{dateLabel(trace.started_at)}</b>
                </span>
                <span>
                    <small>Version ID</small>
                    <b>
                        {trace.agent_version_id
                            ? shortId(trace.agent_version_id, 8)
                            : "Workflow trace"}
                    </b>
                </span>
            </div>
            <footer>
                <code>
                    {trace.session_id
                        ? `Session ${trace.session_id}`
                        : trace.workflow_run_id
                          ? `Workflow run ${trace.workflow_run_id}`
                          : `Trace ${trace.id}`}
                </code>
                <button
                    className="text-button"
                    type="button"
                    onClick={() => onOpenTrace(trace)}
                >
                    Open trace <span aria-hidden="true">→</span>
                </button>
            </footer>
        </article>
    );
}

function TraceListRow({
    trace,
    onOpenTrace,
}: {
    trace: TraceSessionItem;
    onOpenTrace: (trace: TraceSessionItem) => void;
}) {
    return (
        <article className="trace-list-row">
            <div className="trace-list-agent">
                <span className="trace-agent-mark">
                    <Bot size={15} aria-hidden="true" />
                </span>
                <span>
                    <strong>{traceSubject(trace)}</strong>
                    <small>
                        {trace.trace_count}{" "}
                        {trace.trace_count === 1 ? "run" : "runs"} ·{" "}
                        <code>{traceRunLabel(trace)}</code>
                    </small>
                </span>
            </div>
            <TraceStatus status={trace.status} />
            <span className="trace-list-time">
                <CalendarDays size={14} aria-hidden="true" />
                {dateLabel(trace.started_at)}
            </span>
            <span className="trace-list-duration">
                {durationLabel(trace.duration_ms)}
            </span>
            <code className="trace-list-id">
                {trace.session_id
                    ? trace.session_id.slice(0, 12)
                    : trace.id.slice(0, 12)}
                …
            </code>
            <button
                className="button secondary-button trace-open-button"
                type="button"
                onClick={() => onOpenTrace(trace)}
            >
                Open trace
            </button>
        </article>
    );
}

function groupTracesBySession(traces: TraceListItem[]): TraceSessionItem[] {
    const groups = new Map<string, TraceSessionItem>();
    const chronological = [...traces].sort(
        (left, right) =>
            Date.parse(left.started_at) - Date.parse(right.started_at),
    );
    for (const trace of chronological) {
        const key = trace.session_id ?? `trace:${trace.id}`;
        const existing = groups.get(key);
        if (!existing) {
            const { input_text, ...latestTrace } = trace;
            groups.set(key, {
                ...latestTrace,
                first_user_message: input_text,
                latest_user_message: input_text,
                trace_count: 1,
            });
            continue;
        }
        existing.trace_count += 1;
        if (!existing.first_user_message && trace.input_text)
            existing.first_user_message = trace.input_text;
        if (trace.input_text) existing.latest_user_message = trace.input_text;
        if (Date.parse(trace.started_at) >= Date.parse(existing.started_at)) {
            const { input_text: _inputText, ...latestTrace } = trace;
            Object.assign(existing, latestTrace);
        }
    }
    return [...groups.values()].sort(
        (left, right) =>
            Date.parse(right.started_at) - Date.parse(left.started_at),
    );
}

function TracesPageContent() {
    const router = useRouter();
    const search = useSearchParams();
    const [traces, setTraces] = useState<TraceListItem[]>([]);
    const [workspaces, setWorkspaces] = useState<Array<{ id: string; name: string }>>([]);
    const [agentSearch, setAgentSearch] = useState(search.get("agent") ?? "");
    const [status, setStatus] = useState(search.get("status") ?? "");
    const [timeRange, setTimeRange] = useState<TimeRange>((search.get("range") as TimeRange) || "all");
    const [startedAfter, setStartedAfter] = useState(search.get("started_after") ?? "");
    const [startedBefore, setStartedBefore] = useState(search.get("started_before") ?? "");
    const [workspaceId, setWorkspaceId] = useState(search.get("workspace_id") ?? "");
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(6);
    const [layout, setLayout] = useState<LayoutMode>(search.get("layout") === "grid" ? "grid" : "list");
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [nextCursor, setNextCursor] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const sessionItems = useMemo(() => groupTracesBySession(traces), [traces]);

    useEffect(() => {
        let cancelled = false;
        void apiFetch("/v1/workspaces").then(async (response) => {
            if (!response.ok) throw new Error("Workspace options could not be loaded.");
            const body = await response.json() as { data: Array<{ id: string; name: string }> };
            if (!cancelled) setWorkspaces(body.data);
        }).catch(() => undefined);
        return () => { cancelled = true; };
    }, []);

    useEffect(() => {
        const params = new URLSearchParams();
        if (agentSearch.trim()) params.set("agent", agentSearch.trim());
        if (status) params.set("status", status);
        if (timeRange !== "all") params.set("range", timeRange);
        if (startedAfter) params.set("started_after", startedAfter);
        if (startedBefore) params.set("started_before", startedBefore);
        if (workspaceId) params.set("workspace_id", workspaceId);
        if (layout !== "list") params.set("layout", layout);
        const query = params.toString();
        router.replace(query ? `/traces?${query}` : "/traces", { scroll: false });
    }, [agentSearch, status, timeRange, startedAfter, startedBefore, workspaceId, layout, router]);

    useEffect(() => {
        let cancelled = false;
        setPage(1);
        const timer = window.setTimeout(
            () => {
                setLoading(true);
                setError(null);
                setNextCursor(null);
                void fetchTraces({
                    agent: agentSearch.trim() || undefined,
                    workspace_id: workspaceId || undefined,
                    status: status || undefined,
                    started_after: startedAfter || rangeStart(timeRange),
                    started_before: startedBefore || undefined,
                })
                    .then((page) => {
                        if (!cancelled) {
                            setTraces(page.data);
                            setNextCursor(page.pagination.next_cursor);
                        }
                    })
                    .catch((reason: unknown) => {
                        if (!cancelled)
                            setError(
                                reason instanceof Error
                                    ? reason.message
                                    : "Unable to load traces.",
                            );
                    })
                    .finally(() => {
                        if (!cancelled) setLoading(false);
                    });
            },
            agentSearch ? 260 : 0,
        );
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [agentSearch, status, timeRange, startedAfter, startedBefore, workspaceId]);

    const totalPages = Math.max(1, Math.ceil(sessionItems.length / pageSize));
    const currentPage = Math.min(page, totalPages);
    const visibleSessionItems = sessionItems.slice(
        (currentPage - 1) * pageSize,
        currentPage * pageSize,
    );

    async function loadMore() {
        if (!nextCursor || loadingMore) return;
        setLoadingMore(true);
        setError(null);
        try {
            const page = await fetchTraces(
                {
                    agent: agentSearch.trim() || undefined,
                    workspace_id: workspaceId || undefined,
                    status: status || undefined,
                    started_after: startedAfter || rangeStart(timeRange),
                    started_before: startedBefore || undefined,
                },
                nextCursor,
            );
            setTraces((items) => [...items, ...page.data]);
            setNextCursor(page.pagination.next_cursor);
        } catch (reason: unknown) {
            setError(
                reason instanceof Error
                    ? reason.message
                    : "Unable to load more traces.",
            );
        } finally {
            setLoadingMore(false);
        }
    }

    const summary = useMemo(
        () => ({
            total: sessionItems.length,
            completed: sessionItems.filter(
                (trace) => trace.status === "COMPLETED",
            ).length,
            failed: sessionItems.filter((trace) => trace.status === "FAILED")
                .length,
        }),
        [sessionItems],
    );

    function clearFilters() {
        setAgentSearch("");
        setStatus("");
        setTimeRange("all");
        setStartedAfter("");
        setStartedBefore("");
        setWorkspaceId("");
    }

    function currentListUrl() {
        const params = new URLSearchParams();
        if (agentSearch.trim()) params.set("agent", agentSearch.trim());
        if (status) params.set("status", status);
        if (timeRange !== "all") params.set("range", timeRange);
        if (startedAfter) params.set("started_after", startedAfter);
        if (startedBefore) params.set("started_before", startedBefore);
        if (workspaceId) params.set("workspace_id", workspaceId);
        if (layout !== "list") params.set("layout", layout);
        const query = params.toString();
        return query ? `/traces?${query}` : "/traces";
    }

    function openTrace(trace: TraceSessionItem) {
        router.push(`/traces/${trace.id}?returnTo=${encodeURIComponent(currentListUrl())}`);
    }

    return (
        <AppShell>
            <div className="pagination-page traces-page">
                <PageHeader className="traces-header" title="Traces" description="Inspect execution timelines and span details across your workspaces." actions={<div className="traces-header-actions">
                        <span className="traces-count" aria-live="polite">
                            {loading && traces.length === 0 ? <strong>Loading…</strong> : error && traces.length === 0 ? <strong>Unavailable</strong> : <><strong>{summary.total}</strong> traces{loading ? " · Updating" : error ? " · Previous results" : ""}</>}
                        </span>
                        <div
                            className="layout-toggle"
                            role="group"
                            aria-label="Trace layout"
                        >
                            <button
                                className={layout === "grid" ? "selected" : ""}
                                type="button"
                                aria-label="Grid view"
                                aria-pressed={layout === "grid"}
                                onClick={() => setLayout("grid")}
                            >
                                <Grid2X2 size={15} aria-hidden="true" />
                            </button>
                            <button
                                className={layout === "list" ? "selected" : ""}
                                type="button"
                                aria-label="List view"
                                aria-pressed={layout === "list"}
                                onClick={() => setLayout("list")}
                            >
                                <List size={15} aria-hidden="true" />
                            </button>
                        </div>
                    </div>} />
                <section
                    className="panel traces-filter-panel"
                    aria-label="Trace filters"
                >
                    <div className="traces-filter-leading">
                        <SlidersHorizontal size={15} aria-hidden="true" />
                        <span>Filter traces</span>
                    </div>
                    <label className="trace-filter-search">
                        <Search size={15} aria-hidden="true" />
                        <span className="sr-only">Search by agent name</span>
                        <input
                            value={agentSearch}
                            onChange={(event) =>
                                setAgentSearch(event.target.value)
                            }
                            placeholder="Search agent name or slug…"
                        />
                    </label>
                    <label className="trace-filter-select">
                        <span>Workspace</span>
                        <PrimarySelectCompat value={workspaceId} onChange={(event) => setWorkspaceId(event.target.value)} aria-label="Filter traces by workspace">
                            <option value="">All accessible workspaces</option>
                            {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
                        </PrimarySelectCompat>
                    </label>
                    <label className="trace-filter-select">
                        <span>Status</span>
                        <PrimarySelectCompat
                            value={status}
                            onChange={(event) => setStatus(event.target.value)}
                        >
                            <option value="">All statuses</option>
                            <option value="COMPLETED">Completed</option>
                            <option value="FAILED">Failed</option>
                            <option value="RUNNING">Running</option>
                        </PrimarySelectCompat>
                    </label>
                    <label className="trace-filter-select">
                        <span>Time range</span>
                        <PrimarySelectCompat
                            value={timeRange}
                            onChange={(event) =>
                                setTimeRange(event.target.value as TimeRange)
                            }
                        >
                            <option value="all">Any time</option>
                            <option value="24h">Last 24 hours</option>
                            <option value="7d">Last 7 days</option>
                            <option value="30d">Last 30 days</option>
                        </PrimarySelectCompat>
                    </label>
                    <button
                        className="button secondary-button trace-reset-button"
                        type="button"
                        onClick={clearFilters}
                        disabled={!agentSearch && !status && !workspaceId && timeRange === "all"}
                    >
                        <RotateCcw size={14} aria-hidden="true" />
                        Reset
                    </button>
                </section>
                {error ? (
                    <div className="form-error traces-alert" role="alert">
                        <CircleAlert size={15} aria-hidden="true" />
                        {error}
                        <button
                            className="text-button"
                            type="button"
                            onClick={clearFilters}
                        >
                            Clear filters
                        </button>
                    </div>
                ) : null}
                <div className="traces-summary" aria-live="polite">
                    <span className="traces-scope">
                        Scope: {workspaces.find((workspace) => workspace.id === workspaceId)?.name ?? "All accessible workspaces"}
                    </span>
                    <span>
                        {loading
                            ? "Loading traces…"
                            : `${summary.total} visible traces`}
                    </span>
                    <span>
                        {summary.completed} latest completed · {summary.failed}{" "}
                        latest failed
                    </span>
                </div>
                {loading ? (
                    <section className="panel agent-state">
                        <LoaderCircle
                            className="spin"
                            size={18}
                            aria-hidden="true"
                        />
                        Loading traces…
                    </section>
                ) : sessionItems.length === 0 ? (
                    <section className="panel agent-empty-state traces-empty">
                        <Search size={28} aria-hidden="true" />
                        <h2>No traces found</h2>
                        <p className="panel-copy">
                            Try a different agent, status, or time range.
                        </p>
                        <button
                            className="button secondary-button"
                            type="button"
                            onClick={clearFilters}
                        >
                            Reset filters
                        </button>
                    </section>
                ) : (
                    <>
                        {layout === "grid" ? (
                            <section
                                className="traces-grid"
                                aria-label="Trace sessions grid"
                            >
                                {visibleSessionItems.map((trace) => (
                                    <TraceGridCard
                                        key={trace.session_id ?? trace.id}
                                        trace={trace}
                                        onOpenTrace={openTrace}
                                    />
                                ))}
                            </section>
                        ) : (
                            <section
                                className="traces-list"
                                aria-label="Trace sessions list"
                            >
                                {visibleSessionItems.map((trace) => (
                                    <TraceListRow
                                        key={trace.session_id ?? trace.id}
                                        trace={trace}
                                        onOpenTrace={openTrace}
                                    />
                                ))}
                            </section>
                        )}
                        {nextCursor ? (
                            <div className="traces-load-more">
                                <button
                                    className="button secondary-button"
                                    type="button"
                                    onClick={() => void loadMore()}
                                    disabled={loadingMore}
                                >
                                    {loadingMore ? (
                                        <LoaderCircle
                                            className="spin"
                                            size={14}
                                            aria-hidden="true"
                                        />
                                    ) : null}
                                    {loadingMore
                                        ? "Loading…"
                                        : "Load more traces"}
                                </button>
                            </div>
                        ) : null}
                        <PaginationControls
                            page={currentPage}
                            pageSize={pageSize}
                            totalItems={sessionItems.length}
                            suppressSinglePage={false}
                            onPageChange={setPage}
                            onPageSizeChange={setPageSize}
                            ariaLabel="Traces pagination"
                        />
                    </>
                )}
            </div>
        </AppShell>
    );
}

export default function TracesPage() {
    return <Suspense fallback={<section className="panel agent-state">Loading traces…</section>}><TracesPageContent /></Suspense>;
}
