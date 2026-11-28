"""Local PostgreSQL leased-queue worker for ingestion and memory extraction."""

import asyncio
import hashlib
import os
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from time import monotonic
from typing import Any, cast
from uuid import UUID, uuid4

import structlog
from sqlalchemy import and_, delete, or_, select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession

from .app.approvals.service import expire_approvals
from .app.approvals.worker import process_approval_resume
from .app.attachments.processing import process_attachment_async
from .app.config import get_settings
from .app.db import SessionFactory, dispose_engine
from .app.evaluations.worker import process_evaluation_batch
from .app.knowledge.embedding import EmbeddingUnavailable, HttpEmbeddingProvider
from .app.knowledge.parsing import DocumentParseError, chunk_segments, parse_document
from .app.knowledge.storage import blob_store_for_settings
from .app.logging import configure_logging
from .app.memory.extraction import extract_candidates, persist_candidates
from .app.model_providers.errors import ProviderError
from .app.model_providers.registry import ModelProviderRegistry
from .app.models import (
    AgentPlan,
    AgentPlanTask,
    AgentRunState,
    AgentVersion,
    Document,
    DocumentChunk,
    DocumentStatus,
    Job,
    JobStatus,
    JobType,
    MemoryStore,
    MemoryType,
    Message,
    PlanTaskStatus,
    Run,
    RunStatus,
    Session,
    SessionAttachment,
    Span,
    SpanStatus,
    SpanType,
)
from .app.runs.async_execution import acquire_run_execution, mark_unsafe_resume
from .app.runtime.budget import ExecutionContext
from .app.runtime.contracts import AgentRunRequest
from .app.runtime.errors import RuntimeExecutionError
from .app.runtime.plan_store import AgentPlanStore
from .app.runtime.service import AgentRuntime
from .app.workflows.chat import process_chat_turn
from .app.workflows.engine import process_workflow_execution

LEASE_SECONDS = 120
HEARTBEAT_SECONDS = 30
logger = structlog.get_logger(__name__)


async def claim_job(worker_id: str) -> Job | None:
    async with SessionFactory() as session:
        now = datetime.now(UTC)
        claimable = or_(
            and_(
                Job.status == JobStatus.QUEUED,
                or_(Job.lease_expires_at.is_(None), Job.lease_expires_at < now),
            ),
            and_(
                Job.status == JobStatus.RUNNING,
                Job.lease_expires_at < now,
            ),
        )
        job = await session.scalar(
            select(Job)
            .where(
                claimable,
                Job.available_at <= now,
            )
            .order_by(Job.available_at, Job.created_at)
            .with_for_update(skip_locked=True)
        )
        if job is None:
            return None
        recovered = job.status == JobStatus.RUNNING
        job.status = JobStatus.RUNNING
        job.attempt_count += 1
        job.lease_owner = worker_id
        job.lease_expires_at = now + timedelta(
            seconds=get_settings().workflow_lease_seconds
        )
        await session.commit()
        logger.info(
            "job_claimed",
            job_id=str(job.id),
            job_type=job.job_type.value,
            resource_id=str(job.resource_id),
            generation=job.generation,
            attempt=job.attempt_count,
            recovered_expired_lease=recovered,
        )
        return job


async def renew_lease(job_id: object, worker_id: str) -> None:
    """Keep a long-running ingestion claim alive in an independent session."""

    while True:
        await asyncio.sleep(HEARTBEAT_SECONDS)
        try:
            async with SessionFactory() as session:
                result = await session.execute(
                    update(Job)
                    .where(
                        Job.id == job_id,
                        Job.status == JobStatus.RUNNING,
                        Job.lease_owner == worker_id,
                    )
                    .values(
                        lease_expires_at=datetime.now(UTC)
                        + timedelta(seconds=get_settings().workflow_lease_seconds)
                    )
                )
                await session.commit()
            if getattr(result, "rowcount", None) != 1:
                logger.warning(
                    "job_lease_lost", job_id=str(job_id), worker_id=worker_id
                )
                return
            logger.info(
                "job_lease_renewed",
                job_id=str(job_id),
                worker_id=worker_id,
                lease_seconds=LEASE_SECONDS,
            )
        except Exception:
            logger.exception("job_lease_renew_failed", job_id=str(job_id))


async def current_document_generation(
    session: AsyncSession, document_id: object
) -> int | None:
    return await session.scalar(
        select(Document.ingestion_generation).where(Document.id == document_id)
    )


async def finish_stale_ingestion(session: AsyncSession, job: Job) -> None:
    current_job = await session.get(Job, job.id)
    if current_job is None:
        return
    current_job.status = JobStatus.COMPLETED
    current_job.result = {"skipped": "stale_generation"}
    current_job.error = None
    current_job.lease_owner = None
    current_job.lease_expires_at = None
    await session.commit()
    logger.info(
        "ingestion_skipped",
        job_id=str(current_job.id),
        document_id=str(current_job.resource_id),
        generation=current_job.generation,
        reason="stale_generation",
    )


