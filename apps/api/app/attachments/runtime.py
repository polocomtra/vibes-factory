"""Resolve immutable attachment references into bounded in-memory model input."""

import hashlib
import json
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from io import BytesIO
from typing import Any, Literal, cast
from uuid import UUID

from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings
from ..knowledge.storage import BlobStore
from ..model_providers.contracts import ModelImage
from ..models import SessionAttachment
from .contracts import AttachmentReference
from .service import AttachmentError

_ATTACHMENT_MARKER = re.compile(r"\[F:([0-9a-fA-F-]{36})\]")


@dataclass(frozen=True)
class AttachmentContext:
    text: str
    images: tuple[ModelImage, ...]
    sources: tuple[dict[str, object], ...]


async def resolve_manifest(
    db: AsyncSession,
    store: BlobStore,
    settings: Settings,
    workspace_id: UUID,
    session_id: UUID,
    manifest: tuple[AttachmentReference, ...],
    guard_text: Callable[[str], Awaitable[str]],
) -> AttachmentContext:
    """Read verified processed content and guard extracted text before use."""
    text_parts: list[str] = []
    images: list[ModelImage] = []
    sources: list[dict[str, object]] = []
    for ref in manifest:
        item = await db.scalar(
            select(SessionAttachment).where(
                SessionAttachment.id == ref.id,
                SessionAttachment.workspace_id == workspace_id,
                SessionAttachment.session_id == session_id,
            )
        )
        if (
            item is None
            or item.checksum_sha256 != ref.checksum_sha256
            or item.processed_sha256 != ref.processed_sha256
            or item.filename != ref.filename
            or item.mime_type != ref.mime_type
            or not item.processed_uri
        ):
            raise AttachmentError(
                "ATTACHMENT_INVALID", "An attachment is no longer available.", 409
            )
        try:
            data = await store.get(item.processed_uri)
        except OSError:
            raise AttachmentError(
                "ATTACHMENT_CONTENT_UNAVAILABLE",
                "An attachment could not be read.",
                409,
            ) from None
        if hashlib.sha256(data).hexdigest() != ref.processed_sha256:
            raise AttachmentError(
                "ATTACHMENT_INTEGRITY_FAILED", "An attachment could not be read.", 409
            )
        if ref.mime_type in {"image/png", "image/jpeg"}:
            try:
                with Image.open(BytesIO(data)) as image:
                    width, height = image.size
                images.append(
                    ModelImage(
                        mime_type=cast(
                            Literal["image/png", "image/jpeg"], ref.mime_type
                        ),
                        data=data,
                        width=width,
                        height=height,
                    )
                )
            except (OSError, ValueError) as exc:
                raise AttachmentError(
                    "ATTACHMENT_INTEGRITY_FAILED",
                    "An attachment could not be read.",
                    409,
                ) from exc
            text_parts.append(f"Image attachment {ref.id}: {ref.filename}")
            sources.append(
                {
                    "attachment_id": str(ref.id),
                    "title": ref.filename,
                    "mime_type": ref.mime_type,
                    "text": "",
                }
            )
            continue
        try:
            segments: Any = json.loads(data)
            if not isinstance(segments, list):
                raise ValueError("Invalid segments")
            text = "\n".join(
                f"[{segment.get('page') or segment.get('section') or 'document'}] "
                f"{segment['text']}"
                for segment in segments
                if isinstance(segment, dict) and isinstance(segment.get("text"), str)
            )
            if not text:
                raise ValueError("Missing text")
        except (ValueError, UnicodeDecodeError) as exc:
            raise AttachmentError(
                "ATTACHMENT_INTEGRITY_FAILED", "An attachment could not be read.", 409
            ) from exc
        guarded = await guard_text(text)
        text_parts.append(f"File attachment {ref.id}: {ref.filename}\n{guarded}")
        sources.append(
            {
                "attachment_id": str(ref.id),
                "title": ref.filename,
                "mime_type": ref.mime_type,
                "text": guarded,
            }
        )
    text = "\n\n".join(text_parts)
    if (len(text) + 3) // 4 > settings.max_attachment_text_tokens:
        raise AttachmentError(
            "CONTEXT_LIMIT_EXCEEDED",
            "Files exceed the attachment context limit; remove files "
            "or use a Knowledge Base.",
            422,
        )
    return AttachmentContext(text=text, images=tuple(images), sources=tuple(sources))


def referenced_attachment_citations(
    response: str, manifest: tuple[AttachmentReference, ...]
) -> tuple[dict[str, object], ...]:
    """Create attribution-only citations for file IDs explicitly cited by output."""
    by_id = {str(item.id): item for item in manifest}
    citations: list[dict[str, object]] = []
    seen: set[str] = set()
    for attachment_id in _ATTACHMENT_MARKER.findall(response):
        key = attachment_id.lower()
        reference = by_id.get(key) or by_id.get(attachment_id)
        if reference is None or key in seen:
            continue
        seen.add(key)
        citations.append(
            {
                "marker": f"F:{reference.id}",
                "chunk_id": None,
                "document_id": None,
                "knowledge_base_id": None,
                "source_name": reference.filename,
                "page": None,
                "section": None,
                "score": None,
                "generation": None,
                "excerpt": "",
                "artifact_id": None,
                "attachment_id": str(reference.id),
                "source_url": None,
            }
        )
    return tuple(citations)
