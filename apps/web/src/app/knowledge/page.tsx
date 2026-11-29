"use client";

import {
    Archive,
    Boxes,
    CheckCircle2,
    FileText,
    LoaderCircle,
    Plus,
    UploadCloud,
    X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { AppShell, useSelectedWorkspace, useWorkspaceLoadStatus } from "../../components/app-shell";
import { PageHeader } from "../../components/primary-ui";
import { useCatalogUrlState } from "../../lib/use-catalog-url-state";
import { Dialog } from "../../components/dialog";
import { PaginationControls } from "../../components/pagination-controls";
import {
    archiveKnowledgeBase,
    createKnowledgeBase,
    listKnowledgeBases,
    type KnowledgeBase,
} from "../../lib/knowledge";

function KnowledgeStatus({ status }: { status: KnowledgeBase["status"] }) {
    return (
        <span
            className={`status-badge ${status === "ACTIVE" ? "success" : "muted"}`}
        >
            <span aria-hidden="true" />
            {status === "ACTIVE" ? "Active" : "Archived"}
        </span>
    );
}

export default function KnowledgePage() {
    const router = useRouter();
    const createTriggerRef = useRef<HTMLButtonElement>(null);
    const closeButtonRef = useRef<HTMLButtonElement>(null);
    const dialogRef = useRef<HTMLElement>(null);
    const creatingRef = useRef(false);
    const workspace = useSelectedWorkspace();
    const workspaceStatus = useWorkspaceLoadStatus();
    const [items, setItems] = useState<KnowledgeBase[]>([]);
    const [catalog, setCatalog, catalogReady] = useCatalogUrlState({
        page: "1",
        size: "12",
        cursor: "",
    });
    const currentPage = Math.max(1, Number.parseInt(catalog.page, 10) || 1);
    const pageSize = Math.max(1, Number.parseInt(catalog.size, 10) || 12);
    const [nextCursor, setNextCursor] = useState<string | null>(null);
    const [cursorHistory, setCursorHistory] = useState<Array<string | undefined>>([
        undefined,
    ]);
    const [loading, setLoading] = useState(true);
    const workspaceLoading = workspaceStatus === "loading";
    const [error, setError] = useState<string | null>(null);
    const [message, setMessage] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);
    const [createOpen, setCreateOpen] = useState(false);
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");

    useEffect(() => {
        let cancelled = false;
        if (!catalogReady) return;
        if (!workspace) {
            if (workspaceStatus !== "loading") setLoading(false);
            return () => { cancelled = true; };
        }
        setLoading(true);
        setError(null);
        const cursor = catalog.cursor || undefined;
        if (currentPage > 1 && !cursor) {
            setLoading(false);
            setCatalog((current) => ({ ...current, page: "1" }));
            return;
        }
        void listKnowledgeBases(workspace.id, cursor, "ACTIVE", pageSize)
            .then((page) => {
                if (cancelled) return;
                setItems(page.data);
                setNextCursor(page.pagination.next_cursor);
                setCursorHistory((current) => {
                    const next = current.slice(0, currentPage);
                    next[currentPage - 1] = cursor;
                    return next;
                });
            })
            .catch((reason: unknown) => {
                if (!cancelled) setError(reason instanceof Error ? reason.message : "Unable to load knowledge bases.");
            })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [workspace, workspaceStatus, catalogReady, catalog.cursor, currentPage, pageSize, setCatalog]);

    function loadPage(
        cursor: string | undefined,
        targetPage: number,
        size = pageSize,
    ) {
        if (!workspace) return;
        setCatalog((current) => ({
            ...current,
            page: String(targetPage),
            size: String(size),
            cursor: cursor ?? "",
        }));
    }

    function changePage(targetPage: number) {
        if (!workspace || targetPage < 1 || targetPage === currentPage) {
            return;
        }
        const cursor =
            targetPage > currentPage
                ? nextCursor ?? undefined
                : cursorHistory[targetPage - 1];
        if (targetPage > currentPage && !nextCursor) return;
        loadPage(cursor, targetPage);
    }

    function changePageSize(size: number) {
        setCursorHistory([undefined]);
        loadPage(undefined, 1, size);
    }

    useEffect(() => {
        if (!createOpen) return;

        const previousOverflow = document.body.style.overflow;
        const trigger = createTriggerRef.current;
        document.body.style.overflow = "hidden";
        window.requestAnimationFrame(() => closeButtonRef.current?.focus());

        function focusableElements() {
            return Array.from(
                dialogRef.current?.querySelectorAll<HTMLElement>(
                    "button:not([disabled]), input:not([disabled]), textarea:not([disabled])",
                ) ?? [],
            );
        }

        function handleKeyDown(event: KeyboardEvent) {
            if (event.key === "Escape" && !creatingRef.current) {
                event.preventDefault();
                setCreateOpen(false);
                return;
            }
            if (event.key !== "Tab") return;

            const elements = focusableElements();
            if (elements.length === 0) return;
            const first = elements[0];
            const last = elements[elements.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        }

        window.addEventListener("keydown", handleKeyDown);
        return () => {
            document.body.style.overflow = previousOverflow;
            window.removeEventListener("keydown", handleKeyDown);
            window.requestAnimationFrame(() => trigger?.focus());
        };
    }, [createOpen]);

    async function create() {
        setMessage(null);
        setError(null);

        if (!workspace) {
            setError("Select a workspace before creating a knowledge base.");
            return;
        }

        const trimmedName = name.trim();
        if (!trimmedName) {
            setError("Enter a name for the knowledge base.");
            return;
        }

        creatingRef.current = true;
        setCreating(true);
        try {
            const kb = await createKnowledgeBase(workspace.id, {
                name: trimmedName,
                description: description.trim() || undefined,
            });
            setItems((current) => [kb, ...current]);
            setName("");
            setDescription("");
            setCreateOpen(false);
            setMessage(`“${kb.name}” was created. You can add sources now.`);
        } catch (reason: unknown) {
            setError(
                reason instanceof Error
                    ? reason.message
                    : "Unable to create knowledge base.",
            );
        } finally {
            creatingRef.current = false;
            setCreating(false);
        }
    }

    async function archive(id: string) {
        setError(null);
        try {
            await archiveKnowledgeBase(id);
            setItems((current) => current.filter((item) => item.id !== id));
        } catch (reason: unknown) {
            setError(
                reason instanceof Error
                    ? reason.message
                    : "Unable to archive knowledge base.",
            );
        }
    }

    return (
        <AppShell>
            <div className="pagination-page knowledge-page">
                <PageHeader className="knowledge-page-header" title="Knowledge" description="Durable sources that keep agent answers grounded and inspectable." actions={<div className="knowledge-header-actions">
                        <button
                            ref={createTriggerRef}
                            className="button primary-button"
                            type="button"
                            aria-haspopup="dialog"
                            aria-controls="knowledge-create-dialog"
                            aria-expanded={createOpen}
                            disabled={workspaceLoading}
                            onClick={() => {
                                setError(null);
                                setMessage(null);
                                setCreateOpen(true);
                            }}
                        >
                            <Plus size={16} aria-hidden="true" />
                            Create knowledge
                        </button>
                    </div>} />

                {error && !createOpen ? (
                    <div className="form-error knowledge-feedback" role="alert">
                        {error}
                    </div>
                ) : null}
                {message ? (
                    <p
                        className="form-success knowledge-feedback"
                        role="status"
                    >
                        {message}
                    </p>
                ) : null}

                {loading ? (
                    <section
                        className="panel agent-state knowledge-empty"
                        role="status"
                    >
                        <LoaderCircle
                            className="spin"
                            size={18}
                            aria-hidden="true"
                        />
                        Loading knowledge bases…
                    </section>
                ) : items.length === 0 ? (
                    <section className="panel agent-empty-state knowledge-empty">
                        <UploadCloud size={30} aria-hidden="true" />
                        <h2>No active knowledge bases yet</h2>
                        <p className="panel-copy">
                            Create a knowledge base, then upload your first
                            source.
                        </p>
                    </section>
                ) : (
                    <section
                        className="tools-card-grid knowledge-card-grid"
                        aria-label="Knowledge bases"
                    >
                        {items.map((item) => (
                            <article className="tool-agent-card" key={item.id}>
                                <Link
                                    className="tool-agent-card-main"
                                    href={`/knowledge/${item.id}`}
                                    aria-label={`Open ${item.name}`}
                                >
                                    <div className="tool-agent-card-top">
                                        <span className="tool-agent-icon">
                                            <Boxes
                                                size={19}
                                                aria-hidden="true"
                                            />
                                        </span>
                                        <KnowledgeStatus status={item.status} />
                                    </div>
                                    <div className="tool-agent-card-title">
                                        <h2>{item.name}</h2>
                                    </div>
                                    <p>
                                        {item.description ||
                                            "No description yet."}
                                    </p>
                                    <div className="tool-agent-card-meta">
                                        <span>
                                            <small>Documents</small>
                                            <b>
                                                {item.ready_document_count}/
                                                {item.document_count} ready
                                            </b>
                                        </span>
                                    </div>
                                </Link>
                                <footer>
                                    <span>
                                        <FileText
                                            size={14}
                                            aria-hidden="true"
                                        />
                                        {item.document_count} source
                                        {item.document_count === 1 ? "" : "s"}
                                    </span>
                                    {item.status === "ACTIVE" ? (
                                        <button
                                            className="text-button"
                                            type="button"
                                            onClick={() =>
                                                void archive(item.id)
                                            }
                                        >
                                            <Archive
                                                size={14}
                                                aria-hidden="true"
                                            />
                                            Archive
                                        </button>
                                    ) : null}
                                </footer>
                            </article>
                        ))}
                    </section>
                )}

                <PaginationControls
                    page={currentPage}
                    pageSize={pageSize}
                    hasPreviousPage={currentPage > 1}
                    hasNextPage={Boolean(nextCursor)}
                    disabled={loading}
                    resetPageOnSizeChange={false}
                    onPageChange={(page) => void changePage(page)}
                    onPageSizeChange={(size) => void changePageSize(size)}
                    ariaLabel="Knowledge bases pagination"
                />

                {createOpen ? (
                    <Dialog open onClose={() => setCreateOpen(false)} dismissDisabled={creating} closeOnBackdrop className="legacy-modal-host knowledge-modal-backdrop" labelledBy="knowledge-create-title" describedBy="knowledge-create-description">
                        <section
                            ref={dialogRef}
                            id="knowledge-create-dialog"
                            className="modal-dialog knowledge-modal"
                            aria-labelledby="knowledge-create-title"
                            aria-describedby="knowledge-create-description"
                            aria-busy={creating}
                        >
                            <header className="modal-heading">
                                <div>
                                    <p className="panel-kicker">
                                        Knowledge base
                                    </p>
                                    <h2 id="knowledge-create-title">
                                        Create knowledge
                                    </h2>
                                    <p
                                        id="knowledge-create-description"
                                        className="panel-copy"
                                    >
                                        Add a durable source collection for
                                        grounded agent answers.
                                    </p>
                                </div>
                                <button
                                    ref={closeButtonRef}
                                    className="icon-button modal-close"
                                    type="button"
                                    aria-label="Close create knowledge dialog"
                                    disabled={creating}
                                    onClick={() => setCreateOpen(false)}
                                >
                                    <X size={16} aria-hidden="true" />
                                </button>
                            </header>

                            {error ? (
                                <div
                                    className="form-error knowledge-modal-error"
                                    role="alert"
                                >
                                    {error}
                                </div>
                            ) : null}
                            {!workspace && workspaceStatus === "ready" ? (
                                <div
                                    className="form-error knowledge-modal-error"
                                    role="alert"
                                >
                                    No workspace is available. Create one in
                                    Settings first.
                                </div>
                            ) : null}

                            <form
                                className="modal-form knowledge-modal-form"
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    void create();
                                }}
                            >
                                <label
                                    className="knowledge-modal-field"
                                    htmlFor="knowledge-modal-name"
                                >
                                    <span>Name</span>
                                    <input
                                        id="knowledge-modal-name"
                                        value={name}
                                        onChange={(event) => {
                                            setName(event.target.value);
                                            if (error) setError(null);
                                        }}
                                        placeholder="Product documentation"
                                        autoComplete="off"
                                        maxLength={120}
                                        required
                                    />
                                </label>
                                <label
                                    className="knowledge-modal-field"
                                    htmlFor="knowledge-modal-description"
                                >
                                    <span>
                                        Description <em>(optional)</em>
                                    </span>
                                    <textarea
                                        id="knowledge-modal-description"
                                        value={description}
                                        onChange={(event) =>
                                            setDescription(event.target.value)
                                        }
                                        placeholder="What should agents know?"
                                        maxLength={500}
                                        rows={4}
                                    />
                                </label>
                                <p className="field-helper">
                                    You can upload PDF, UTF-8 TXT or Markdown
                                    files after creation.
                                </p>
                                <div className="modal-actions">
                                    <button
                                        className="button secondary-button"
                                        type="button"
                                        disabled={creating}
                                        onClick={() => setCreateOpen(false)}
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        className="button primary-button"
                                        type="submit"
                                        disabled={
                                            creating ||
                                            workspaceLoading ||
                                            !workspace ||
                                            !name.trim()
                                        }
                                    >
                                        {creating ? (
                                            <>
                                                <LoaderCircle
                                                    className="spin"
                                                    size={15}
                                                    aria-hidden="true"
                                                />
                                                Creating…
                                            </>
                                        ) : (
                                            <>
                                                <Plus
                                                    size={15}
                                                    aria-hidden="true"
                                                />
                                                Create knowledge
                                            </>
                                        )}
                                    </button>
                                </div>
                            </form>
                        </section>
                    </Dialog>
                ) : null}
            </div>
        </AppShell>
    );
}
