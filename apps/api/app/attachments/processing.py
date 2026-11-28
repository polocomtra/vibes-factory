"""Run untrusted attachment parsing in a disposable, bounded process."""

from __future__ import annotations

import asyncio
import logging
import multiprocessing
import sys
import warnings
from dataclasses import asdict, dataclass
from multiprocessing.connection import Connection
from pathlib import Path
from typing import Any

from ..knowledge.parsing import DocumentParseError
from .parsing import normalize_image, parse_attachment

_MEMORY_LIMIT_BYTES = 768 * 1024 * 1024
_TIMEOUT_SECONDS = 30.0


@dataclass(frozen=True)
class ProcessedAttachment:
    kind: str
    content: bytes
    mime_type: str


def _child(connection: Connection, filename: str, mime_type: str, data: bytes) -> None:
    # Parser diagnostics can include document-controlled keys or metadata. This
    # disposable child reports only normalized errors over its private pipe.
    logging.disable(logging.CRITICAL)
    warnings.simplefilter("ignore")
    try:
        if sys.platform.startswith("linux"):
            import resource

            resource.setrlimit(resource.RLIMIT_AS, (_MEMORY_LIMIT_BYTES,) * 2)
            resource.setrlimit(resource.RLIMIT_CPU, (30, 31))
        suffix = Path(filename).suffix.lower()
        if suffix in {".png", ".jpg", ".jpeg"}:
            image = normalize_image(filename, mime_type, data)
            result = ProcessedAttachment("image", image.data, image.mime_type)
        else:
            import json

            segments = parse_attachment(filename, mime_type, data)
            content = json.dumps(
                [asdict(segment) for segment in segments], ensure_ascii=False
            ).encode("utf-8")
            result = ProcessedAttachment("document", content, "application/json")
        connection.send(("ok", result))
    except DocumentParseError as error:
        connection.send(("error", error.code, error.message))
    except Exception:
        connection.send(
            ("error", "DOCUMENT_PARSE_FAILED", "The file could not be processed.")
        )
    finally:
        connection.close()


def process_attachment(
    filename: str, mime_type: str, data: bytes, *, timeout: float = _TIMEOUT_SECONDS
) -> ProcessedAttachment:
    """Process one file, terminating its process when it exceeds the time limit."""
    context = multiprocessing.get_context("spawn")
    parent, child = context.Pipe(duplex=False)
    process = context.Process(target=_child, args=(child, filename, mime_type, data))
    try:
        process.start()
        child.close()
        if not parent.poll(timeout):
            raise DocumentParseError(
                "DOCUMENT_PARSE_TIMEOUT", "File processing timed out."
            )
        try:
            response: Any = parent.recv()
        except EOFError as exc:
            raise DocumentParseError(
                "DOCUMENT_PARSE_FAILED", "The file could not be processed."
            ) from exc
        if response[0] == "error":
            raise DocumentParseError(response[1], response[2])
        return response[1]  # type: ignore[no-any-return]
    finally:
        parent.close()
        child.close()
        if process.is_alive():
            process.terminate()
        if process.pid is not None:
            process.join()
        process.close()


async def process_attachment_async(
    filename: str, mime_type: str, data: bytes
) -> ProcessedAttachment:
    return await asyncio.to_thread(process_attachment, filename, mime_type, data)
