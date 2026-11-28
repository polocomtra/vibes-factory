from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from apps.api.app.attachments.service import AttachmentError, register_attachment
from apps.api.app.config import Settings
from apps.api.app.models import DocumentStatus


@pytest.mark.asyncio
async def test_upload_retry_returns_existing_record_without_writing_blob() -> None:
    import hashlib

    conversation = SimpleNamespace(id=uuid4(), workspace_id=uuid4(), user_id=uuid4())
    existing = SimpleNamespace(
        checksum_sha256=hashlib.sha256(b"hello").hexdigest(),
        filename="a.txt",
        mime_type="text/plain",
        status=DocumentStatus.READY,
    )
    db = MagicMock()
    db.scalar = AsyncMock(side_effect=[conversation, existing])
    store = MagicMock()
    store.put = AsyncMock()
    result, created = await register_attachment(
        db,
        store,
        Settings(_env_file=None),
        conversation,
        "a.txt",
        "text/plain",
        b"hello",
        "key",
    )
    assert result is existing
    assert created is False
    store.put.assert_not_awaited()


@pytest.mark.asyncio
async def test_pending_upload_limit_does_not_write_blob() -> None:
    conversation = SimpleNamespace(id=uuid4(), workspace_id=uuid4(), user_id=uuid4())
    db = MagicMock()
    db.scalar = AsyncMock(side_effect=[conversation, None, 10, 5])
    store = MagicMock()
    store.put = AsyncMock()
    with pytest.raises(AttachmentError) as error:
        await register_attachment(
            db,
            store,
            Settings(_env_file=None),
            conversation,
            "a.txt",
            "text/plain",
            b"hello",
            "key",
        )
    assert error.value.code == "ATTACHMENT_LIMIT_EXCEEDED"
    store.put.assert_not_awaited()


@pytest.mark.asyncio
async def test_quota_failure_does_not_write_blob() -> None:
    conversation = SimpleNamespace(id=uuid4(), workspace_id=uuid4(), user_id=uuid4())
    db = MagicMock()
    db.scalar = AsyncMock(side_effect=[conversation, None, 100])
    store = MagicMock()
    store.put = AsyncMock()
    with pytest.raises(AttachmentError) as error:
        await register_attachment(
            db,
            store,
            Settings(_env_file=None, max_attachment_session_bytes=100),
            conversation,
            "a.txt",
            "text/plain",
            b"hello",
            "key",
        )
    assert error.value.code == "ATTACHMENT_QUOTA_EXCEEDED"
    store.put.assert_not_awaited()
