import pytest

from apps.api.app.attachments.validation import (
    safe_filename,
    validate_metadata,
    validate_signature,
)
from apps.api.app.config import Settings
from apps.api.app.knowledge.parsing import DocumentParseError


def test_filename_does_not_include_client_path_or_control_characters() -> None:
    assert safe_filename("../private\\report\n.csv") == "report.csv"


def test_metadata_normalizes_mime_and_uses_image_limit() -> None:
    settings = Settings(_env_file=None, max_attachment_image_bytes=123)
    assert validate_metadata("photo.jpg", "application/octet-stream", settings) == (
        "photo.jpg",
        "image/jpeg",
        123,
    )


@pytest.mark.parametrize(
    ("name", "mime"),
    [("a.exe", "application/octet-stream"), ("a.jpg", "application/pdf")],
)
def test_metadata_rejects_disallowed_types(name: str, mime: str) -> None:
    with pytest.raises(DocumentParseError):
        validate_metadata(name, mime, Settings(_env_file=None))


def test_signature_rejects_disguised_binary() -> None:
    with pytest.raises(DocumentParseError):
        validate_signature("image/png", b"%PDF-fake")
