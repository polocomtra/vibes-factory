"use client";

import {
    ArrowRight,
    BrainCircuit,
    CircleAlert,
    Database,
    LoaderCircle,
    Plus,
    X,
} from "lucide-react";
import Link from "next/link";
import { type FormEvent, useEffect, useState } from "react";

import { AppShell, useSelectedWorkspace, useWorkspaceLoadStatus } from "../../components/app-shell";
import { Dialog } from "../../components/dialog";
import { PaginationControls } from "../../components/pagination-controls";
import { PageHeader } from "../../components/primary-ui";
import { useCatalogUrlState } from "../../lib/use-catalog-url-state";
import {
    createMemoryStore,
    listMemoryStores,
    type MemoryStore,
} from "../../lib/memory";

type Workspace = { id: string; name: string; role: "OWNER" | "MEMBER" };

function DialogActions({
    busy,
    onCancel,
}: {
    busy: boolean;
    onCancel: () => void;
}) {
    return (
        <div className="modal-actions">
            <button
                className="button secondary-button"
                type="button"
                onClick={onCancel}
                disabled={busy}
            >
                Cancel
            </button>
            <button
                className="button primary-button"
                type="submit"
                disabled={busy}
            >
                {busy ? (
                    <LoaderCircle
                        className="spin"
                        size={15}
                        aria-hidden="true"
                    />
                ) : null}
                Create store
            </button>
        </div>
    );
}

function MemoryStoreCreateDialog({
    open,
    workspace,
    onClose,
    onCreated,
}: {
    open: boolean;
    workspace: Workspace | null;
    onClose: () => void;
    onCreated: (store: MemoryStore) => void;
}) {
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    if (!open) return null;

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!workspace || !name.trim()) {
            setError("Enter a name for the memory store.");
            return;
        }
        setBusy(true);
        setError(null);
        try {
            const created = await createMemoryStore(workspace.id, {
                name: name.trim(),
                description: description.trim() || undefined,
            });
            onCreated(created);
            setName("");
            setDescription("");
        } catch (reason: unknown) {
            setError(
                reason instanceof Error
                    ? reason.message
                    : "Unable to create memory store.",
            );
        } finally {
            setBusy(false);
        }
    }

    return (
        <Dialog open onClose={onClose} dismissDisabled={busy} closeOnBackdrop className="legacy-modal-host" labelledBy="memory-store-dialog-title" describedBy="memory-store-dialog-description">
            <section
                className="modal-dialog memory-dialog"
                aria-labelledby="memory-store-dialog-title"
                aria-describedby="memory-store-dialog-description"
                aria-busy={busy}
            >
                <div className="modal-heading">
                    <div>
                        <p className="panel-kicker">Workspace memory</p>
                        <h2 id="memory-store-dialog-title">
                            Create memory store
                        </h2>
                        <p
                            id="memory-store-dialog-description"
                            className="panel-copy"
                        >
                            Keep durable facts isolated in a workspace-scoped
                            store.
                        </p>
                    </div>
                    <button
                        className="icon-button modal-close"
                        type="button"
                        aria-label="Close dialog"
                        onClick={onClose}
                        disabled={busy}
                    >
                        <X size={16} aria-hidden="true" />
                    </button>
                </div>
                {error ? (
                    <div
                        className="form-error memory-dialog-error"
                        role="alert"
                    >
                        <CircleAlert size={15} aria-hidden="true" />
                        {error}
                    </div>
                ) : null}
                <form className="memory-dialog-form" onSubmit={submit}>
                    <label htmlFor="memory-store-overview-name">
                        Store name
                        <input
                            id="memory-store-overview-name"
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                            placeholder="Product preferences"
                            autoComplete="off"
                            maxLength={255}
                            required
                        />
                    </label>
                    <label htmlFor="memory-store-overview-description">
                        Description <span>(optional)</span>
                        <textarea
                            id="memory-store-overview-description"
                            value={description}
                            onChange={(event) =>
                                setDescription(event.target.value)
                            }
                            placeholder="What should this store remember?"
                            rows={3}
                            maxLength={500}
                        />
                    </label>
                    <DialogActions busy={busy} onCancel={onClose} />
                </form>
            </section>
        </Dialog>
    );
}

function MemoryStoreCard({ store }: { store: MemoryStore }) {
    return (
        <Link
            className="memory-store-card"
            href={`/memory/${store.id}`}
            aria-label={`Open memory store ${store.name}`}
        >
            <div className="memory-store-card-top">
                <span className="memory-store-icon" aria-hidden="true">
                    <Database size={20} />
                </span>
                <span className="memory-store-arrow" aria-hidden="true">
                    <ArrowRight size={17} />
                </span>
            </div>
            <h2>{store.name}</h2>
            <p>
                {store.description ||
                    "Durable reference data for agents in this workspace."}
            </p>
            <span className="memory-store-card-footer">
                Open store <ArrowRight size={14} aria-hidden="true" />
            </span>
        </Link>
    );
}

