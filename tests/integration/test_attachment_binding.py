"""PostgreSQL checks for session file registration and run binding."""

import hashlib
import json
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from apps.api import worker
from apps.api.app.attachments.binding import prepare_manifest
from apps.api.app.attachments.processing import ProcessedAttachment
from apps.api.app.attachments.routes import router
from apps.api.app.attachments.service import AttachmentError, register_attachment
from apps.api.app.auth.dependencies import get_current_user
from apps.api.app.config import Settings, get_settings
from apps.api.app.db import get_session
from apps.api.app.errors import register_exception_handlers
from apps.api.app.knowledge.storage import LocalBlobStore
from apps.api.app.model_providers.fake import FakeModelProvider
from apps.api.app.models import (
    Agent,
    AgentVersion,
    DocumentStatus,
    Job,
    JobStatus,
    JobType,
    Message,
    MessageRole,
    RunAttachment,
    Session,
    Span,
    User,
    Workspace,
    WorkspaceMember,
    WorkspaceRole,
)
from apps.api.app.runs.async_execution import enqueue_agent_run
from apps.api.app.runtime.contracts import (
    AgentRunRequest,
    AgentVersionRuntimeConfig,
    ExecutionBudget,
    RuntimeSession,
    TextInput,
)
from apps.api.app.runtime.service import AgentRuntime
from apps.api.worker import sweep_abandoned_attachments


async def make_session(db: AsyncSession) -> Session:
    user_id, workspace_id, agent_id = uuid4(), uuid4(), uuid4()
    db.add(
        User(id=user_id, external_auth_id=str(user_id), email=f"{user_id}@example.test")
    )
    await db.flush()
    db.add(
        Workspace(
            id=workspace_id, name="Test", slug=str(workspace_id), owner_user_id=user_id
        )
    )
    await db.flush()
    db.add(
        Agent(
            id=agent_id,
            workspace_id=workspace_id,
            name="Test",
            slug=str(agent_id),
            created_by=user_id,
        )
    )
    await db.flush()
    conversation = Session(
        id=uuid4(), workspace_id=workspace_id, agent_id=agent_id, user_id=user_id
    )
    db.add(conversation)
    db.add(
        WorkspaceMember(
            workspace_id=workspace_id, user_id=user_id, role=WorkspaceRole.OWNER
        )
    )
    await db.commit()
    return conversation


@pytest.mark.asyncio
async def test_registration_is_idempotent_and_creates_processing_job(
    runtime_test_session: AsyncSession, tmp_path
) -> None:
    db = runtime_test_session
    conversation = await make_session(db)
    settings = Settings(_env_file=None, blob_storage_path=str(tmp_path))
    store = LocalBlobStore(settings)
    item, created = await register_attachment(
        db, store, settings, conversation, "a.txt", "text/plain", b"hello", "one"
    )
    replay, replay_created = await register_attachment(
        db, store, settings, conversation, "a.txt", "text/plain", b"hello", "one"
    )
    assert created and not replay_created and replay.id == item.id
    job = await db.scalar(select(Job).where(Job.resource_id == item.id))
    assert job is not None and job.job_type == JobType.ATTACHMENT_PROCESSING
    with pytest.raises(AttachmentError, match="different file"):
        await register_attachment(
            db, store, settings, conversation, "a.txt", "text/plain", b"other", "one"
        )


@pytest.mark.asyncio
async def test_abandoned_uploads_are_soft_deleted_and_queued_for_cleanup(
    runtime_test_session: AsyncSession, tmp_path
) -> None:
    db = runtime_test_session
    conversation = await make_session(db)
    settings = Settings(_env_file=None, blob_storage_path=str(tmp_path))
    item, _ = await register_attachment(
        db,
        LocalBlobStore(settings),
        settings,
        conversation,
        "abandoned.txt",
        "text/plain",
        b"content",
        "abandoned-upload",
    )
    item.created_at = datetime.now(UTC) - timedelta(hours=25)
    await db.commit()

    assert await sweep_abandoned_attachments(db) == 1
    await db.refresh(item)
    cleanup = await db.scalar(
        select(Job).where(
            Job.resource_id == item.id, Job.job_type == JobType.ATTACHMENT_CLEANUP
        )
    )
    assert item.status == DocumentStatus.DELETED
    assert cleanup is not None


