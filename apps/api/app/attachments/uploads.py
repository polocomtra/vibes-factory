"""Bound multipart parsing after authorization, including chunked requests."""

from fastapi import Request
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException
from starlette.formparsers import MultiPartException
from starlette.types import Message

from ..config import Settings
from .service import AttachmentError
from .validation import validate_metadata

# Allow room for one part's headers and boundaries, not additional uploads.
_MULTIPART_OVERHEAD_BYTES = 64 * 1024


async def read_upload(request: Request, settings: Settings) -> tuple[str, str, bytes]:
    """Read exactly one file without allowing the multipart spool to grow forever."""
    body_limit = (
        max(settings.max_attachment_document_bytes, settings.max_attachment_image_bytes)
        + _MULTIPART_OVERHEAD_BYTES
    )
    length = request.headers.get("content-length")
    if length is not None:
        try:
            size = int(length)
            if size < 0:
                raise ValueError
        except ValueError:
            raise AttachmentError(
                "VALIDATION_ERROR", "The upload length is invalid.", 422
            ) from None
        if size > body_limit:
            raise AttachmentError(
                "DOCUMENT_TOO_LARGE", "The upload exceeds the size limit.", 413
            )
    received = 0
    oversized = False

    async def receive() -> Message:
        nonlocal received, oversized
        message = await request.receive()
        if message["type"] == "http.request":
            received += len(message.get("body", b""))
            if received > body_limit:
                oversized = True
                # Starlette closes partially spooled files for MultiPartException.
                raise MultiPartException("The upload exceeds the size limit.")
        return message

    bounded = Request(request.scope, receive=receive)
    try:
        async with bounded.form(max_files=1, max_fields=0) as form:
            file = form.get("file")
            if not isinstance(file, UploadFile) or len(form) != 1:
                raise AttachmentError(
                    "VALIDATION_ERROR", "Supply exactly one file named 'file'.", 422
                )
            filename, mime, limit = validate_metadata(
                file.filename or "",
                file.content_type or "application/octet-stream",
                settings,
            )
            if file.size is not None and file.size > limit:
                raise AttachmentError(
                    "DOCUMENT_TOO_LARGE", "The file exceeds the upload size limit.", 413
                )
            data = await file.read(limit + 1)
            if len(data) > limit:
                raise AttachmentError(
                    "DOCUMENT_TOO_LARGE", "The file exceeds the upload size limit.", 413
                )
            return filename, mime, data
    except (HTTPException, MultiPartException):
        if oversized:
            raise AttachmentError(
                "DOCUMENT_TOO_LARGE", "The upload exceeds the size limit.", 413
            ) from None
        raise AttachmentError(
            "VALIDATION_ERROR", "Supply exactly one valid multipart file.", 422
        ) from None
