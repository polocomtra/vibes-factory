# ADR-016: Session-scoped Playground attachments

**Status:** Accepted  
**Date:** 2026-11-28

## Decision

Playground uploads belong to one authenticated session and remain separate from
Knowledge Bases and generated run artifacts. Originals and normalized/parser
outputs live in the existing private BlobStore. PostgreSQL owns attachment
metadata, lifecycle state, and leased processing/cleanup jobs.

Only READY attachments explicitly selected on a new user message are bound to
that message. Previously submitted files remain active context until detached.
Each Run freezes its attachment IDs and source/content hashes in
`run_attachments`; detaching a file affects later Runs without changing queued
or historical Runs. The model receives one separately labeled untrusted
attachment context block, and model-facing extracted text is re-evaluated by
input guardrails on every Run.

Images are normalized, metadata-stripped and passed only through provider
adapters with confirmed vision support. Binary data, extracted content and
storage locations remain out of ordinary traces, logs, SSE events and job
payloads. Source citations must resolve to a source included in that Run.

## Consequences

- Session ownership and workspace membership are checked at every upload,
  status, download, preview, detach and delete operation.
- No attachment embeddings or cross-session search are introduced.
- Pending uploads expire after 24 hours; submitted originals follow session
  history retention.
- Upload and context limits are configuration-backed and never cause silent
  truncation.
- Authenticate and authorize before multipart parsing. Bound the streamed
  request body, including requests without Content-Length, and accept one file
  part only. Pending uploads are capped at the configured per-message count.
- Unexpected processing/storage failures use bounded job retries with backoff;
  exhausted attempts expose a safe FAILED state with an explicit retry action.
- Deleting a session/workspace must schedule BlobStore cleanup before database
  cascade deletion is introduced.

## Alternatives considered

- **Put uploads in Knowledge Bases:** rejected because Playground context is
  session-private, turn-scoped and should not become a reusable corpus.
- **Copy content into message history:** rejected because it duplicates large
  data in PostgreSQL, traces and every later model request.
- **Expose attachments to tools or child agents:** rejected because that would
  bypass existing tool authorization and broaden data access.