@pytest.mark.asyncio
async def test_manifest_enforces_session_ownership_and_readiness(
    runtime_test_session: AsyncSession, tmp_path
) -> None:
    db = runtime_test_session
    conversation = await make_session(db)
    settings = Settings(_env_file=None, blob_storage_path=str(tmp_path))
    item, _ = await register_attachment(
        db,
        LocalBlobStore(settings),
        settings,
        conversation,
        "a.txt",
        "text/plain",
        b"hello",
        "one",
    )
    assert conversation.user_id is not None
    with pytest.raises(AttachmentError, match="not ready"):
        await prepare_manifest(
            db, conversation, conversation.user_id, [item.id], settings
        )
    item.status = DocumentStatus.READY
    item.processed_uri = "local://processed"
    item.processed_sha256 = "a" * 64
    await db.commit()
    manifest = await prepare_manifest(
        db, conversation, conversation.user_id, [item.id], settings
    )
    assert len(manifest) == 1 and manifest[0].newly_attached
    with pytest.raises(AttachmentError, match="session was not found"):
        await prepare_manifest(db, conversation, uuid4(), [item.id], settings)


@pytest.mark.asyncio
async def test_routes_enforce_session_owner(
    runtime_test_session: AsyncSession, tmp_path
) -> None:
    db = runtime_test_session
    conversation = await make_session(db)
    owner = await db.get(User, conversation.user_id)
    assert owner is not None
    other = User(
        id=uuid4(), external_auth_id=str(uuid4()), email=f"{uuid4()}@example.test"
    )
    db.add(other)
    await db.flush()
    db.add(
        WorkspaceMember(
            workspace_id=conversation.workspace_id,
            user_id=other.id,
            role=WorkspaceRole.MEMBER,
        )
    )
    await db.commit()
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(router)
    settings = Settings(_env_file=None, blob_storage_path=str(tmp_path))
    app.dependency_overrides[get_session] = lambda: db
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_current_user] = lambda: owner
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        url = f"/v1/sessions/{conversation.id}/attachments"
        response = await client.post(
            url,
            headers={"Idempotency-Key": "test-key"},
            files={"file": ("report.txt", b"private", "text/plain")},
        )
        assert response.status_code == 202
        attachment_id = response.json()["id"]
        assert "storage_uri" not in response.json()
        app.dependency_overrides[get_current_user] = lambda: other
        assert (await client.get(url)).status_code == 404
        assert (await client.get(f"{url}/{attachment_id}/content")).status_code == 404


@pytest.mark.asyncio
async def test_run_binds_file_and_does_not_record_file_text_in_model_span(
    runtime_test_session: AsyncSession, tmp_path, monkeypatch
) -> None:
    db = runtime_test_session
    conversation = await make_session(db)
    settings = Settings(_env_file=None, blob_storage_path=str(tmp_path))
    monkeypatch.setattr("apps.api.app.runtime.service.get_settings", lambda: settings)
    store = LocalBlobStore(settings)
    item, _ = await register_attachment(
        db,
        store,
        settings,
        conversation,
        "a.txt",
        "text/plain",
        b"private words",
        "key",
    )
    data = json.dumps(
        [{"text": "private words", "page": None, "section": None}]
    ).encode()
    item.processed_uri = await store.put("processed/one", data)
    item.processed_sha256 = hashlib.sha256(data).hexdigest()
    item.status = DocumentStatus.READY
    version = AgentVersion(
        id=uuid4(),
        workspace_id=conversation.workspace_id,
        agent_id=conversation.agent_id,
        version_number=1,
        instructions="Answer.",
        model_provider="fake",
        model_name="fake",
        model_config={},
        runtime_config={},
        memory_config={},
        snapshot={},
        created_by=conversation.user_id,
    )
    db.add(version)
    await db.commit()
    assert conversation.user_id is not None
    manifest = await prepare_manifest(
        db, conversation, conversation.user_id, [item.id], settings
    )
    request = AgentRunRequest(
        workspace_id=conversation.workspace_id,
        agent_version=AgentVersionRuntimeConfig(
            id=version.id,
            agent_id=conversation.agent_id,
            workspace_id=conversation.workspace_id,
            instructions="Answer.",
            model_provider="fake",
            model_name="fake",
        ),
        session=RuntimeSession(
            id=conversation.id,
            agent_id=conversation.agent_id,
            workspace_id=conversation.workspace_id,
            user_id=conversation.user_id,
        ),
        input=TextInput(text="summarize"),
        attachments=manifest,
        execution_budget=ExecutionBudget(),
    )

    class Registry:
        provider = FakeModelProvider()

        def builtin_api_key(self, _provider):
            return "test"

        def resolve(self, _provider, **_kwargs):
            return self.provider

        def validate_request(self, _request):
            return None

    registry = Registry()
    result = await AgentRuntime(db, registry).run(request)  # type: ignore[arg-type]
    assert any(
        "private words" in msg.content for msg in registry.provider.requests[0].messages
    )
    assert (
        await db.scalar(
            select(RunAttachment).where(RunAttachment.run_id == result.run_id)
        )
        is not None
    )
    user_message = await db.scalar(
        select(Message).where(
            Message.run_id == result.run_id, Message.role == MessageRole.USER
        )
    )
    assert user_message is not None and user_message.content["attachment_ids"] == [
        str(item.id)
    ]
    spans = list(
        (await db.scalars(select(Span).where(Span.run_id == result.run_id))).all()
    )
    assert "private words" not in json.dumps(
        [span.input for span in spans], default=str
    )
    follow_up = await prepare_manifest(
        db, conversation, conversation.user_id, [], settings
    )
    assert len(follow_up) == 1 and not follow_up[0].newly_attached
    item.detached_at = datetime.now(UTC)
    await db.commit()
    assert (
        await prepare_manifest(db, conversation, conversation.user_id, [], settings)
        == ()
    )
    item.detached_at = None
    await db.commit()
    frozen = await prepare_manifest(
        db, conversation, conversation.user_id, [], settings
    )
    planned = request.model_copy(
        update={
            "attachments": frozen,
            "agent_version": request.agent_version.model_copy(
                update={"execution_strategy": "PLAN_AND_EXECUTE"}
            ),
        }
    )
    queued, created = await enqueue_agent_run(db, registry, planned, "async-key")  # type: ignore[arg-type]
    assert created
    job = await db.scalar(
        select(Job).where(
            Job.resource_id == queued.id, Job.job_type == JobType.AGENT_EXECUTION
        )
    )
    assert job is not None
    snapshot = job.payload["request_snapshot"]
    assert snapshot["attachments"][0]["processed_sha256"] == item.processed_sha256
    assert "private words" not in json.dumps(snapshot)
    queued_message = await db.scalar(
        select(Message).where(
            Message.run_id == queued.id, Message.role == MessageRole.USER
        )
    )
    assert queued_message is not None
    assert queued_message.content["attachment_ids"] == []
    item.detached_at = datetime.now(UTC)
    await db.commit()
    replay, created = await enqueue_agent_run(db, registry, planned, "async-key")  # type: ignore[arg-type]
    assert not created and replay.id == queued.id


