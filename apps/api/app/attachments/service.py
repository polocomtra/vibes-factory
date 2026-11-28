"""Session attachment registration and private object storage."""

import hashlib
from uuid import uuid4

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings
from ..knowledge.parsing import DocumentParseError
from ..knowledge.storage import BlobStore
from ..models import DocumentStatus, Job, JobStatus, JobType, Session, SessionAttachment
from .validation import validate_metadata, validate_signature


class AttachmentError(Exception):
    def __init__(self, code: str, message: str, status_code: int) -> None:
        self.code = code
        self.message = message
        self.status_code = status_code
        super().__init__(message)


async def register_attachment(
    db: AsyncSession,
    store: BlobStore,
    settings: Settings,
    conversation: Session,
    filename: str,
    declared_mime: str,
    data: bytes,
    idempotency_key: str,
) -> tuple[SessionAttachment, bool]:
    """Register one upload and its processing job while holding the session lock.

    The caller must authorize the session; this function commits the transaction.
    """
    if not idempotency_key or len(idempotency_key) > 255:
        raise AttachmentError(
            "IDEMPOTENCY_KEY_REQUIRED", "A valid Idempotency-Key is required.", 422
        )
    try:
        filename, mime_type, limit = validate_metadata(
            filename, declared_mime, settings
        )
        validate_signature(mime_type, data)
    except DocumentParseError as exc:
        raise AttachmentError(exc.code, exc.message, 422) from exc
    if len(data) > limit:
        raise AttachmentError(
            "DOCUMENT_TOO_LARGE", "The file exceeds the upload size limit.", 413
        )
    locked = await db.scalar(
        select(Session).where(Session.id == conversation.id).with_for_update()
    )
    if (
        locked is None
        or locked.workspace_id != conversation.workspace_id
        or locked.user_id != conversation.user_id
    ):
        raise AttachmentError("RESOURCE_NOT_FOUND", "The session was not found.", 404)
    if locked.user_id is None:
        raise AttachmentError("RESOURCE_NOT_FOUND", "The session was not found.", 404)
    digest = hashlib.sha256(data).hexdigest()
    key_hash = hashlib.sha256(idempotency_key.encode()).hexdigest()
    existing = await db.scalar(
        select(SessionAttachment).where(
            SessionAttachment.session_id == locked.id,
            SessionAttachment.idempotency_key_hash == key_hash,
        )
    )
    if existing:
        if (existing.checksum_sha256, existing.filename, existing.mime_type) != (
            digest,
            filename,
            mime_type,
        ):
            raise AttachmentError(
                "IDEMPOTENCY_KEY_CONFLICT",
                "The idempotency key was used for a different file.",
                409,
            )
        if existing.status == DocumentStatus.DELETED:
            raise AttachmentError(
                "ATTACHMENT_DELETED",
                "The upload was removed; choose the file again.",
                409,
            )
        return existing, False
    total = await db.scalar(
        select(func.coalesce(func.sum(SessionAttachment.size_bytes), 0)).where(
            SessionAttachment.session_id == locked.id,
            SessionAttachment.workspace_id == locked.workspace_id,
            SessionAttachment.status != DocumentStatus.DELETED,
        )
    )
    if int(total or 0) + len(data) > settings.max_attachment_session_bytes:
        raise AttachmentError(
            "ATTACHMENT_QUOTA_EXCEEDED",
            "The session storage limit has been reached.",
            413,
        )
    pending = await db.scalar(
        select(func.count(SessionAttachment.id)).where(
            SessionAttachment.session_id == locked.id,
            SessionAttachment.workspace_id == locked.workspace_id,
            SessionAttachment.message_id.is_(None),
            SessionAttachment.status != DocumentStatus.DELETED,
        )
    )
    if int(pending or 0) >= settings.max_attachment_message_count:
        raise AttachmentError(
            "ATTACHMENT_LIMIT_EXCEEDED",
            "Submit or remove pending files before uploading more.",
            422,
        )
    attachment_id = uuid4()
    uri = await store.put(f"attachments/{attachment_id}/original", data)
    attachment = SessionAttachment(
        id=attachment_id,
        workspace_id=locked.workspace_id,
        session_id=locked.id,
        user_id=locked.user_id,
        filename=filename,
        mime_type=mime_type,
        size_bytes=len(data),
        checksum_sha256=digest,
        storage_uri=uri,
        idempotency_key_hash=key_hash,
    )
    db.add(attachment)
    db.add(
        Job(
            workspace_id=locked.workspace_id,
            job_type=JobType.ATTACHMENT_PROCESSING,
            status=JobStatus.QUEUED,
            resource_type="attachment",
            resource_id=attachment_id,
            generation=1,
            payload={"attachment_id": str(attachment_id)},
        )
    )
    try:
        await db.commit()
    except Exception:
        await db.rollback()
        await store.delete(uri)
        raise
    return attachment, True
