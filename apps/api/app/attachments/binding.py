"""Prepare and bind immutable file manifests while the session is locked."""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings
from ..models import (
    DocumentStatus,
    Message,
    MessageRole,
    Run,
    RunAttachment,
    Session,
    SessionAttachment,
)
from .contracts import AttachmentReference
from .service import AttachmentError


async def prepare_manifest(
    db: AsyncSession,
    conversation: Session,
    user_id: UUID,
    selected_ids: list[UUID],
    settings: Settings,
) -> tuple[AttachmentReference, ...]:
    """Lock the conversation and freeze active and newly submitted attachments.

    The caller must keep the transaction open until `bind_manifest` and run
    creation commit, or roll it back on failure.
    """
    if len(selected_ids) > settings.max_attachment_message_count or len(
        set(selected_ids)
    ) != len(selected_ids):
        raise AttachmentError(
            "ATTACHMENT_INVALID", "The file selection is invalid.", 422
        )
    locked = await db.scalar(
        select(Session)
        .where(
            Session.id == conversation.id,
            Session.workspace_id == conversation.workspace_id,
            Session.user_id == user_id,
        )
        .with_for_update()
    )
    if locked is None:
        raise AttachmentError("RESOURCE_NOT_FOUND", "The session was not found.", 404)
    rows = list(
        (
            await db.scalars(
                select(SessionAttachment).where(
                    SessionAttachment.session_id == locked.id,
                    SessionAttachment.workspace_id == locked.workspace_id,
                    SessionAttachment.user_id == user_id,
                    SessionAttachment.status != DocumentStatus.DELETED,
                )
            )
        ).all()
    )
    selected_set = set(selected_ids)
    selected = [row for row in rows if row.id in selected_set]
    if len(selected) != len(selected_set) or any(
        row.status != DocumentStatus.READY
        or row.message_id is not None
        or not row.processed_uri
        or not row.processed_sha256
        for row in selected
    ):
        raise AttachmentError(
            "ATTACHMENT_NOT_READY", "A selected file is unavailable or not ready.", 422
        )
    active = [
        row
        for row in rows
        if row.message_id is not None
        and row.detached_at is None
        and row.status == DocumentStatus.READY
    ]
    if len(active) + len(selected) > settings.max_attachment_active_count:
        raise AttachmentError(
            "ATTACHMENT_LIMIT_EXCEEDED",
            "Too many files are active in this conversation.",
            422,
        )
    if any(not row.processed_uri or not row.processed_sha256 for row in active):
        raise AttachmentError(
            "ATTACHMENT_NOT_READY", "An active file is unavailable.", 409
        )
    return tuple(
        AttachmentReference(
            id=row.id,
            filename=row.filename,
            mime_type=row.mime_type,
            checksum_sha256=row.checksum_sha256,
            processed_sha256=row.processed_sha256 or "",
            newly_attached=row.id in selected_set,
        )
        for row in sorted(active + selected, key=lambda row: str(row.id))
    )


async def bind_manifest(
    db: AsyncSession,
    conversation: Session,
    run: Run,
    message: Message,
    manifest: tuple[AttachmentReference, ...],
) -> None:
    """Bind a previously prepared manifest to a run and its user message."""
    if (
        run.session_id != conversation.id
        or message.session_id != conversation.id
        or run.workspace_id != conversation.workspace_id
        or message.workspace_id != conversation.workspace_id
        or message.run_id != run.id
        or message.role != MessageRole.USER
        or run.agent_id != conversation.agent_id
        or len({item.id for item in manifest}) != len(manifest)
    ):
        raise AttachmentError(
            "ATTACHMENT_INVALID", "The run and session do not match.", 409
        )
    for ref in manifest:
        item = await db.scalar(
            select(SessionAttachment)
            .where(
                SessionAttachment.id == ref.id,
                SessionAttachment.session_id == conversation.id,
                SessionAttachment.workspace_id == conversation.workspace_id,
                SessionAttachment.user_id == conversation.user_id,
            )
            .with_for_update()
        )
        if (
            item is None
            or item.status != DocumentStatus.READY
            or item.checksum_sha256 != ref.checksum_sha256
            or item.processed_sha256 != ref.processed_sha256
            or item.filename != ref.filename
            or item.mime_type != ref.mime_type
        ):
            raise AttachmentError(
                "ATTACHMENT_INVALID", "An attachment is no longer available.", 409
            )
        if ref.newly_attached:
            if item.message_id is not None:
                raise AttachmentError(
                    "ATTACHMENT_INVALID",
                    "An attachment has already been submitted.",
                    409,
                )
            item.message_id = message.id
        elif item.message_id is None or item.detached_at is not None:
            raise AttachmentError(
                "ATTACHMENT_INVALID", "An attachment is no longer active.", 409
            )
        db.add(
            RunAttachment(
                run_id=run.id,
                attachment_id=item.id,
                workspace_id=run.workspace_id,
                checksum_sha256=ref.checksum_sha256,
                processed_sha256=ref.processed_sha256,
            )
        )