async def process_ingestion(job: Job, worker_id: str) -> None:
    settings = get_settings()
    started = monotonic()
    heartbeat = asyncio.create_task(renew_lease(job.id, worker_id))
    logger.info(
        "ingestion_started",
        job_id=str(job.id),
        document_id=str(job.resource_id),
        generation=job.generation,
        attempt=job.attempt_count,
    )
    async with SessionFactory() as session:
        document: Document | None = None
        try:
            current_job = await session.get(Job, job.id)
            if current_job is None:
                logger.error("job_record_missing", job_id=str(job.id))
                return
            job = current_job
            document = await session.get(Document, job.resource_id)
            if document is None or document.status == DocumentStatus.DELETED:
                job.status = JobStatus.COMPLETED
                job.result = {"skipped": "document_missing_or_deleted"}
                job.lease_owner = None
                job.lease_expires_at = None
                await session.commit()
                logger.info(
                    "ingestion_skipped",
                    job_id=str(job.id),
                    document_id=str(job.resource_id),
                    reason="document_missing_or_deleted",
                )
                return
            if document.ingestion_generation != job.generation:
                await finish_stale_ingestion(session, job)
                return
            processing = await session.execute(
                update(Document)
                .where(
                    Document.id == document.id,
                    Document.ingestion_generation == job.generation,
                    Document.status != DocumentStatus.DELETED,
                )
                .values(status=DocumentStatus.PROCESSING)
            )
            if cast(CursorResult[Any], processing).rowcount != 1:
                await finish_stale_ingestion(session, job)
                return
            await session.commit()
            data = await blob_store_for_settings(settings).get(document.storage_uri)
            logger.info(
                "ingestion_blob_loaded",
                job_id=str(job.id),
                document_id=str(document.id),
                bytes=len(data),
                filename=document.filename,
            )
            segments = await asyncio.wait_for(
                asyncio.to_thread(
                    parse_document, document.filename, document.mime_type, data
                ),
                timeout=30,
            )
            logger.info(
                "ingestion_document_parsed",
                job_id=str(job.id),
                document_id=str(document.id),
                segments=len(segments),
                pages=max((segment.page or 0 for segment in segments), default=0),
            )
            chunks = await asyncio.wait_for(
                asyncio.to_thread(chunk_segments, segments), timeout=30
            )
            logger.info(
                "ingestion_chunks_created",
                job_id=str(job.id),
                document_id=str(document.id),
                chunks=len(chunks),
                tokens=sum(chunk.token_count for chunk in chunks),
            )
            provider = HttpEmbeddingProvider(settings)
            embeddings = []
            batch_size = settings.embedding_batch_size
            batch_count = (len(chunks) + batch_size - 1) // batch_size
            logger.info(
                "ingestion_embedding_started",
                job_id=str(job.id),
                document_id=str(document.id),
                batches=batch_count,
                batch_size=batch_size,
                timeout_seconds=settings.embedding_timeout_seconds,
            )
            for batch_index, start in enumerate(
                range(0, len(chunks), batch_size), start=1
            ):
                batch_started = monotonic()
                batch = chunks[start : start + batch_size]
                try:
                    response = await provider.embed(
                        [chunk.text for chunk in batch], "passage"
                    )
                except EmbeddingUnavailable as exc:
                    logger.warning(
                        "ingestion_embedding_batch_failed",
                        job_id=str(job.id),
                        document_id=str(document.id),
                        batch=batch_index,
                        batches=batch_count,
                        texts=len(batch),
                        error_type=type(exc).__name__,
                        error_message=str(exc),
                        elapsed_ms=int((monotonic() - batch_started) * 1000),
                    )
                    raise
                embeddings.extend(response.embeddings)
                logger.info(
                    "ingestion_embedding_batch_completed",
                    job_id=str(job.id),
                    document_id=str(document.id),
                    batch=batch_index,
                    batches=batch_count,
                    texts=len(batch),
                    elapsed_ms=int((monotonic() - batch_started) * 1000),
                )
            await session.execute(
                delete(DocumentChunk).where(
                    DocumentChunk.document_id == document.id,
                    DocumentChunk.ingestion_generation == job.generation,
                )
            )
            for index, (chunk, embedding) in enumerate(
                zip(chunks, embeddings, strict=True)
            ):
                session.add(
                    DocumentChunk(
                        workspace_id=document.workspace_id,
                        knowledge_base_id=document.knowledge_base_id,
                        document_id=document.id,
                        ingestion_generation=job.generation,
                        chunk_index=index,
                        content=chunk.text,
                        embedding=embedding,
                        token_count=chunk.token_count,
                        page_number=chunk.page,
                        section=chunk.section,
                    )
                )
            document_update = await session.execute(
                update(Document)
                .where(
                    Document.id == document.id,
                    Document.ingestion_generation == job.generation,
                )
                .values(
                    page_count=(
                        max((segment.page or 0 for segment in segments), default=0)
                        or None
                    ),
                    chunk_count=len(chunks),
                    token_count=sum(chunk.token_count for chunk in chunks),
                    active_generation=job.generation,
                    status=DocumentStatus.READY,
                    error_code=None,
                    error_message=None,
                )
            )
            if cast(CursorResult[Any], document_update).rowcount != 1:
                await session.rollback()
                await finish_stale_ingestion(session, job)
                return
            job.status = JobStatus.COMPLETED
            job.result = {"chunks": len(chunks), "generation": job.generation}
            job.error = None
            job.lease_owner = None
            job.lease_expires_at = None
            await session.commit()
            logger.info(
                "ingestion_completed",
                job_id=str(job.id),
                document_id=str(document.id),
                generation=job.generation,
                chunks=len(chunks),
                elapsed_ms=int((monotonic() - started) * 1000),
            )
        except DocumentParseError as exc:
            if document is not None:
                generation = await current_document_generation(session, document.id)
                if generation != job.generation:
                    await session.rollback()
                    await finish_stale_ingestion(session, job)
                    return
                await session.execute(
                    update(Document)
                    .where(
                        Document.id == document.id,
                        Document.ingestion_generation == job.generation,
                    )
                    .values(
                        status=DocumentStatus.FAILED,
                        error_code=exc.code,
                        error_message=exc.message,
                    )
                )
            job.status = JobStatus.FAILED
            job.error = {"code": exc.code, "message": exc.message}
            job.lease_owner = None
            job.lease_expires_at = None
            await session.commit()
            logger.warning(
                "ingestion_failed_permanent",
                job_id=str(job.id),
                document_id=str(job.resource_id),
                code=exc.code,
                message=exc.message,
                elapsed_ms=int((monotonic() - started) * 1000),
            )
        except Exception as exc:
            error_code = (
                "EMBEDDING_UNAVAILABLE"
                if isinstance(exc, EmbeddingUnavailable)
                else "INGESTION_FAILED"
            )
            error_message = str(exc)[:500] or type(exc).__name__
            logger.exception(
                "ingestion_attempt_failed",
                job_id=str(job.id),
                document_id=str(job.resource_id),
                attempt=job.attempt_count,
                error_type=type(exc).__name__,
                error_code=error_code,
                error_message=error_message,
            )
            if document is not None:
                generation = await current_document_generation(session, document.id)
                if generation != job.generation:
                    await session.rollback()
                    await finish_stale_ingestion(session, job)
                    return
                await session.execute(
                    update(Document)
                    .where(
                        Document.id == document.id,
                        Document.ingestion_generation == job.generation,
                    )
                    .values(
                        status=(
                            DocumentStatus.FAILED
                            if job.attempt_count >= job.max_attempts
                            else DocumentStatus.UPLOADED
                        ),
                        error_code=error_code,
                        error_message=error_message,
                    )
                )
            if job.attempt_count >= job.max_attempts:
                job.status = JobStatus.FAILED
                job.error = {"code": error_code, "message": error_message}
            else:
                job.status = JobStatus.QUEUED
                job.available_at = datetime.now(UTC) + timedelta(
                    seconds=min(300, 2**job.attempt_count)
                )
                job.error = {
                    "code": "INGESTION_RETRY",
                    "message": "Transient ingestion error.",
                    "last_error": {
                        "code": error_code,
                        "message": error_message,
                    },
                }
            job.lease_owner = None
            job.lease_expires_at = None
            await session.commit()
            event = (
                "ingestion_failed"
                if job.status == JobStatus.FAILED
                else "ingestion_retry_scheduled"
            )
            logger.error(
                event,
                job_id=str(job.id),
                document_id=str(job.resource_id),
                status=job.status.value,
                attempt=job.attempt_count,
                next_attempt_at=(
                    job.available_at.isoformat()
                    if job.status == JobStatus.QUEUED
                    else None
                ),
            )
        finally:
            heartbeat.cancel()
            with suppress(asyncio.CancelledError):
                await heartbeat