@pytest.mark.asyncio
async def test_all_attachment_routes_reject_another_owner_and_revoked_membership(
    runtime_test_session: AsyncSession, tmp_path
) -> None:
    db = runtime_test_session
    conversation = await make_session(db)
    owner = await db.get(User, conversation.user_id)
    assert owner is not None
    settings = Settings(_env_file=None, blob_storage_path=str(tmp_path))
    item, _ = await register_attachment(
        db,
        LocalBlobStore(settings),
        settings,
        conversation,
        "a.txt",
        "text/plain",
        b"private",
        "one",
    )
    other_session = await make_session(db)
    other = await db.get(User, other_session.user_id)
    assert other is not None
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(router)
    app.dependency_overrides[get_session] = lambda: db
    app.dependency_overrides[get_settings] = lambda: settings

    async def assert_denied(client, expected):
        path = f"/v1/sessions/{conversation.id}/attachments"
        requests = [
            ("GET", path, {}),
            ("GET", f"{path}/{item.id}", {}),
            ("GET", f"{path}/{item.id}/content", {}),
            ("GET", f"{path}/{item.id}/content?preview=true", {}),
            ("PATCH", f"{path}/{item.id}", {"json": {"included_in_context": False}}),
            ("DELETE", f"{path}/{item.id}", {}),
            ("POST", f"{path}/{item.id}/retry", {}),
            ("POST", path, {"headers": {"Idempotency-Key": "two"}}),
        ]
        for method, url, kwargs in requests:
            response = await client.request(method, url, **kwargs)
            assert response.status_code == expected, (method, url, response.text)

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        app.dependency_overrides[get_current_user] = lambda: other
        await assert_denied(client, 404)
        app.dependency_overrides[get_current_user] = lambda: owner
        await db.execute(
            delete(WorkspaceMember).where(
                WorkspaceMember.workspace_id == conversation.workspace_id,
                WorkspaceMember.user_id == owner.id,
            )
        )
        await db.commit()
        await assert_denied(client, 403)