function MemoryContent() {
    const workspace = useSelectedWorkspace();
    const workspaceStatus = useWorkspaceLoadStatus();
    const [stores, setStores] = useState<MemoryStore[]>([]);
    const [catalog, setCatalog, catalogReady] = useCatalogUrlState({ page: "1", size: "12", cursor: "" });
    const currentPage = Math.max(1, Number.parseInt(catalog.page, 10) || 1);
    const pageSize = Math.max(1, Number.parseInt(catalog.size, 10) || 12);
    const [nextCursor, setNextCursor] = useState<string | null>(null);
    const [cursorHistory, setCursorHistory] = useState<
        Array<string | undefined>
    >([undefined]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [retryKey, setRetryKey] = useState(0);
    const [dialogOpen, setDialogOpen] = useState(false);

    useEffect(() => {
        if (!catalogReady) return;
        if (!workspace) {
            setLoading(workspaceStatus === "loading");
            setStores([]);
            return;
        }
        let cancelled = false;
        const workspaceId = workspace.id;

        async function load() {
            setLoading(true);
            setError(null);
            try {
                if (currentPage > 1 && !catalog.cursor) {
                    setCatalog((current) => ({ ...current, page: "1" }));
                    return;
                }
                const storePage = await listMemoryStores(
                    workspaceId,
                    catalog.cursor || undefined,
                    pageSize,
                );
                if (cancelled) return;
                setStores(storePage.data);
                setNextCursor(storePage.pagination.next_cursor);
                setCursorHistory((current) => {
                    const next = current.slice(0, currentPage);
                    next[currentPage - 1] = catalog.cursor || undefined;
                    return next;
                });
            } catch (reason: unknown) {
                if (!cancelled) {
                    setError(
                        reason instanceof Error
                            ? reason.message
                            : "Unable to load memory stores.",
                    );
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        }

        void load();
        return () => {
            cancelled = true;
        };
    }, [retryKey, workspace, workspaceStatus, catalogReady, catalog.cursor, currentPage, pageSize, setCatalog]);

    function loadPage(
        cursor: string | undefined,
        targetPage: number,
        size = pageSize,
    ) {
        if (!workspace) return;
        setCatalog((current) => ({ page: String(targetPage), size: String(size), cursor: cursor ?? "" }));
    }

    function changePage(targetPage: number) {
        if (!workspace || targetPage < 1 || targetPage === currentPage) {
            return;
        }
        const cursor =
            targetPage > currentPage
                ? (nextCursor ?? undefined)
                : cursorHistory[targetPage - 1];
        if (targetPage > currentPage && !nextCursor) return;
        loadPage(cursor, targetPage);
    }

    function changePageSize(size: number) {
        setCursorHistory([undefined]);
        loadPage(undefined, 1, size);
    }

    return (
        <>
            <div className="pagination-page memory-page memory-overview-page">
                <PageHeader className="memory-page-header" title="Memory" description="Durable facts that help agents remember users without copying conversation history." actions={<div className="memory-header-actions">
                        <button
                            className="button primary-button"
                            type="button"
                            aria-haspopup="dialog"
                            aria-expanded={dialogOpen}
                            onClick={() => setDialogOpen(true)}
                        >
                            <Plus size={15} aria-hidden="true" />
                            New store
                        </button>
                    </div>} />

                {error ? (
                    <div className="form-error memory-feedback" role="alert">
                        <CircleAlert size={15} aria-hidden="true" />
                        {error}
                    </div>
                ) : null}

                {loading ? (
                    <section className="memory-store-grid" role="status">
                        {Array.from({ length: 3 }, (_, index) => (
                            <div
                                className="memory-store-card memory-store-card-skeleton"
                                key={index}
                                aria-hidden="true"
                            >
                                <span />
                                <span />
                                <span />
                            </div>
                        ))}
                        <span className="sr-only">Loading memory stores…</span>
                    </section>
                ) : error ? (
                    <section className="panel memory-empty" role="alert">
                        <span className="memory-empty-icon" aria-hidden="true"><BrainCircuit size={28} /></span>
                        <h2>Memory stores are unavailable</h2>
                        <p className="panel-copy">The request failed, so this page cannot confirm whether any stores exist.</p>
                        <button className="button secondary-button" type="button" onClick={() => { setLoading(true); setRetryKey((key) => key + 1); }}>Retry</button>
                    </section>
                ) : !workspace ? (
                    <section className="panel memory-empty" role="status">
                        <span className="memory-empty-icon" aria-hidden="true"><BrainCircuit size={28} /></span>
                        <h2>Create a workspace first</h2>
                        <p className="panel-copy">Memory stores belong to a workspace. Set one up in Settings to begin.</p>
                        <Link className="button secondary-button" href="/settings">Open Settings</Link>
                    </section>
                ) : stores.length ? (
                    <section
                        className="memory-store-section"
                        aria-labelledby="memory-stores-title"
                    >
                        <div className="memory-store-grid">
                            {stores.map((store) => (
                                <MemoryStoreCard key={store.id} store={store} />
                            ))}
                        </div>
                    </section>
                ) : (
                    <section className="panel memory-empty" aria-live="polite">
                        <span className="memory-empty-icon" aria-hidden="true">
                            <BrainCircuit size={28} />
                        </span>
                        <p className="panel-kicker">Workspace memory</p>
                        <h2>Create a memory store</h2>
                        <p className="panel-copy">
                            Stores keep durable facts isolated per workspace.
                        </p>
                        <button
                            className="button primary-button"
                            type="button"
                            onClick={() => setDialogOpen(true)}
                        >
                            <Plus size={15} aria-hidden="true" />
                            Create memory store
                        </button>
                    </section>
                )}

                {stores.length ? (
                    <PaginationControls
                        page={currentPage}
                        pageSize={pageSize}
                        hasPreviousPage={currentPage > 1}
                        hasNextPage={Boolean(nextCursor)}
                        disabled={loading}
                        resetPageOnSizeChange={false}
                        onPageChange={(page) => void changePage(page)}
                        onPageSizeChange={(size) => void changePageSize(size)}
                        ariaLabel="Memory stores pagination"
                    />
                ) : null}
            </div>
            <MemoryStoreCreateDialog
                open={dialogOpen}
                workspace={workspace}
                onClose={() => setDialogOpen(false)}
                onCreated={(created) => {
                    setStores((current) => [created, ...current]);
                    setDialogOpen(false);
                }}
            />
        </>
    );
}

export default function MemoryPage() {
    return <AppShell><MemoryContent /></AppShell>;
}
