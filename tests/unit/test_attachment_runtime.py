import hashlib
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from apps.api.app.attachments.contracts import AttachmentReference
from apps.api.app.attachments.runtime import resolve_manifest
from apps.api.app.attachments.service import AttachmentError
from apps.api.app.config import Settings
from apps.api.app.runs.async_execution import payload_fingerprint, request_fingerprint
from apps.api.app.runs.schemas import RunCreateRequest
from apps.api.app.runtime.contracts import (
    AgentRunRequest,
    AgentVersionRuntimeConfig,
    ExecutionBudget,
    RuntimeSession,
    TextInput,
)


@pytest.mark.asyncio
async def test_resolver_guards_document_text_before_including_it() -> None:
    data = json.dumps([{"text": "secret value", "page": 2, "section": None}]).encode()
    digest = hashlib.sha256(data).hexdigest()
    ref = AttachmentReference(
        id=uuid4(),
        filename="a.pdf",
        mime_type="application/pdf",
        checksum_sha256="a" * 64,
        processed_sha256=digest,
        newly_attached=True,
    )
    item = SimpleNamespace(
        filename=ref.filename,
        mime_type=ref.mime_type,
        checksum_sha256=ref.checksum_sha256,
        processed_sha256=digest,
        processed_uri="local://private",
    )
    db = SimpleNamespace(scalar=AsyncMock(return_value=item))
    store = SimpleNamespace(get=AsyncMock(return_value=data))
    guard = AsyncMock(return_value="[REDACTED]")
    result = await resolve_manifest(
        db, store, Settings(_env_file=None), uuid4(), uuid4(), (ref,), guard
    )
    assert "[REDACTED]" in result.text and "secret value" not in result.text
    assert "[2] secret value" in guard.await_args.args[0]


@pytest.mark.asyncio
async def test_resolver_rejects_changed_processed_content() -> None:
    ref = AttachmentReference(
        id=uuid4(),
        filename="a.txt",
        mime_type="text/plain",
        checksum_sha256="a" * 64,
        processed_sha256="b" * 64,
        newly_attached=True,
    )
    item = SimpleNamespace(
        filename=ref.filename,
        mime_type=ref.mime_type,
        checksum_sha256=ref.checksum_sha256,
        processed_sha256=ref.processed_sha256,
        processed_uri="local://private",
    )
    db = SimpleNamespace(scalar=AsyncMock(return_value=item))
    store = SimpleNamespace(get=AsyncMock(return_value=b"changed"))
    with pytest.raises(AttachmentError) as error:
        await resolve_manifest(
            db, store, Settings(_env_file=None), uuid4(), uuid4(), (ref,), AsyncMock()
        )
    assert error.value.code == "ATTACHMENT_INTEGRITY_FAILED"


@pytest.mark.asyncio
async def test_missing_processed_blob_returns_safe_attachment_error() -> None:
    ref = AttachmentReference(
        id=uuid4(),
        filename="a.txt",
        mime_type="text/plain",
        checksum_sha256="a" * 64,
        processed_sha256="b" * 64,
        newly_attached=True,
    )
    item = SimpleNamespace(
        filename=ref.filename,
        mime_type=ref.mime_type,
        checksum_sha256=ref.checksum_sha256,
        processed_sha256=ref.processed_sha256,
        processed_uri="local://private/path",
    )
    db = SimpleNamespace(scalar=AsyncMock(return_value=item))
    store = SimpleNamespace(
        get=AsyncMock(side_effect=FileNotFoundError("private/path"))
    )
    with pytest.raises(AttachmentError) as error:
        await resolve_manifest(
            db, store, Settings(_env_file=None), uuid4(), uuid4(), (ref,), AsyncMock()
        )
    assert error.value.code == "ATTACHMENT_CONTENT_UNAVAILABLE"
    assert "private" not in error.value.message


@pytest.mark.asyncio
async def test_attachment_text_limit_rejects_instead_of_truncating() -> None:
    data = json.dumps([{"text": "full document text", "page": 1}]).encode()
    ref = AttachmentReference(
        id=uuid4(),
        filename="a.pdf",
        mime_type="application/pdf",
        checksum_sha256="a" * 64,
        processed_sha256=hashlib.sha256(data).hexdigest(),
        newly_attached=True,
    )
    item = SimpleNamespace(
        filename=ref.filename,
        mime_type=ref.mime_type,
        checksum_sha256=ref.checksum_sha256,
        processed_sha256=ref.processed_sha256,
        processed_uri="local://private",
    )
    with pytest.raises(AttachmentError) as error:
        await resolve_manifest(
            SimpleNamespace(scalar=AsyncMock(return_value=item)),
            SimpleNamespace(get=AsyncMock(return_value=data)),
            Settings(_env_file=None, max_attachment_text_tokens=1),
            uuid4(),
            uuid4(),
            (ref,),
            AsyncMock(side_effect=lambda value: value),
        )
    assert error.value.code == "CONTEXT_LIMIT_EXCEEDED"


def test_async_replay_fingerprint_uses_client_selected_ids() -> None:
    workspace_id, agent_id, version_id, session_id = uuid4(), uuid4(), uuid4(), uuid4()
    selected, active = uuid4(), uuid4()

    def reference(file_id, newly_attached):
        return AttachmentReference(
            id=file_id,
            filename="file.txt",
            mime_type="text/plain",
            checksum_sha256="a" * 64,
            processed_sha256="b" * 64,
            newly_attached=newly_attached,
        )

    text = TextInput(text="Summarize")
    request = AgentRunRequest(
        workspace_id=workspace_id,
        agent_version=AgentVersionRuntimeConfig(
            id=version_id,
            agent_id=agent_id,
            workspace_id=workspace_id,
            instructions="Answer",
            model_provider="fake",
            model_name="fake",
        ),
        session=RuntimeSession(
            id=session_id, agent_id=agent_id, workspace_id=workspace_id
        ),
        input=text,
        execution_budget=ExecutionBudget(),
        attachments=(reference(active, False), reference(selected, True)),
    )
    payload = RunCreateRequest(
        input=text,
        session_id=session_id,
        agent_version_id=version_id,
        execution_mode="async",
        attachment_ids=[selected],
    )
    assert payload_fingerprint(payload) == request_fingerprint(request)