@pytest.mark.asyncio
async def test_pending_file_limit_and_cross_session_selection(
    runtime_test_session: AsyncSession, tmp_path
) -> None:
    db = runtime_test_session
    conversation = await make_session(db)
    settings = Settings(
        _env_file=None, blob_storage_path=str(tmp_path), max_attachment_message_count=1
    )
    store = LocalBlobStore(settings)
    item, _ = await register_attachment(
        db, store, settings, conversation, "a.txt", "text/plain", b"first", "one"
    )
    with pytest.raises(AttachmentError, match="pending files"):
        await register_attachment(
            db, store, settings, conversation, "b.txt", "text/plain", b"second", "two"
        )
    other = Session(
        workspace_id=conversation.workspace_id,
        agent_id=conversation.agent_id,
        user_id=conversation.user_id,
    )
    db.add(other)
    item.status = DocumentStatus.READY
    item.processed_uri = "local://processed"
    item.processed_sha256 = "a" * 64
    await db.commit()
    with pytest.raises(AttachmentError, match="not ready"):
        await prepare_manifest(db, other, conversation.user_id, [item.id], settings)


@pytest.mark.asyncio
async def test_worker_storage_failures_retry_then_make_file_retryable(
    runtime_test_session: AsyncSession,
    runtime_test_session_factory,
    tmp_path,
    monkeypatch,
) -> None:
    db = runtime_test_session
    conversation = await make_session(db)
    settings = Settings(_env_file=None, blob_storage_path=str(tmp_path))
    item, _ = await register_attachment(
        db,
        LocalBlobStore(settings),
        settings,
        conversation,
        "a.txt",
        "text/plain",
        b"first",
        "one",
    )
    job = await db.scalar(select(Job).where(Job.resource_id == item.id))
    assert job is not None
    job.status = JobStatus.RUNNING
    job.lease_owner = "worker-one"
    job.lease_expires_at = datetime.now(UTC) + timedelta(minutes=2)
    job.attempt_count = 1
    job.max_attempts = 2
    await db.commit()
    store = LocalBlobStore(settings)
    monkeypatch.setattr(
        store, "get", AsyncMock(side_effect=OSError("private storage path"))
    )
    monkeypatch.setattr(worker, "SessionFactory", runtime_test_session_factory)
    monkeypatch.setattr(worker, "blob_store_for_settings", lambda _: store)
    await worker.process_attachment_job(job, "worker-one")
    await db.refresh(job)
    await db.refresh(item)
    assert job.status == JobStatus.QUEUED
    assert job.lease_owner is None
    assert item.status == DocumentStatus.UPLOADED
    job.status = JobStatus.RUNNING
    job.lease_owner = "worker-one"
    job.lease_expires_at = datetime.now(UTC) + timedelta(minutes=2)
    job.attempt_count = 2
    await db.commit()
    await worker.process_attachment_job(job, "worker-one")
    await db.refresh(job)
    await db.refresh(item)
    assert job.status == JobStatus.FAILED
    assert item.status == DocumentStatus.FAILED
    assert item.error_code == "ATTACHMENT_PROCESSING_FAILED"
    assert "private" not in item.error_message


@pytest.mark.asyncio
async def test_stale_worker_cannot_publish_processed_content(
    runtime_test_session: AsyncSession,
    runtime_test_session_factory,
    tmp_path,
    monkeypatch,
) -> None:
    db = runtime_test_session
    conversation = await make_session(db)
    settings = Settings(_env_file=None, blob_storage_path=str(tmp_path))
    store = LocalBlobStore(settings)
    item, _ = await register_attachment(
        db, store, settings, conversation, "a.txt", "text/plain", b"first", "one"
    )
    job = await db.scalar(select(Job).where(Job.resource_id == item.id))
    assert job is not None
    job.status = JobStatus.RUNNING
    job.lease_owner = "old-worker"
    job.lease_expires_at = datetime.now(UTC) + timedelta(minutes=2)
    job.attempt_count = 1
    await db.commit()

    async def lose_lease(*_):
        async with runtime_test_session_factory() as other:
            await other.execute(
                update(Job).where(Job.id == job.id).values(lease_owner="new-worker")
            )
            await other.commit()
        return ProcessedAttachment("document", b"[]", "application/json")

    put = AsyncMock(wraps=store.put)
    monkeypatch.setattr(store, "put", put)
    monkeypatch.setattr(worker, "SessionFactory", runtime_test_session_factory)
    monkeypatch.setattr(worker, "blob_store_for_settings", lambda _: store)
    monkeypatch.setattr(worker, "process_attachment_async", lose_lease)
    await worker.process_attachment_job(job, "old-worker")
    await worker.retry_or_fail_attachment_job(job.id, "old-worker")
    await db.refresh(item)
    await db.refresh(job)
    assert job.lease_owner == "new-worker"
    assert job.status == JobStatus.RUNNING
    assert item.processed_uri is None
    put.assert_not_awaited()
