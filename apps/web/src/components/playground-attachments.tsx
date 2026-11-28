"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, FileText, LoaderCircle, Paperclip, RefreshCw, X } from "lucide-react";
import { attachmentBlob, changeAttachment, listAttachments, uploadAttachment, type Attachment } from "../lib/attachments";

type FailedUpload = { file: File; key: string; message: string };

export function usePlaygroundAttachments(sessionId: string | null) {
  const [stateSession, setStateSession] = useState(sessionId);
  const [items, setItems] = useState<Attachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(0);
  const [failedUploads, setFailedUploads] = useState<FailedUpload[]>([]);
  const [maxMessageCount, setMaxMessageCount] = useState(5);
  const currentSession = useRef(sessionId);
  const generation = useRef(0);
  const refreshSequence = useRef(0);
  const appliedSequence = useRef(0);
  const itemsRef = useRef<Attachment[]>([]);
  const failedRef = useRef<FailedUpload[]>([]);
  const inFlight = useRef(new Set<string>());
  if (currentSession.current !== sessionId) {
    currentSession.current = sessionId;
    generation.current += 1;
    itemsRef.current = [];
    failedRef.current = [];
    inFlight.current.clear();
  }
  const isCurrent = useCallback((id: string, scope: number) => (
    currentSession.current === id && generation.current === scope
  ), []);
  const refresh = useCallback(async (id: string) => {
    if (currentSession.current !== id) return;
    const scope = generation.current;
    const sequence = ++refreshSequence.current;
    try {
      const result = await listAttachments(id);
      if (!isCurrent(id, scope) || sequence < appliedSequence.current) return;
      appliedSequence.current = sequence;
      itemsRef.current = result.items;
      setItems(result.items);
      setMaxMessageCount(result.maxMessageCount);
      setLoadError(null);
    } catch (reason: unknown) {
      if (isCurrent(id, scope) && sequence >= appliedSequence.current) {
        appliedSequence.current = sequence;
        setLoadError(reason instanceof Error ? reason.message : "Could not load files.");
      }
    }
  }, [isCurrent]);
  useEffect(() => {
    setStateSession(sessionId);
    setItems([]);
    setError(null);
    setLoadError(null);
    setUploading(0);
    setFailedUploads([]);
    setMaxMessageCount(5);
    if (!sessionId) return;
    void refresh(sessionId);
    const interval = window.setInterval(() => void refresh(sessionId), 3000);
    return () => { window.clearInterval(interval); };
  }, [sessionId, refresh]);
  useEffect(() => () => {
    // Ignore completions after unmount, including a session's previous uploads.
    generation.current += 1;
  }, []);

  const upload = useCallback(async (id: string, file: File, key: string) => {
    if (inFlight.current.has(key)) return;
    const scope = generation.current;
    inFlight.current.add(key);
    setUploading(inFlight.current.size);
    try {
      const item = await uploadAttachment(id, file, key);
      if (!isCurrent(id, scope)) return;
      // Render a successful upload even if the following status request fails.
      appliedSequence.current = ++refreshSequence.current;
      itemsRef.current = [...itemsRef.current.filter((existing) => existing.id !== item.id), item];
      setItems(itemsRef.current);
      failedRef.current = failedRef.current.filter((failed) => failed.key !== key);
      setFailedUploads(failedRef.current);
    } catch (reason: unknown) {
      if (!isCurrent(id, scope)) return;
      const failed = { file, key, message: reason instanceof Error ? reason.message : "Upload failed." };
      failedRef.current = [...failedRef.current.filter((existing) => existing.key !== key), failed];
      setFailedUploads(failedRef.current);
    } finally {
      if (isCurrent(id, scope)) {
        inFlight.current.delete(key);
        setUploading(inFlight.current.size);
      }
    }
    if (isCurrent(id, scope)) await refresh(id);
  }, [isCurrent, refresh]);
  const add = useCallback(async (files: FileList | File[]) => {
    if (!sessionId) return;
    const chosen = Array.from(files);
    const reserved = itemsRef.current.filter((item) => !item.message_id).length + failedRef.current.length + inFlight.current.size;
    if (chosen.length + reserved > maxMessageCount) {
      setError(`Choose up to ${maxMessageCount} ${maxMessageCount === 1 ? "file" : "files"} for one message.`);
      return;
    }
    setError(null);
    await Promise.all(chosen.map((file) => upload(sessionId, file, crypto.randomUUID())));
  }, [sessionId, maxMessageCount, upload]);
  const retryUpload = useCallback(async (failed: FailedUpload) => {
    if (sessionId) await upload(sessionId, failed.file, failed.key);
  }, [sessionId, upload]);
  const discardFailed = useCallback((key: string) => {
    failedRef.current = failedRef.current.filter((item) => item.key !== key);
    setFailedUploads(failedRef.current);
    setError(null);
  }, []);
  const change = useCallback(async (item: Attachment, action: "remove" | "retry") => {
    if (!sessionId) return;
    const scope = generation.current;
    setError(null);
    try {
      await changeAttachment(sessionId, item, action);
      if (!isCurrent(sessionId, scope)) return;
      appliedSequence.current = ++refreshSequence.current;
      itemsRef.current = action === "remove"
        ? itemsRef.current.flatMap((existing) => existing.id !== item.id ? [existing] : item.message_id ? [{ ...existing, detached_at: new Date().toISOString() }] : [])
        : itemsRef.current.map((existing) => existing.id === item.id ? { ...existing, status: "UPLOADED", error_message: null } : existing);
      setItems(itemsRef.current);
      await refresh(sessionId);
    } catch (reason: unknown) {
      if (isCurrent(sessionId, scope)) setError(reason instanceof Error ? reason.message : "Could not update file.");
    }
  }, [sessionId, isCurrent, refresh]);
  const visibleItems = stateSession === sessionId ? items : [];
  return {
    items: visibleItems,
    error: stateSession === sessionId ? error ?? loadError : null,
    uploading: stateSession === sessionId ? uploading : 0,
    failedUploads: stateSession === sessionId ? failedUploads : [],
    retryUpload, discardFailed, add, change, refresh,
    pending: visibleItems.filter((item) => !item.message_id),
    active: visibleItems.filter((item) => item.message_id && !item.detached_at),
  };
}

