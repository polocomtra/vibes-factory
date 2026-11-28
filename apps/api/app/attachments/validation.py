"""Upload validation for private conversation attachments."""

import re
from pathlib import PurePosixPath

from ..config import Settings
from ..knowledge.parsing import DocumentParseError

_TYPES = {
    ".pdf": ("application/pdf", {"application/pdf", "application/octet-stream"}),
    ".txt": ("text/plain", {"text/plain", "application/octet-stream"}),
    ".md": (
        "text/markdown",
        {"text/markdown", "text/plain", "application/octet-stream"},
    ),
    ".markdown": (
        "text/markdown",
        {"text/markdown", "text/plain", "application/octet-stream"},
    ),
    ".csv": (
        "text/csv",
        {
            "text/csv",
            "text/plain",
            "application/octet-stream",
            "application/vnd.ms-excel",
        },
    ),
    ".docx": (
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        {
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/octet-stream",
        },
    ),
    ".png": ("image/png", {"image/png", "application/octet-stream"}),
    ".jpg": ("image/jpeg", {"image/jpeg", "application/octet-stream"}),
    ".jpeg": ("image/jpeg", {"image/jpeg", "application/octet-stream"}),
}


def safe_filename(value: str) -> str:
    """Return a display-only basename with control and path characters removed."""
    name = PurePosixPath(value.replace("\\", "/")).name
    name = re.sub(r"[\x00-\x1f\x7f]", "", name).strip()
    if not name or name in {".", ".."} or len(name) > 255:
        raise DocumentParseError("ATTACHMENT_INVALID_NAME", "The filename is invalid.")
    return name


def validate_metadata(
    filename: str, declared_mime: str, settings: Settings
) -> tuple[str, str, int]:
    filename = safe_filename(filename)
    suffix = PurePosixPath(filename).suffix.lower()
    item = _TYPES.get(suffix)
    if item is None or declared_mime.lower() not in item[1]:
        raise DocumentParseError(
            "DOCUMENT_TYPE_UNSUPPORTED", "This file type is not supported."
        )
    limit = (
        settings.max_attachment_image_bytes
        if item[0].startswith("image/")
        else settings.max_attachment_document_bytes
    )
    return filename, item[0], limit


def validate_signature(mime_type: str, data: bytes) -> None:
    if not data:
        raise DocumentParseError("DOCUMENT_EMPTY", "The file is empty.")
    signatures = {
        "application/pdf": b"%PDF-",
        (
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        ): b"PK\x03\x04",
        "image/png": b"\x89PNG\r\n\x1a\n",
        "image/jpeg": b"\xff\xd8\xff",
    }
    signature = signatures.get(mime_type)
    if signature is not None and not data.startswith(signature):
        raise DocumentParseError(
            "DOCUMENT_TYPE_UNSUPPORTED", "The file signature does not match its type."
        )
