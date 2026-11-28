import { apiFetch, readApiErrorDetails } from "./api";

export type Attachment = {
  id: string;
  session_id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  status: "UPLOADED" | "PROCESSING" | "READY" | "FAILED";
  error_message: string | null;
  message_id: string | null;
  detached_at: string | null;
};

async function checked(response: Response): Promise<Response> {
  if (!response.ok) throw await readApiErrorDetails(response);
  return response;
}

export async function listAttachments(sessionId: string): Promise<{ items: Attachment[]; maxMessageCount: number }> {
  let cursor: string | null = null;
  const items: Attachment[] = [];
  let maxMessageCount = 5;
  do {
    const query: string = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    const response = await checked(await apiFetch(`/v1/sessions/${sessionId}/attachments${query}`));
    const page: { data: Attachment[]; pagination: { next_cursor: string | null }; limits?: { max_message_count: number } } = await response.json();
    items.push(...page.data);
    cursor = page.pagination.next_cursor;
    maxMessageCount = page.limits?.max_message_count ?? maxMessageCount;
  } while (cursor);
  return { items, maxMessageCount };
}

export async function uploadAttachment(sessionId: string, file: File, key: string): Promise<Attachment> {
  const body = new FormData();
  body.append("file", file);
  const response = await checked(await apiFetch(`/v1/sessions/${sessionId}/attachments`, { method: "POST", body, headers: { "Idempotency-Key": key } }));
  return response.json() as Promise<Attachment>;
}

export async function changeAttachment(sessionId: string, item: Attachment, action: "remove" | "retry"): Promise<void> {
  const path = `/v1/sessions/${sessionId}/attachments/${item.id}`;
  if (action === "retry") await checked(await apiFetch(`${path}/retry`, { method: "POST" }));
  else if (item.message_id) await checked(await apiFetch(path, { method: "PATCH", body: JSON.stringify({ included_in_context: false }) }));
  else await checked(await apiFetch(path, { method: "DELETE" }));
}

export async function attachmentBlob(sessionId: string, id: string, preview = false): Promise<Blob> {
  const response = await checked(await apiFetch(`/v1/sessions/${sessionId}/attachments/${id}/content${preview ? "?preview=true" : ""}`));
  return response.blob();
}