export function AttachmentControls({ disabled, files }: { disabled: boolean; files: ReturnType<typeof usePlaygroundAttachments> }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <input ref={input} type="file" multiple hidden accept=".pdf,.txt,.md,.markdown,.csv,.docx,.png,.jpg,.jpeg" disabled={disabled} onChange={(event) => { if (event.target.files) void files.add(event.target.files); event.currentTarget.value = ""; }} />
    <span className="sr-only" id="playground-attachment-types">Attach a PDF, text, Markdown, CSV, DOCX, PNG, or JPEG file.</span>
    <button type="button" className="icon-button composer-attach-button" aria-label="Attach files" aria-describedby="playground-attachment-types" title="Attach files" disabled={disabled} onClick={() => input.current?.click()}><Paperclip size={19} aria-hidden="true" /></button>
  </>;
}

export function AttachmentStatus({ disabled, files }: { disabled: boolean; files: ReturnType<typeof usePlaygroundAttachments> }) {
  const visible = [...files.pending, ...files.active];
  if (!visible.length && !files.uploading && !files.failedUploads.length && !files.error) return null;
  return <div className="playground-attachment-status" aria-label="Attached files">
    {files.uploading ? <span role="status"><LoaderCircle className="spin" size={14} /> Uploading {files.uploading} file(s)…</span> : null}
    {files.error ? <p className="form-error" role="alert">{files.error}</p> : null}
    {files.failedUploads.map((failed) => <div className="attachment-upload-failure" key={failed.key} role="alert"><span className="status-badge error"><span aria-hidden="true" />failed</span><span>{failed.file.name}: {failed.message}</span><button type="button" className="text-button" disabled={disabled} onClick={() => void files.retryUpload(failed)}>Retry</button><button type="button" className="icon-button" aria-label={`Remove ${failed.file.name}`} disabled={disabled} onClick={() => files.discardFailed(failed.key)}><X size={15} /></button></div>)}
    {visible.length ? <ul className="playground-attachment-list">{visible.map((item) => {
      const statusTone = item.status === "READY" ? "success" : item.status === "FAILED" ? "error" : "info";
      const statusLabel = item.message_id ? "in context" : item.status.toLowerCase();
      return <li key={item.id}>
      <FileText size={15} aria-hidden="true" />
      <span className="attachment-file-details">
        <span className="attachment-file-name" title={item.filename}>{item.filename}</span>
        <span className="attachment-file-meta">{Math.ceil(item.size_bytes / 1024)} KB</span>
      </span>
      <span className={`status-badge ${statusTone}`} aria-label={`File status: ${statusLabel}`}><span aria-hidden="true" />{statusLabel}</span>
      {item.error_message ? <span role="alert">{item.error_message}</span> : null}
      {item.status === "FAILED" && !item.message_id ? <button className="icon-button" type="button" disabled={disabled} aria-label={`Retry ${item.filename}`} onClick={() => void files.change(item, "retry")}><RefreshCw size={15} /></button> : null}
      <button className="icon-button" type="button" disabled={disabled} aria-label={`${item.message_id ? "Remove from context" : "Remove"} ${item.filename}`} onClick={() => void files.change(item, "remove")}><X size={15} /></button>
    </li>})}</ul> : null}
    {files.active.length ? <p className="field-helper">Removing a file from context keeps it in conversation history.</p> : null}
  </div>;
}