async def process_cleanup(job: Job, worker_id: str) -> None:
    settings = get_settings()
    logger.info(
        "cleanup_started",
        job_id=str(job.id),
        document_id=str(job.resource_id),
        worker_id=worker_id,
    )
    async with SessionFactory() as session:
        current_job = await session.get(Job, job.id)
        if current_job is None:
            logger.error("job_record_missing", job_id=str(job.id))
            return
        job = current_job
        document = await session.get(Document, job.resource_id)
        if document:
            await session.execute(
                delete(DocumentChunk).where(DocumentChunk.document_id == document.id)
            )
            await blob_store_for_settings(settings).delete(document.storage_uri)
        job.status = JobStatus.COMPLETED
        job.error = None
        job.lease_owner = None
        job.lease_expires_at = None
        await session.commit()
    logger.info(
        "cleanup_completed", job_id=str(job.id), document_id=str(job.resource_id)
    )


async def process_attachment_job(job: Job, worker_id: str) -> None:
    """Process a private attachment and fence the result by the current lease."""
    heartbeat = asyncio.create_task(renew_lease(job.id, worker_id))
    try:
        async with SessionFactory() as session:
            current_job = await session.scalar(
                select(Job)
                .where(Job.id == job.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            if (
                current_job is None
                or current_job.status != JobStatus.RUNNING
                or current_job.lease_owner != worker_id
                or current_job.lease_expires_at is None
                or current_job.lease_expires_at <= datetime.now(UTC)
            ):
                return
            attachment = await session.scalar(
                select(SessionAttachment)
                .where(SessionAttachment.id == job.resource_id)
                .with_for_update()
            )
            if (
                attachment is None
                or attachment.workspace_id != job.workspace_id
                or attachment.status == DocumentStatus.DELETED
            ):
                current_job.status = JobStatus.COMPLETED
                current_job.result = {"skipped": "attachment_missing"}
                current_job.lease_owner = None
                current_job.lease_expires_at = None
                await session.commit()
                return
            if current_job.attempt_count > current_job.max_attempts:
                raise RuntimeError("Attachment processing attempts exhausted")
            attachment.status = DocumentStatus.PROCESSING
            await session.commit()
            store = blob_store_for_settings(get_settings())
            try:
                data = await store.get(attachment.storage_uri)
                if hashlib.sha256(data).hexdigest() != attachment.checksum_sha256:
                    raise DocumentParseError(
                        "DOCUMENT_INTEGRITY_FAILED", "The stored file is unavailable."
                    )
                processed = await process_attachment_async(
                    attachment.filename, attachment.mime_type, data
                )
                processed_content = processed.content
                digest = hashlib.sha256(processed_content).hexdigest()
                error = None
            except DocumentParseError as exc:
                error = exc
                processed_content = None
                digest = None
            # The worker may have lost its lease while processing. Never let a
            # stale attempt change the attachment or complete the new owner's job.
            current_job = await session.scalar(
                select(Job)
                .where(Job.id == job.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            if (
                current_job is None
                or current_job.status != JobStatus.RUNNING
                or current_job.lease_owner != worker_id
                or current_job.lease_expires_at is None
                or current_job.lease_expires_at <= datetime.now(UTC)
            ):
                await session.rollback()
                return
            attachment = await session.scalar(
                select(SessionAttachment)
                .where(SessionAttachment.id == job.resource_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            if attachment is None:
                await session.rollback()
                return
            if attachment.status == DocumentStatus.DELETED:
                current_job.status = JobStatus.COMPLETED
                current_job.lease_owner = None
                current_job.lease_expires_at = None
                await session.commit()
                return
            uri = (
                await store.put(
                    f"attachments/{attachment.id}/processed/{digest}",
                    processed_content,
                )
                if processed_content is not None and digest is not None
                else None
            )
            attachment.status = DocumentStatus.FAILED if error else DocumentStatus.READY
            attachment.processed_uri = uri
            attachment.processed_sha256 = digest
            attachment.error_code = error.code if error else None
            attachment.error_message = error.message if error else None
            current_job.status = JobStatus.COMPLETED
            current_job.result = {"status": attachment.status.value}
            current_job.lease_owner = None
            current_job.lease_expires_at = None
            await session.commit()
    except Exception:
        # Storage/worker failures are retryable, but must not leave a file in
        # PROCESSING forever. Never log exception text containing private URIs.
        logger.warning("attachment_processing_attempt_failed", job_id=str(job.id))
        await retry_or_fail_attachment_job(job.id, worker_id)
    finally:
        heartbeat.cancel()
        with suppress(asyncio.CancelledError):
            await heartbeat


async def retry_or_fail_attachment_job(job_id: UUID, worker_id: str) -> None:
    """Bound infrastructure retries and reject writes from an expired owner."""
    async with SessionFactory() as session:
        job = await session.scalar(
            select(Job).where(Job.id == job_id).with_for_update()
        )
        if (
            job is None
            or job.status != JobStatus.RUNNING
            or job.lease_owner != worker_id
            or job.lease_expires_at is None
            or job.lease_expires_at <= datetime.now(UTC)
        ):
            return
        attachment = await session.scalar(
            select(SessionAttachment)
            .where(
                SessionAttachment.id == job.resource_id,
                SessionAttachment.workspace_id == job.workspace_id,
            )
            .with_for_update()
        )
        if attachment is None or attachment.status == DocumentStatus.DELETED:
            job.status = JobStatus.COMPLETED
        elif job.attempt_count >= job.max_attempts:
            job.status = JobStatus.FAILED
            attachment.status = DocumentStatus.FAILED
            attachment.error_code = "ATTACHMENT_PROCESSING_FAILED"
            attachment.error_message = "File processing failed. Retry the file."
            job.error = {"code": attachment.error_code}
        else:
            job.status = JobStatus.QUEUED
            job.available_at = datetime.now(UTC) + timedelta(
                seconds=min(60, 2 ** min(job.attempt_count, 6))
            )
            attachment.status = DocumentStatus.UPLOADED
        job.lease_owner = None
        job.lease_expires_at = None
        await session.commit()


async def process_attachment_cleanup(job: Job, worker_id: str) -> None:
    async with SessionFactory() as session:
        current_job = await session.scalar(
            select(Job).where(Job.id == job.id).with_for_update()
        )
        if current_job is None or current_job.lease_owner != worker_id:
            return
        pending = await session.scalar(
            select(Job.id).where(
                Job.job_type == JobType.ATTACHMENT_PROCESSING,
                Job.resource_id == job.resource_id,
                Job.status.in_((JobStatus.QUEUED, JobStatus.RUNNING)),
            )
        )
        if pending is not None:
            current_job.status = JobStatus.QUEUED
            current_job.available_at = datetime.now(UTC) + timedelta(seconds=5)
            current_job.lease_owner = None
            current_job.lease_expires_at = None
            await session.commit()
            return
        attachment = await session.get(SessionAttachment, job.resource_id)
        if attachment and attachment.status == DocumentStatus.DELETED:
            store = blob_store_for_settings(get_settings())
            await store.delete(attachment.storage_uri)
            if attachment.processed_uri:
                await store.delete(attachment.processed_uri)
        current_job.status = JobStatus.COMPLETED
        current_job.lease_owner = None
        current_job.lease_expires_at = None
        await session.commit()


async def sweep_abandoned_attachments(session: AsyncSession) -> int:
    """Queue private blob cleanup for pending uploads older than 24 hours."""
    cutoff = datetime.now(UTC) - timedelta(hours=24)
    candidate_ids = list(
        (
            await session.scalars(
                select(SessionAttachment.id)
                .where(
                    SessionAttachment.created_at < cutoff,
                    SessionAttachment.message_id.is_(None),
                    SessionAttachment.status != DocumentStatus.DELETED,
                )
                .order_by(SessionAttachment.created_at)
                .limit(100)
            )
        ).all()
    )
    queued = 0
    for attachment_id in candidate_ids:
        candidate = await session.get(SessionAttachment, attachment_id)
        if candidate is None:
            continue
        # Serialize expiration with run binding under the owning session lock.
        await session.scalar(
            select(Session).where(Session.id == candidate.session_id).with_for_update()
        )
        attachment = await session.scalar(
            select(SessionAttachment)
            .where(SessionAttachment.id == attachment_id)
            .with_for_update()
        )
        if (
            attachment is None
            or attachment.message_id is not None
            or attachment.status == DocumentStatus.DELETED
            or attachment.created_at >= cutoff
        ):
            continue
        attachment.status = DocumentStatus.DELETED
        session.add(
            Job(
                workspace_id=attachment.workspace_id,
                job_type=JobType.ATTACHMENT_CLEANUP,
                status=JobStatus.QUEUED,
                resource_type="attachment",
                resource_id=attachment.id,
                generation=1,
                payload={},
            )
        )
        queued += 1
    await session.commit()
    return queued


async def process_memory_extraction(job: Job, worker_id: str) -> None:
    """Extract durable facts after a completed run without changing run state."""

    started = monotonic()
    heartbeat = asyncio.create_task(renew_lease(job.id, worker_id))
    try:
        async with SessionFactory() as session:
            current_job = await session.get(Job, job.id)
            if current_job is None:
                logger.error("job_record_missing", job_id=str(job.id))
                return
            job = current_job
            payload = job.payload
            run = await session.get(Run, job.resource_id)
            version = await session.get(
                AgentVersion, UUID(str(payload.get("agent_version_id")))
            )
            store = await session.get(
                MemoryStore, UUID(str(payload.get("memory_store_id")))
            )
            if (
                run is None
                or run.status != RunStatus.COMPLETED
                or version is None
                or store is None
            ):
                job.status = JobStatus.COMPLETED
                job.result = {"skipped": "source_missing"}
                job.lease_owner = None
                job.lease_expires_at = None
                await session.commit()
                return
            messages = await session.scalars(
                select(Message)
                .where(Message.session_id == UUID(str(payload.get("session_id"))))
                .order_by(Message.sequence_no.asc())
            )
            allowed_types = tuple(
                MemoryType(item)
                for item in payload.get("write_types", ["PROFILE", "SEMANTIC"])
                if item in {memory_type.value for memory_type in MemoryType}
            )
            if not allowed_types:
                allowed_types = (MemoryType.PROFILE, MemoryType.SEMANTIC)
            candidates = await extract_candidates(
                ModelProviderRegistry.from_settings(get_settings()),
                version,
                messages.all(),
                allowed_types,
            )
            created = await persist_candidates(
                session,
                HttpEmbeddingProvider(get_settings()),
                store,
                candidates,
                workspace_id=run.workspace_id,
                user_id=UUID(str(payload["user_id"])),
                agent_id=run.agent_id,
                session_id=UUID(str(payload["session_id"])),
                run_id=run.id,
            )
            job.status = JobStatus.COMPLETED
            job.result = {"candidates": len(candidates), "created_or_updated": created}
            job.error = None
            job.lease_owner = None
            job.lease_expires_at = None
            await session.commit()
            logger.info(
                "memory_extraction_completed",
                job_id=str(job.id),
                run_id=str(run.id),
                candidates=len(candidates),
                created_or_updated=created,
                elapsed_ms=int((monotonic() - started) * 1000),
            )
    except ProviderError as error:
        error_code = error.code
        retryable = error.retryable
        async with SessionFactory() as session:
            current_job = await session.get(Job, job.id)
            if current_job is not None:
                if (
                    current_job.attempt_count >= current_job.max_attempts
                    or not retryable
                ):
                    current_job.status = JobStatus.FAILED
                    current_job.error = {
                        "code": error_code,
                        "message": error.safe_message,
                    }
                else:
                    current_job.status = JobStatus.QUEUED
                    current_job.available_at = datetime.now(UTC) + timedelta(
                        seconds=min(300, 2**current_job.attempt_count)
                    )
                    current_job.error = {
                        "code": "MEMORY_EXTRACTION_RETRY",
                        "cause_code": error_code,
                        "message": "Memory extraction will be retried.",
                    }
                current_job.lease_owner = None
                current_job.lease_expires_at = None
                await session.commit()
        logger.warning(
            "memory_extraction_failed",
            job_id=str(job.id),
            error_code=error_code,
            retryable=retryable,
            attempt=job.attempt_count,
        )
    except Exception as error:
        error_code = "MEMORY_OPERATION_FAILED"
        async with SessionFactory() as session:
            current_job = await session.get(Job, job.id)
            if current_job is not None:
                if current_job.attempt_count >= current_job.max_attempts:
                    current_job.status = JobStatus.FAILED
                    current_job.error = {
                        "code": error_code,
                        "message": "Memory extraction failed.",
                    }
                else:
                    current_job.status = JobStatus.QUEUED
                    current_job.available_at = datetime.now(UTC) + timedelta(
                        seconds=min(300, 2**current_job.attempt_count)
                    )
                    current_job.error = {
                        "code": "MEMORY_EXTRACTION_RETRY",
                        "message": "Memory extraction will be retried.",
                    }
                current_job.lease_owner = None
                current_job.lease_expires_at = None
                await session.commit()
        logger.warning(
            "memory_extraction_failed",
            job_id=str(job.id),
            error_type=type(error).__name__,
            attempt=job.attempt_count,
        )
    finally:
        heartbeat.cancel()
        with suppress(asyncio.CancelledError):
            await heartbeat


async def _heartbeat_agent_execution(
    job_id: UUID,
    run_id: UUID,
    worker_id: str,
    epoch: int,
    cancellation_requested: asyncio.Event,
    lease_lost: asyncio.Event,
) -> None:
    """Renew the queue lease and observe durable cancellation/fencing state."""
    interval = min(2, get_settings().workflow_heartbeat_seconds)
    lease_seconds = get_settings().workflow_lease_seconds
    while True:
        await asyncio.sleep(interval)
        try:
            async with SessionFactory() as session:
                now = datetime.now(UTC)
                updated = await session.execute(
                    update(Job)
                    .where(
                        Job.id == job_id,
                        Job.status == JobStatus.RUNNING,
                        Job.lease_owner == worker_id,
                    )
                    .values(lease_expires_at=now + timedelta(seconds=lease_seconds))
                )
                run = await session.get(Run, run_id)
                await session.commit()
                if getattr(updated, "rowcount", 0) != 1:
                    lease_lost.set()
                    return
                if (
                    run is None
                    or run.execution_epoch != epoch
                    or run.status
                    in {RunStatus.COMPLETED, RunStatus.FAILED, RunStatus.CANCELLED}
                ):
                    lease_lost.set()
                    return
                if run.cancellation_requested_at is not None:
                    cancellation_requested.set()
        except asyncio.CancelledError:
            raise
        except Exception:
            # A transient heartbeat failure does not prove loss. The next
            # guarded write still checks the epoch and the loop retries.
            logger.exception("agent_execution_heartbeat_failed", run_id=str(run_id))


async def _finish_agent_job(
    job_id: UUID,
    worker_id: str,
    *,
    status: JobStatus,
    result: dict[str, Any] | None = None,
    error: dict[str, Any] | None = None,
) -> None:
    async with SessionFactory() as session:
        await session.execute(
            update(Job)
            .where(
                Job.id == job_id,
                Job.status == JobStatus.RUNNING,
                Job.lease_owner == worker_id,
            )
            .values(
                status=status,
                result=result,
                error=error,
                lease_owner=None,
                lease_expires_at=None,
            )
        )
        await session.commit()


async def process_agent_execution(job: Job, worker_id: str) -> None:
    """Execute/resume one durable Plan & Execute run under an epoch fence."""
    payload = job.payload if isinstance(job.payload, dict) else {}
    try:
        run_id = UUID(str(payload["run_id"]))
        request = AgentRunRequest.model_validate(payload["request_snapshot"])
    except (KeyError, ValueError, TypeError):
        await _finish_agent_job(
            job.id,
            worker_id,
            status=JobStatus.FAILED,
            error={"code": "AGENT_JOB_INVALID", "message": "The agent job is invalid."},
        )
        logger.error("agent_execution_job_invalid", job_id=str(job.id))
        return

    async with SessionFactory() as session:
        current_job = await session.scalar(
            select(Job)
            .where(
                Job.id == job.id,
                Job.status == JobStatus.RUNNING,
                Job.lease_owner == worker_id,
            )
            .with_for_update()
        )
        run_before = await session.get(Run, run_id)
        if current_job is None or run_before is None:
            await session.rollback()
            return
        was_recovered = run_before.status == RunStatus.RUNNING
        run_workspace_id = run_before.workspace_id
        epoch_result = await acquire_run_execution(session, run_id)
        if epoch_result is None:
            await session.commit()
            await _finish_agent_job(
                job.id,
                worker_id,
                status=JobStatus.COMPLETED,
                result={"run_status": "CANCELLED_OR_TERMINAL"},
            )
            return
        run, epoch = epoch_result
        plan = await session.scalar(
            select(AgentPlan).where(
                AgentPlan.run_id == run_id,
                AgentPlan.workspace_id == run_workspace_id,
            )
        )
        active_task = None
        run_state = await session.scalar(
            select(AgentRunState).where(
                AgentRunState.run_id == run_id,
                AgentRunState.workspace_id == run_workspace_id,
            )
        )
        if plan is not None:
            active_task = await session.scalar(
                select(AgentPlanTask).where(
                    AgentPlanTask.plan_id == plan.id,
                    AgentPlanTask.status == PlanTaskStatus.RUNNING,
                )
            )
        run_metadata = dict(run.metadata_json or {})
        checkpoint_stage = run_metadata.get("execution_checkpoint_stage")
        checkpoint = run_state.checkpoint if run_state is not None else {}
        resumable_task = (
            active_task is not None
            and checkpoint.get("stage") == "TASK_READY"
            and checkpoint.get("current_task_key") == active_task.task_key
        )
        if was_recovered and (
            plan is None
            or (active_task is not None and not resumable_task)
            or checkpoint_stage == "MODEL_CALL_IN_FLIGHT"
        ):
            await session.rollback()
            async with SessionFactory() as fail_session:
                failed = await mark_unsafe_resume(
                    fail_session,
                    run_id,
                    epoch,
                    reason=(
                        "A model/tool operation or planner call was in flight when "
                        "the previous worker lease expired."
                    ),
                )
            await _finish_agent_job(
                job.id,
                worker_id,
                status=JobStatus.COMPLETED if failed else JobStatus.QUEUED,
                result={"run_status": "FAILED_UNSAFE_RESUME"} if failed else None,
                error=({"code": "RUN_RESUME_UNSAFE"} if failed else None),
            )
            return
        if was_recovered:
            await session.execute(
                update(Span)
                .where(
                    Span.run_id == run_id,
                    Span.span_type != SpanType.RUN,
                    Span.status == SpanStatus.RUNNING,
                )
                .values(
                    status=SpanStatus.FAILED,
                    error_json={
                        "code": "WORKER_LEASE_EXPIRED",
                        "message": "Execution resumed from the last safe checkpoint.",
                    },
                    completed_at=datetime.now(UTC),
                )
            )
        run_id = run.id
        budget_usage = run_metadata.get("budget_usage", {})
        counters = dict(budget_usage) if isinstance(budget_usage, dict) else {}
        counters["execution_epoch"] = epoch
        remaining_seconds = (
            (run.deadline_at - datetime.now(UTC)).total_seconds()
            if run.deadline_at is not None
            else float(request.execution_budget.timeout_seconds)
        )
        context = ExecutionContext(
            budget={
                **request.execution_budget.model_dump(),
                "max_agent_runs": request.execution_budget.max_model_calls,
            },
            trace_id=run.trace_id,
            root_run_id=run.id,
            deadline=monotonic() + remaining_seconds,
            counters=counters,
            job_id=job.id,
            execution_owner=worker_id,
        )
        request = request.model_copy(update={"execution_run_id": run.id})
        await AgentPlanStore(
            session,
            execution_epoch=epoch,
            job_id=job.id,
            execution_owner=worker_id,
        ).append_event(
            run,
            "run.resumed" if was_recovered else "run.started",
            {"execution_epoch": epoch},
            deduplication_key=(
                f"run.resumed.{epoch}" if was_recovered else f"run.started.{epoch}"
            ),
        )
        await session.commit()

    cancelled = asyncio.Event()
    lease_lost = asyncio.Event()
    context.cancel_check = lambda: cancelled.is_set() or lease_lost.is_set()
    heartbeat = asyncio.create_task(
        _heartbeat_agent_execution(
            job.id, run_id, worker_id, epoch, cancelled, lease_lost
        )
    )
    try:
        runtime_session = SessionFactory()
        async with runtime_session as session:
            runtime = AgentRuntime(
                session,
                ModelProviderRegistry.from_settings(get_settings()),
            )
            result = await runtime.run(request, execution_context=context)
        if lease_lost.is_set():
            logger.warning("agent_execution_stale_worker_stopped", run_id=str(run_id))
            return
        await _finish_agent_job(
            job.id,
            worker_id,
            status=JobStatus.COMPLETED,
            result={"run_id": str(run_id), "run_status": result.status},
        )
    except RuntimeExecutionError as error:
        if error.code == "RUN_EXECUTION_OWNERSHIP_LOST" or lease_lost.is_set():
            logger.warning("agent_execution_fence_rejected_write", run_id=str(run_id))
            return
        await _finish_agent_job(
            job.id,
            worker_id,
            status=JobStatus.COMPLETED,
            result={"run_id": str(run_id), "run_status": "FAILED"},
            error={"code": error.code, "message": error.message},
        )
    except Exception:
        logger.exception("agent_execution_failed", run_id=str(run_id))
        # Runtime strategy normally persists terminal failures itself. If the
        # worker failed outside that boundary, leave the lease to expire so a
        # new worker can inspect the checkpoint and either resume or fail safe.
    finally:
        heartbeat.cancel()
        with suppress(asyncio.CancelledError):
            await heartbeat


async def run_worker() -> None:
    settings = get_settings()
    configure_logging(settings)
    worker_id = f"worker-{os.getpid()}-{uuid4()}"
    logger.info(
        "worker_started",
        worker_id=worker_id,
        poll_seconds=settings.ingestion_poll_seconds,
        lease_seconds=settings.workflow_lease_seconds,
        heartbeat_seconds=settings.workflow_heartbeat_seconds,
    )
    last_idle_log = monotonic()
    last_approval_sweep = monotonic()
    last_attachment_sweep = monotonic()
    try:
        while True:
            if (
                monotonic() - last_approval_sweep
                >= get_settings().approval_sweep_seconds
            ):
                async with SessionFactory() as sweep_session:
                    await expire_approvals(sweep_session)
                last_approval_sweep = monotonic()
            if monotonic() - last_attachment_sweep >= 300:
                async with SessionFactory() as sweep_session:
                    await sweep_abandoned_attachments(sweep_session)
                last_attachment_sweep = monotonic()
            job = await claim_job(worker_id)
            if job is None:
                if monotonic() - last_idle_log >= 30:
                    logger.info("worker_idle", worker_id=worker_id)
                    last_idle_log = monotonic()
                await asyncio.sleep(get_settings().ingestion_poll_seconds)
                continue
            last_idle_log = monotonic()
            try:
                if job.job_type == JobType.DOCUMENT_INGESTION:
                    await process_ingestion(job, worker_id)
                elif job.job_type == JobType.ATTACHMENT_PROCESSING:
                    await process_attachment_job(job, worker_id)
                elif job.job_type == JobType.ATTACHMENT_CLEANUP:
                    await process_attachment_cleanup(job, worker_id)
                elif job.job_type == JobType.DOCUMENT_CLEANUP:
                    await process_cleanup(job, worker_id)
                elif job.job_type == JobType.MEMORY_EXTRACTION:
                    await process_memory_extraction(job, worker_id)
                elif job.job_type == JobType.WORKFLOW_EXECUTION:
                    await process_workflow_execution(job, worker_id)
                elif job.job_type == JobType.WORKFLOW_CHAT_TURN:
                    await process_chat_turn(job, worker_id)
                elif job.job_type == JobType.APPROVAL_RESUME:
                    await process_approval_resume(job, worker_id)
                elif job.job_type == JobType.EVALUATION_BATCH:
                    await process_evaluation_batch(job, worker_id)
                elif job.job_type == JobType.AGENT_EXECUTION:
                    await process_agent_execution(job, worker_id)
            except Exception:
                logger.exception(
                    "job_processing_crashed",
                    job_id=str(job.id),
                    job_type=job.job_type.value,
                    resource_id=str(job.resource_id),
                )
    finally:
        logger.info("worker_stopped", worker_id=worker_id)
        await dispose_engine()


if __name__ == "__main__":
    asyncio.run(run_worker())
