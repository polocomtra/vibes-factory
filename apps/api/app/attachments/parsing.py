"""Bounded text extraction for conversation attachments.

These helpers do not execute file contents or follow document relationships.
Callers must enforce upload limits and run parsing in a bounded worker process.
"""

import csv
import warnings
from dataclasses import dataclass
from io import BytesIO, StringIO
from pathlib import Path
from xml.etree import ElementTree
from zipfile import BadZipFile, ZipFile

from PIL import Image, ImageOps, UnidentifiedImageError

from ..knowledge.parsing import DocumentParseError, ParsedSegment, parse_document

_DOCX_EXPANDED_LIMIT = 100 * 1024 * 1024
_WORD_NAMESPACE = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_IMAGE_PIXEL_LIMIT = 20_000_000
_IMAGE_EDGE_LIMIT = 2048


@dataclass(frozen=True)
class ProcessedImage:
    data: bytes
    mime_type: str
    width: int
    height: int


def normalize_image(filename: str, mime_type: str, data: bytes) -> ProcessedImage:
    """Verify and re-encode a bounded image without copying metadata."""
    suffix = Path(filename).suffix.lower()
    formats = {
        ".png": ("PNG", "image/png"),
        ".jpg": ("JPEG", "image/jpeg"),
        ".jpeg": ("JPEG", "image/jpeg"),
    }
    expected = formats.get(suffix)
    if expected is None or mime_type not in {expected[1], "application/octet-stream"}:
        raise DocumentParseError("DOCUMENT_TYPE_UNSUPPORTED", "Invalid image type.")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(BytesIO(data)) as source:
                if source.format != expected[0]:
                    raise DocumentParseError(
                        "DOCUMENT_TYPE_UNSUPPORTED", "The image signature is invalid."
                    )
                if source.width * source.height > _IMAGE_PIXEL_LIMIT:
                    raise DocumentParseError(
                        "DOCUMENT_TOO_LARGE", "The image exceeds 20 megapixels."
                    )
                source.load()
                image = ImageOps.exif_transpose(source)
                image.thumbnail((_IMAGE_EDGE_LIMIT, _IMAGE_EDGE_LIMIT))
                image = image.convert("RGB" if expected[0] == "JPEG" else "RGBA")
                # Construct a fresh image so EXIF, ICC, and other metadata are omitted.
                clean = Image.new(image.mode, image.size)
                clean.paste(image)
                result = BytesIO()
                clean.save(result, format=expected[0])
                return ProcessedImage(result.getvalue(), expected[1], *clean.size)
    except DocumentParseError:
        raise
    except (
        Image.DecompressionBombWarning,
        Image.DecompressionBombError,
        UnidentifiedImageError,
        OSError,
        ValueError,
    ) as exc:
        raise DocumentParseError(
            "DOCUMENT_PARSE_FAILED", "The image is invalid."
        ) from exc


def parse_attachment(filename: str, mime_type: str, data: bytes) -> list[ParsedSegment]:
    """Extract source-labelled segments from an accepted document."""
    suffix = Path(filename).suffix.lower()
    if suffix == ".csv":
        if mime_type not in {"text/csv", "text/plain", "application/octet-stream"}:
            raise DocumentParseError("DOCUMENT_TYPE_UNSUPPORTED", "Invalid CSV type.")
        try:
            rows = list(csv.reader(StringIO(data.decode("utf-8-sig")), strict=True))
        except (UnicodeDecodeError, csv.Error) as exc:
            raise DocumentParseError(
                "DOCUMENT_PARSE_FAILED", "The CSV could not be parsed as UTF-8."
            ) from exc
        segments = [
            ParsedSegment(" | ".join(row), None, f"Row {index}")
            for index, row in enumerate(rows, 1)
            if any(cell.strip() for cell in row)
        ]
    elif suffix == ".docx":
        if mime_type not in {
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/octet-stream",
        }:
            raise DocumentParseError("DOCUMENT_TYPE_UNSUPPORTED", "Invalid DOCX type.")
        try:
            with ZipFile(BytesIO(data)) as archive:
                entries = archive.infolist()
                if sum(entry.file_size for entry in entries) > _DOCX_EXPANDED_LIMIT:
                    raise DocumentParseError(
                        "DOCUMENT_TOO_LARGE", "The expanded DOCX is too large."
                    )
                names = [entry.filename for entry in entries]
                if names.count("word/document.xml") != 1:
                    raise ValueError("Invalid document body")
                xml = archive.read("word/document.xml")
            xml_text = xml.decode("utf-8-sig")
            if "<!DOCTYPE" in xml_text.upper() or "<!ENTITY" in xml_text.upper():
                raise ValueError("Document declarations are not supported")
            root = ElementTree.fromstring(xml_text)
            paragraphs = [
                "".join(
                    node.text or "" for node in paragraph.iter(_WORD_NAMESPACE + "t")
                )
                for paragraph in root.iter(_WORD_NAMESPACE + "p")
            ]
            segments = [
                ParsedSegment(text, None, f"Paragraph {index}")
                for index, text in enumerate(paragraphs, 1)
                if text.strip()
            ]
        except DocumentParseError:
            raise
        except (BadZipFile, KeyError, ValueError, ElementTree.ParseError) as exc:
            raise DocumentParseError(
                "DOCUMENT_PARSE_FAILED", "The DOCX could not be parsed."
            ) from exc
    elif suffix in {".pdf", ".txt", ".md", ".markdown"}:
        if suffix == ".pdf" and mime_type != "application/pdf":
            raise DocumentParseError("DOCUMENT_TYPE_UNSUPPORTED", "Invalid PDF type.")
        if suffix != ".pdf" and mime_type == "application/pdf":
            raise DocumentParseError(
                "DOCUMENT_TYPE_UNSUPPORTED", "Invalid document type."
            )
        return parse_document(filename, mime_type, data)
    else:
        raise DocumentParseError("DOCUMENT_TYPE_UNSUPPORTED", "Unsupported file type.")
    if not segments:
        raise DocumentParseError(
            "DOCUMENT_NO_EXTRACTABLE_TEXT", "The document has no extractable text."
        )
    return segments