export function MessageAttachments({ sessionId, ids, items }: { sessionId: string; ids: string[]; items: Attachment[] }) {
  const [error, setError] = useState<string | null>(null);
  async function download(item: Attachment) {
    try {
      const blob = await attachmentBlob(sessionId, item.id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = item.filename; anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setError(null);
    } catch (reason: unknown) { setError(reason instanceof Error ? reason.message : "Could not download file."); }
  }
  const attachments = ids.map((id) => items.find((item) => item.id === id)).filter((item): item is Attachment => Boolean(item));
  return attachments.length ? <div className="message-attachment-list">{attachments.map((item) => <div className="message-attachment-item" key={item.id}><button type="button" className="message-attachment-card" onClick={() => void download(item)} aria-label={`Download ${item.filename}`}>
    <span className="message-attachment-icon"><FileText size={18} aria-hidden="true" /></span>
    <span className="message-attachment-details"><span className="message-attachment-name" title={item.filename}>{item.filename}</span><span className="message-attachment-meta">{attachmentTypeLabel(item.filename)} · {attachmentSizeLabel(item.size_bytes)}</span></span>
    <Download className="message-attachment-download" size={16} aria-hidden="true" />
  </button>{item.mime_type.startsWith("image/") && item.status === "READY" ? <ImagePreview sessionId={sessionId} item={item} /> : null}</div>)}{error ? <p className="message-attachment-error" role="alert">{error}</p> : null}</div> : null;
}

function attachmentTypeLabel(filename: string): string {
  const extension = filename.split(".").pop();
  return extension && extension !== filename ? extension.toUpperCase() : "FILE";
}

function attachmentSizeLabel(sizeBytes: number): string {
  return sizeBytes < 1024 ? `${sizeBytes} B` : `${Math.round(sizeBytes / 1024)} KB`;
}

function ImagePreview({ sessionId, item }: { sessionId: string; item: Attachment }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    void attachmentBlob(sessionId, item.id, true).then((blob) => {
      if (cancelled) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => { if (!cancelled) setUrl(null); });
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [sessionId, item.id]);
  // The authenticated preview is a short-lived object URL, not a public image URL.
  // eslint-disable-next-line @next/next/no-img-element
  return url ? <img src={url} alt={`Preview of ${item.filename}`} className="playground-attachment-preview" /> : null;
}
