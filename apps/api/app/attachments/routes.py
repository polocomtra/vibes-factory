"""Authenticated, session-owned attachment routes."""

import base64
from datetime import UTC, datetime
from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
)
from pydantic import BaseModel, ConfigDict
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth.dependencies import get_current_user
from ..config import Settings, get_settings
from ..db import get_session
from ..knowledge.parsing import DocumentParseError
from ..knowledge.storage import blob_store_for_settings
from ..models import (
    DocumentStatus,
    Job,
    JobStatus,
    JobType,
    Session,
    SessionAttachment,
    User,
)
from ..sessions.routes import _owned_session
from .service import AttachmentError, register_attachment
from .uploads import read_upload

router = APIRouter(prefix="/v1/sessions/{session_id}/attachments", tags=["attachments"])


class AttachmentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    session_id: UUID
    filename: str
    mime_type: str
    size_bytes: int
    status: DocumentStatus
    error_code: str | None
    error_message: str | None
    message_id: UUID | None
    detached_at: datetime | None
    created_at: datetime


class Pagination(BaseModel):
    next_cursor: str | None = None
    has_more: bool = False


class AttachmentLimits(BaseModel):
    max_message_count: int


class AttachmentCollection(BaseModel):
    data: list[AttachmentResponse]
    pagination: Pagination
    limits: AttachmentLimits


class DetachRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    included_in_context: bool


def fail(code: str, message: str, status: int) -> HTTPException:
    return HTTPException(
        status, detail={"code": code, "message": message, "details": {}}
    )


async def owned_attachment(
    db: AsyncSession, conversation: Session, attachment_id: UUID, *, lock: bool = False
) -> SessionAttachment:
    statement = select(SessionAttachment).where(
        SessionAttachment.id == attachment_id,
        SessionAttachment.session_id == conversation.id,
        SessionAttachment.workspace_id == conversation.workspace_id,
        SessionAttachment.user_id == conversation.user_id,
        SessionAttachment.status != DocumentStatus.DELETED,
    )
    if lock:
        statement = statement.with_for_update()
    item = await db.scalar(statement)
    if item is None:
        raise fail("RESOURCE_NOT_FOUND", "The attachment was not found.", 404)
    return item


