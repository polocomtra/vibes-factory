import json
from io import BytesIO
from zipfile import ZipFile

import pytest
from PIL import Image

from apps.api.app.attachments.parsing import normalize_image, parse_attachment
from apps.api.app.attachments.processing import process_attachment
from apps.api.app.knowledge.parsing import DocumentParseError


def test_csv_preserves_formulas_as_data_and_labels_rows() -> None:
    segments = parse_attachment("report.csv", "text/csv", b"name,value\nA,=1+2\n")
    assert [(item.text, item.section) for item in segments] == [
        ("name | value", "Row 1"),
        ("A | =1+2", "Row 2"),
    ]


def test_docx_extracts_text_in_document_order() -> None:
    data = BytesIO()
    with ZipFile(data, "w") as archive:
        archive.writestr(
            "word/document.xml",
            '<w:document xmlns:w="http://schemas.openxmlformats.org/'
            'wordprocessingml/2006/main"><w:body><w:p><w:r>'
            "<w:t>Hello</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p>"
            "<w:r><w:t>Table</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
            "</w:body></w:document>",
        )
    segments = parse_attachment("a.docx", "application/octet-stream", data.getvalue())
    assert [item.text for item in segments] == ["Hello", "Table"]


@pytest.mark.parametrize("name,data", [("a.csv", b"\xff"), ("a.docx", b"bad")])
def test_invalid_attachment_returns_normalized_error(name: str, data: bytes) -> None:
    with pytest.raises(DocumentParseError):
        parse_attachment(name, "application/octet-stream", data)


def test_image_is_resized_and_metadata_removed() -> None:
    raw = BytesIO()
    image = Image.new("RGB", (3000, 10), "red")
    exif = Image.Exif()
    exif[270] = "private description"
    image.save(raw, format="JPEG", exif=exif)
    result = normalize_image("photo.jpg", "image/jpeg", raw.getvalue())
    assert result.width == 2048
    with Image.open(BytesIO(result.data)) as output:
        assert not output.getexif()


def test_mismatched_image_signature_is_rejected() -> None:
    raw = BytesIO()
    Image.new("RGB", (1, 1)).save(raw, format="PNG")
    with pytest.raises(DocumentParseError, match="signature"):
        normalize_image("photo.jpg", "image/jpeg", raw.getvalue())


def test_processing_subprocess_returns_document_segments() -> None:
    result = process_attachment("a.csv", "text/csv", b"a,b\n1,2\n")
    assert result.kind == "document"
    assert json.loads(result.content)[1] == {
        "text": "1 | 2",
        "page": None,
        "section": "Row 2",
    }


def test_processing_subprocess_times_out() -> None:
    with pytest.raises(DocumentParseError) as error:
        process_attachment("a.csv", "text/csv", b"a,b", timeout=0.001)
    assert error.value.code == "DOCUMENT_PARSE_TIMEOUT"


def test_docx_rejects_oversized_expansion() -> None:
    data = BytesIO()
    with ZipFile(data, "w") as archive:
        archive.writestr("word/document.xml", b"x" * (100 * 1024 * 1024 + 1))
    with pytest.raises(DocumentParseError) as error:
        parse_attachment("a.docx", "application/octet-stream", data.getvalue())
    assert error.value.code == "DOCUMENT_TOO_LARGE"


def test_docx_rejects_xml_entity_declarations() -> None:
    data = BytesIO()
    with ZipFile(data, "w") as archive:
        archive.writestr(
            "word/document.xml", '<!DOCTYPE x [<!ENTITY a "hello">]><x>&a;</x>'
        )
    with pytest.raises(DocumentParseError) as error:
        parse_attachment("a.docx", "application/octet-stream", data.getvalue())
    assert error.value.code == "DOCUMENT_PARSE_FAILED"


def test_pdf_requires_matching_mime_type() -> None:
    with pytest.raises(DocumentParseError) as error:
        parse_attachment("file.pdf", "text/plain", b"%PDF-")
    assert error.value.code == "DOCUMENT_TYPE_UNSUPPORTED"