@router.post(
    "",
    response_model=AttachmentResponse,
    status_code=202,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "multipart/form-data": {
                    "schema": {
                        "type": "object",
                        "required": ["file"],
                        "properties": {"file": {"type": "string", "format": "binary"}},
                    }
                }
            },
        }
    },
)
async def upload(
    session_id: UUID,
    request: Request,
    idempotency_key: str = Header(alias="Idempotency-Key"),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> AttachmentResponse:
    conversation = await _owned_session(db, session_id, user)
    try:
        filename, mime, data = await read_upload(request, settings)
        item, _ = await register_attachment(
            db,
            blob_store_for_settings(settings),
            settings,
            conversation,
            filename,
            mime,
            data,
            idempotency_key,
        )
        return AttachmentResponse.model_validate(item)
    except DocumentParseError as exc:
        raise fail(exc.code, exc.message, 422) from exc
    except AttachmentError as exc:
        raise fail(exc.code, exc.message, exc.status_code) from exc


@router.get("", response_model=AttachmentCollection)
async def list_attachments(
    session_id: UUID,
    limit: int = Query(50, ge=1, le=100),
    cursor: str | None = None,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> AttachmentCollection:
    conversation = await _owned_session(db, session_id, user)
    statement = select(SessionAttachment).where(
        SessionAttachment.session_id == conversation.id,
        SessionAttachment.workspace_id == conversation.workspace_id,
        SessionAttachment.user_id == user.id,
        SessionAttachment.status != DocumentStatus.DELETED,
    )
    if cursor:
        try:
            decoded = base64.urlsafe_b64decode(
                cursor + "=" * (-len(cursor) % 4)
            ).decode()
            cursor_id = UUID(decoded)
        except (ValueError, UnicodeDecodeError):
            raise fail("VALIDATION_ERROR", "The cursor is invalid.", 422) from None
        statement = statement.where(SessionAttachment.id > cursor_id)
    rows = list(
        (
            await db.scalars(statement.order_by(SessionAttachment.id).limit(limit + 1))
        ).all()
    )
    more = len(rows) > limit
    rows = rows[:limit]
    next_cursor = (
        base64.urlsafe_b64encode(str(rows[-1].id).encode()).decode().rstrip("=")
        if more
        else None
    )
    return AttachmentCollection(
        data=[AttachmentResponse.model_validate(row) for row in rows],
        pagination=Pagination(next_cursor=next_cursor, has_more=more),
        limits=AttachmentLimits(
            max_message_count=settings.max_attachment_message_count
        ),
    )


@router.get("/{attachment_id}", response_model=AttachmentResponse)
async def get_attachment(
    session_id: UUID,
    attachment_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_session),
) -> AttachmentResponse:
    conversation = await _owned_session(db, session_id, user)
    return AttachmentResponse.model_validate(
        await owned_attachment(db, conversation, attachment_id)
    )


@router.get("/{attachment_id}/content")
async def attachment_content(
    session_id: UUID,
    attachment_id: UUID,
    preview: bool = False,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> Response:
    conversation = await _owned_session(db, session_id, user)
    item = await owned_attachment(db, conversation, attachment_id)
    if preview and (
        not item.mime_type.startswith("image/")
        or not item.processed_uri
        or item.status != DocumentStatus.READY
    ):
        raise fail("ATTACHMENT_NOT_READY", "The image preview is not ready.", 409)
    try:
        data = await blob_store_for_settings(settings).get(
            item.processed_uri if preview and item.processed_uri else item.storage_uri
        )
    except OSError:
        raise fail(
            "ATTACHMENT_CONTENT_UNAVAILABLE", "The attachment could not be read.", 409
        ) from None
    from urllib.parse import quote

    disposition = "inline" if preview else "attachment"
    return Response(
        data,
        media_type=item.mime_type,
        headers={
            "Content-Disposition": (
                f"{disposition}; filename*=UTF-8''{quote(item.filename, safe='')}"
            ),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-store",
        },
    )


@router.patch("/{attachment_id}", response_model=AttachmentResponse)
async def detach_attachment(
    session_id: UUID,
    attachment_id: UUID,
    payload: DetachRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_session),
) -> AttachmentResponse:
    conversation = await _owned_session(db, session_id, user)
    await db.scalar(
        select(Session).where(Session.id == conversation.id).with_for_update()
    )
    item = await owned_attachment(db, conversation, attachment_id, lock=True)
    if payload.included_in_context or item.message_id is None:
        raise fail(
            "ATTACHMENT_INVALID_STATE",
            "Only submitted files can be removed from context.",
            409,
        )
    item.detached_at = item.detached_at or datetime.now(UTC)
    await db.commit()
    return AttachmentResponse.model_validate(item)


@router.delete("/{attachment_id}", status_code=204)
async def delete_pending(
    session_id: UUID,
    attachment_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    conversation = await _owned_session(db, session_id, user)
    await db.scalar(
        select(Session).where(Session.id == conversation.id).with_for_update()
    )
    item = await owned_attachment(db, conversation, attachment_id, lock=True)
    if item.message_id is not None:
        raise fail(
            "ATTACHMENT_INVALID_STATE",
            "Submitted files can only be removed from context.",
            409,
        )
    item.status = DocumentStatus.DELETED
    db.add(
        Job(
            workspace_id=item.workspace_id,
            job_type=JobType.ATTACHMENT_CLEANUP,
            status=JobStatus.QUEUED,
            resource_type="attachment",
            resource_id=item.id,
            generation=1,
            payload={},
        )
    )
    await db.commit()
    return Response(status_code=204)


@router.post(
    "/{attachment_id}/retry", response_model=AttachmentResponse, status_code=202
)
async def retry_attachment(
    session_id: UUID,
    attachment_id: UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_session),
) -> AttachmentResponse:
    conversation = await _owned_session(db, session_id, user)
    await db.scalar(
        select(Session).where(Session.id == conversation.id).with_for_update()
    )
    item = await owned_attachment(db, conversation, attachment_id, lock=True)
    if item.status != DocumentStatus.FAILED or item.message_id is not None:
        raise fail(
            "ATTACHMENT_INVALID_STATE", "Only failed pending files can be retried.", 409
        )
    generation = await db.scalar(
        select(func.max(Job.generation)).where(
            Job.job_type == JobType.ATTACHMENT_PROCESSING, Job.resource_id == item.id
        )
    )
    item.status = DocumentStatus.UPLOADED
    item.error_code = None
    item.error_message = None
    db.add(
        Job(
            workspace_id=item.workspace_id,
            job_type=JobType.ATTACHMENT_PROCESSING,
            status=JobStatus.QUEUED,
            resource_type="attachment",
            resource_id=item.id,
            generation=(generation or 0) + 1,
            payload={},
        )
    )
    await db.commit()
    return AttachmentResponse.model_validate(item)
