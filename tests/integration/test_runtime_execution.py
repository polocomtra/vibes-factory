"""Database-backed checks for the public synchronous and streaming runtime paths."""

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from apps.api.app.artifacts.service import ArtifactService
from apps.api.app.config import Settings
from apps.api.app.model_providers.contracts import (
    ModelRequest,
    ModelResponse,
    ModelStreamEvent,
)
from apps.api.app.model_providers.fake import FakeModelProvider
from apps.api.app.models import (
    Agent,
    AgentPlan,
    AgentPlanTask,
    AgentVersion,
    Artifact,
    ArtifactReference,
    Job,
    JobStatus,
    JobType,
    Message,
    MessageRole,
    PlanStatus,
    PlanTaskStatus,
    Run,
    RunEvent,
    RunStatus,
    Session,
    Span,
    SpanStatus,
    Trace,
    TraceStatus,
    User,
    Workspace,
)
from apps.api.app.monitoring.service import (
    _base_query,
)
from apps.api.app.monitoring.service import (
    summary as monitoring_summary,
)
from apps.api.app.monitoring.service import (
    timeseries as monitoring_timeseries,
)
from apps.api.app.runs.async_execution import (
    acquire_run_execution,
    enqueue_agent_run,
    mark_unsafe_resume,
)
from apps.api.app.runtime.budget import ExecutionContext
from apps.api.app.runtime.contracts import (
    AgentRunRequest,
    AgentVersionRuntimeConfig,
    ExecutionBudget,
    RuntimeSession,
    RuntimeTool,
    TextInput,
)
from apps.api.app.runtime.errors import RuntimeExecutionError
from apps.api.app.runtime.service import AgentRuntime


class FakeRegistry:
    def __init__(self) -> None:
        self.provider = FakeModelProvider()

    def builtin_api_key(self, _provider: str) -> str:
        return "integration-test-key"

    def resolve(self, _provider: str, **_kwargs: object) -> FakeModelProvider:
        return self.provider

    def resolve_streaming(self, _provider: str, **_kwargs: object) -> FakeModelProvider:
        return self.provider

    @staticmethod
    def validate_request(_request: object) -> None:
        return None


class BlockingStreamProvider(FakeModelProvider):
    def __init__(self) -> None:
        super().__init__()
        self.waiting_for_release = asyncio.Event()
        self.release = asyncio.Event()

    async def stream(
        self, request: ModelRequest, api_key: str
    ) -> AsyncIterator[ModelStreamEvent]:
        del api_key
        self.stream_requests.append(request)
        yield ModelStreamEvent(type="text_delta", text="partial")
        self.waiting_for_release.set()
        await self.release.wait()
        response = ModelResponse(
            content="partial response",
            finish_reason="STOP",
            provider_metadata={"model": request.model},
        )
        yield ModelStreamEvent(type="completed", response=response)


def runtime_context(request: AgentRunRequest) -> ExecutionContext:
    return ExecutionContext(
        budget={
            **request.execution_budget.model_dump(),
            "max_agent_runs": request.execution_budget.max_model_calls,
        },
        trace_id=uuid4(),
    )


async def runtime_request(session: AsyncSession) -> AgentRunRequest:
    user_id = uuid4()
    workspace_id = uuid4()
    agent_id = uuid4()
    version_id = uuid4()
    conversation_id = uuid4()
    user = User(
        id=user_id,
        external_auth_id=f"runtime-test-{user_id}",
        email=f"{user_id}@example.test",
    )
    workspace = Workspace(
        id=workspace_id,
        name="Runtime test",
        slug=f"runtime-{workspace_id}",
        owner_user_id=user_id,
    )
    agent = Agent(
        id=agent_id,
        workspace_id=workspace_id,
        name="Runtime test agent",
        slug=f"runtime-agent-{agent_id}",
        created_by=user_id,
    )
    version = AgentVersion(
        id=version_id,
        workspace_id=workspace_id,
        agent_id=agent_id,
        version_number=1,
        instructions="Answer briefly.",
        model_provider="fake",
        model_name="fake-model",
        model_config={},
        runtime_config=ExecutionBudget().model_dump(),
        memory_config={},
        snapshot={},
        created_by=user_id,
    )
    conversation = Session(
        id=conversation_id,
        workspace_id=workspace_id,
        agent_id=agent_id,
        user_id=user_id,
        title="Runtime test",
    )
    session.add(user)
    await session.flush()
    session.add(workspace)
    await session.flush()
    session.add_all([agent, version, conversation])
    await session.commit()
    return AgentRunRequest(
        workspace_id=workspace_id,
        agent_version=AgentVersionRuntimeConfig(
            id=version_id,
            agent_id=agent_id,
            workspace_id=workspace_id,
            instructions=version.instructions,
            model_provider="fake",
            model_name="fake-model",
        ),
        session=RuntimeSession(
            id=conversation_id,
            agent_id=agent_id,
            workspace_id=workspace_id,
            user_id=user_id,
        ),
        input=TextInput(text="Explain traces."),
        execution_budget=ExecutionBudget(),
    )


@pytest.mark.asyncio
async def test_run_persists_completed_run_messages_and_trace(
    runtime_test_session: AsyncSession,
) -> None:
    request = await runtime_request(runtime_test_session)
    result = await AgentRuntime(runtime_test_session, FakeRegistry()).run(request)  # type: ignore[arg-type]

    run = await runtime_test_session.get(Run, result.run_id)
    trace = await runtime_test_session.get(Trace, result.trace_id)
    messages = list(
        (
            await runtime_test_session.scalars(
                select(Message)
                .where(Message.run_id == result.run_id)
                .order_by(Message.sequence_no)
            )
        ).all()
    )
    spans = list(
        (
            await runtime_test_session.scalars(
                select(Span).where(Span.run_id == result.run_id)
            )
        ).all()
    )

    assert result.status == "COMPLETED"
    assert run is not None and run.status == RunStatus.COMPLETED
    assert trace is not None and trace.status == TraceStatus.COMPLETED
    assert [message.role for message in messages] == [
        MessageRole.USER,
        MessageRole.ASSISTANT,
    ]
    assert {span.name for span in spans} >= {
        "agent.run",
        "context.build",
        "fake.generate",
    }


@pytest.mark.asyncio
async def test_run_artifacts_are_deduplicated_and_referenced_in_workspace(
    runtime_test_session: AsyncSession,
) -> None:
    request = await runtime_request(runtime_test_session)
    result = await AgentRuntime(runtime_test_session, FakeRegistry()).run(request)  # type: ignore[arg-type]
    run = await runtime_test_session.get(Run, result.run_id)
    assert run is not None
    service = ArtifactService(runtime_test_session, Settings())

    source = await service.create(
        run,
        artifact_type="SOURCE_DOCUMENT",
        mime_type="text/plain; charset=utf-8",
        title="Official source",
        content="A verified inspected excerpt.",
        producer_key="fixture:fetch-call-1",
        metadata={
            "source_url": "https://example.test/source",
            "inspected_excerpt": "A verified inspected excerpt.",
        },
    )
    same_source = await service.create(
        run,
        artifact_type="SOURCE_DOCUMENT",
        mime_type="text/plain; charset=utf-8",
        title="Duplicate retry",
        content="A verified inspected excerpt.",
        producer_key="fixture:fetch-call-1",
    )
    report = await service.create(
        run,
        artifact_type="REPORT",
        mime_type="text/markdown; charset=utf-8",
        title="Research report",
        content="Conclusion [S1].",
        producer_key="fixture:report-final",
    )
    await service.reference(run, source, report, relation="SUPPORTS")
    await runtime_test_session.commit()

    persisted = await runtime_test_session.get(Artifact, source.id)
    reference = await runtime_test_session.scalar(
        select(ArtifactReference).where(
            ArtifactReference.source_artifact_id == source.id,
            ArtifactReference.target_artifact_id == report.id,
            ArtifactReference.workspace_id == run.workspace_id,
        )
    )
    assert same_source.id == source.id
    assert persisted is not None and persisted.run_id == run.id
    assert reference is not None and reference.relation == "SUPPORTS"


@pytest.mark.asyncio
async def test_stream_persists_run_and_emits_completion_events(
    runtime_test_session: AsyncSession,
) -> None:
    request = await runtime_request(runtime_test_session)
    runtime = AgentRuntime(runtime_test_session, FakeRegistry())  # type: ignore[arg-type]

    events = [event async for event in runtime.stream(request)]
    run_id = events[0].data["run_id"]
    run = await runtime_test_session.get(Run, run_id)

    assert next(event.event for event in events) == "run.started"
    assert "message.delta" in [event.event for event in events]
    assert [event.event for event in events][-2:] == [
        "message.completed",
        "run.completed",
    ]
    assert run is not None and run.status == RunStatus.COMPLETED


@pytest.mark.asyncio
async def test_tool_enabled_stream_marks_checked_output_for_progressive_reveal(
    runtime_test_session: AsyncSession,
) -> None:
    request = await runtime_request(runtime_test_session)
    version = request.agent_version.model_copy(
        update={"tools": (RuntimeTool(name="lookup"),)}
    )
    request = request.model_copy(update={"agent_version": version})
    runtime = AgentRuntime(runtime_test_session, FakeRegistry())  # type: ignore[arg-type]

    events = [event async for event in runtime.stream(request)]
    deltas = [event for event in events if event.event == "message.delta"]

    assert deltas
    assert all(event.data.get("deferred") is True for event in deltas)
    assert "".join(str(event.data["delta"]) for event in deltas) == "OK"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error_code", "expected_status"),
    [("PROVIDER_TIMEOUT", RunStatus.FAILED), ("RUN_CANCELLED", RunStatus.CANCELLED)],
)
async def test_terminal_run_closes_active_plan_and_skips_unstarted_tasks(
    runtime_test_session: AsyncSession,
    error_code: str,
    expected_status: RunStatus,
) -> None:
    request = await runtime_request(runtime_test_session)
    runtime = AgentRuntime(runtime_test_session, FakeRegistry())  # type: ignore[arg-type]
    context = runtime_context(request)
    run, trace, root_span, _ = await runtime.lifecycle.start(request, context)
    plan = AgentPlan(
        id=uuid4(),
        workspace_id=request.workspace_id,
        run_id=run.id,
        objective="Test terminal state",
    )
    completed = AgentPlanTask(
        id=uuid4(),
        workspace_id=request.workspace_id,
        plan_id=plan.id,
        task_key="completed",
        description="Finished work",
        sequence=0,
        status=PlanTaskStatus.COMPLETED,
        result={"summary": "Kept"},
    )
    running = AgentPlanTask(
        id=uuid4(),
        workspace_id=request.workspace_id,
        plan_id=plan.id,
        task_key="running",
        description="Interrupted work",
        sequence=1,
        status=PlanTaskStatus.RUNNING,
    )
    pending = AgentPlanTask(
        id=uuid4(),
        workspace_id=request.workspace_id,
        plan_id=plan.id,
        task_key="pending",
        description="Not started",
        sequence=2,
        status=PlanTaskStatus.PENDING,
    )
    runtime_test_session.add_all([plan, completed, running, pending])
    await runtime_test_session.commit()

    await runtime.lifecycle.fail(
        run.id,
        trace.id,
        root_span.id,
        None,
        None,
        RuntimeExecutionError(
            error_code,
            "The execution stopped.",
            status_code=409 if error_code == "RUN_CANCELLED" else 504,
        ),
        execution_context=context,
    )

    await runtime_test_session.refresh(run)
    await runtime_test_session.refresh(plan)
    await runtime_test_session.refresh(completed)
    await runtime_test_session.refresh(running)
    await runtime_test_session.refresh(pending)
    assert run.status == expected_status
    assert plan.status == PlanStatus.FAILED
    assert completed.status == PlanTaskStatus.COMPLETED
    assert completed.result == {"summary": "Kept"}
    assert running.status == PlanTaskStatus.FAILED
    assert running.result == {"error_code": error_code}
    assert pending.status == PlanTaskStatus.SKIPPED


@pytest.mark.asyncio
async def test_unsafe_worker_resume_terminalizes_plan_only_for_current_epoch(
    runtime_test_session: AsyncSession,
) -> None:
    request = await runtime_request(runtime_test_session)
    runtime = AgentRuntime(runtime_test_session, FakeRegistry())  # type: ignore[arg-type]
    context = runtime_context(request)
    run, trace, root_span, _message = await runtime.lifecycle.start(request, context)
    run.execution_epoch = 3
    plan = AgentPlan(
        id=uuid4(),
        workspace_id=request.workspace_id,
        run_id=run.id,
        objective="Recover worker execution",
    )
    running = AgentPlanTask(
        id=uuid4(),
        workspace_id=request.workspace_id,
        plan_id=plan.id,
        task_key="running",
        description="Operation interrupted by worker restart",
        sequence=0,
        status=PlanTaskStatus.RUNNING,
    )
    pending = AgentPlanTask(
        id=uuid4(),
        workspace_id=request.workspace_id,
        plan_id=plan.id,
        task_key="pending",
        description="Unstarted work",
        sequence=1,
        status=PlanTaskStatus.PENDING,
    )
    runtime_test_session.add_all([plan, running, pending])
    await runtime_test_session.commit()

    assert not await mark_unsafe_resume(
        runtime_test_session, run.id, 2, reason="tool_dispatch"
    )
    await runtime_test_session.refresh(run)
    await runtime_test_session.refresh(plan)
    await runtime_test_session.refresh(running)
    assert run.status == RunStatus.RUNNING
    assert plan.status == PlanStatus.ACTIVE
    assert running.status == PlanTaskStatus.RUNNING

    assert await mark_unsafe_resume(
        runtime_test_session, run.id, 3, reason="tool_dispatch"
    )
    await runtime_test_session.refresh(run)
    await runtime_test_session.refresh(plan)
    await runtime_test_session.refresh(running)
    await runtime_test_session.refresh(pending)
    await runtime_test_session.refresh(trace)
    await runtime_test_session.refresh(root_span)
    assert run.status == RunStatus.FAILED
    assert run.error_code == "RUN_RESUME_UNSAFE"
    assert plan.status == PlanStatus.FAILED
    assert running.status == PlanTaskStatus.FAILED
    assert running.result == {"error_code": "RUN_RESUME_UNSAFE"}
    assert pending.status == PlanTaskStatus.SKIPPED
    assert trace.status == TraceStatus.FAILED
    assert root_span.status == SpanStatus.FAILED


@pytest.mark.asyncio
async def test_sync_stream_stops_after_persisted_cancellation_request(
    runtime_test_session: AsyncSession,
    runtime_test_session_factory,
) -> None:
    request = await runtime_request(runtime_test_session)
    registry = FakeRegistry()
    provider = BlockingStreamProvider()
    registry.provider = provider  # type: ignore[assignment]
    runtime = AgentRuntime(
        runtime_test_session,
        registry,  # type: ignore[arg-type]
        session_factory=runtime_test_session_factory,
    )
    stream = runtime.stream(request)
    run_started = False
    run_id = None
    async for event in stream:
        if event.event == "run.started":
            run_started = True
            run_id = UUID(str(event.data["run_id"]))
        if event.event == "message.delta":
            break
    assert run_started and run_id is not None
    waiting_for_next_event = asyncio.create_task(anext(stream))
    await asyncio.wait_for(provider.waiting_for_release.wait(), timeout=2)
    await asyncio.sleep(0.05)
    async with runtime_test_session_factory() as cancel_session:
        await cancel_session.execute(
            update(Run)
            .where(Run.id == run_id, Run.workspace_id == request.workspace_id)
            .values(cancellation_requested_at=datetime.now(UTC))
        )
        await cancel_session.commit()

    terminal = await asyncio.wait_for(waiting_for_next_event, timeout=2)
    persisted = await runtime_test_session.get(Run, run_id)
    assert terminal.event == "run.failed"
    assert terminal.data["error"]["code"] == "RUN_CANCELLED"
    assert persisted is not None and persisted.status == RunStatus.CANCELLED
    trace = await runtime_test_session.get(Trace, persisted.trace_id)
    assert trace is not None and trace.status == TraceStatus.CANCELLED
    spans = list(
        (
            await runtime_test_session.scalars(
                select(Span).where(Span.run_id == run_id)
            )
        ).all()
    )
    assert not any(span.status == SpanStatus.RUNNING for span in spans)
    assert any(span.status == SpanStatus.CANCELLED for span in spans)


@pytest.mark.asyncio
async def test_monitoring_includes_run_with_session_without_source_metadata(
    runtime_test_session: AsyncSession,
    runtime_test_session_factory,
) -> None:
    request = await runtime_request(runtime_test_session)
    session = await runtime_test_session.get(Session, request.session.id)
    assert session is not None and session.metadata_json == {}
    runtime = AgentRuntime(
        runtime_test_session,
        FakeRegistry(),  # type: ignore[arg-type]
        session_factory=runtime_test_session_factory,
    )
    result = await runtime.run(request)
    start = datetime.now(UTC) - timedelta(minutes=5)
    end = datetime.now(UTC) + timedelta(minutes=5)
    source = _base_query(request.workspace_id, start, end, {}).subquery()
    monitored_ids = set(
        (await runtime_test_session.scalars(select(source.c.run_id))).all()
    )
    assert result.run_id in monitored_ids


@pytest.mark.asyncio
async def test_monitoring_aggregates_all_operational_run_statuses(
    runtime_test_session: AsyncSession,
) -> None:
    request = await runtime_request(runtime_test_session)
    runtime = AgentRuntime(
        runtime_test_session,
        FakeRegistry(),  # type: ignore[arg-type]
    )
    result = await runtime.run(request)
    completed_run = await runtime_test_session.get(Run, result.run_id)
    assert completed_run is not None

    now = datetime.now(UTC)
    completed_run.created_at = now
    completed_run.started_at = now - timedelta(seconds=4)
    completed_run.completed_at = now - timedelta(seconds=3)
    columns = {
        attribute.key: getattr(completed_run, attribute.key)
        for attribute in Run.__mapper__.column_attrs
        if attribute.key != "id"
    }
    for status in (
        RunStatus.FAILED,
        RunStatus.CANCELLED,
        RunStatus.QUEUED,
        RunStatus.RUNNING,
    ):
        run_id = uuid4()
        started_at = (
            now - timedelta(seconds=2)
            if status
            not in {
                RunStatus.QUEUED,
                RunStatus.RUNNING,
            }
            else None
        )
        completed_at = (
            now - timedelta(seconds=1)
            if status
            in {
                RunStatus.FAILED,
                RunStatus.CANCELLED,
            }
            else None
        )
        runtime_test_session.add(
            Run(
                **{
                    **columns,
                    "id": run_id,
                    "session_id": None,
                    "status": status,
                    "root_run_id": run_id,
                    "created_at": now,
                    "started_at": started_at,
                    "completed_at": completed_at,
                }
            )
        )

    filters = {
        "agent_id": None,
        "agent_version_id": None,
        "provider": None,
        "model": None,
        "status": None,
    }
    start = now - timedelta(days=1)
    end = now + timedelta(days=1)
    metrics = await monitoring_summary(
        runtime_test_session, request.workspace_id, start, end, filters
    )
    runs = metrics["runs"]
    assert runs == {
        "total": 5,
        "completed": 1,
        "failed": 1,
        "cancelled": 1,
        "in_progress": 2,
        "success_rate": 0.5,
        "failure_rate": 0.5,
    }

    timeseries = await monitoring_timeseries(
        runtime_test_session,
        request.workspace_id,
        "runs",
        start,
        end,
        "1d",
        filters,
    )
    assert sum(point["value"] for point in timeseries["points"]) == 5


@pytest.mark.asyncio
async def test_async_plan_run_queues_once_and_rejects_idempotency_conflict(
    runtime_test_session: AsyncSession,
) -> None:
    request = await runtime_request(runtime_test_session)
    request = request.model_copy(
        update={
            "agent_version": request.agent_version.model_copy(
                update={"execution_strategy": "PLAN_AND_EXECUTE"}
            )
        }
    )

    run, created = await enqueue_agent_run(
        runtime_test_session,
        FakeRegistry(),  # type: ignore[arg-type]
        request,
        "integration-key-1",
    )
    job = await runtime_test_session.scalar(
        select(Job).where(
            Job.job_type == JobType.AGENT_EXECUTION,
            Job.resource_id == run.id,
        )
    )

    assert created
    assert run.status == RunStatus.QUEUED
    assert run.execution_mode == "async"
    assert run.started_at is None
    assert job is not None and job.status == JobStatus.QUEUED
    assert job.payload["request_snapshot"]["input"]["text"] == "Explain traces."
    assert run.deadline_at is None
    queued_events = list(
        (
            await runtime_test_session.scalars(
                select(RunEvent).where(
                    RunEvent.run_id == run.id,
                    RunEvent.deduplication_key == "run.queued",
                )
            )
        ).all()
    )
    assert len(queued_events) == 1

    same_run, created_again = await enqueue_agent_run(
        runtime_test_session,
        FakeRegistry(),  # type: ignore[arg-type]
        request,
        "integration-key-1",
    )
    assert same_run.id == run.id
    assert not created_again

    acquired = await acquire_run_execution(runtime_test_session, run.id)
    assert acquired is not None
    started_run, first_epoch = acquired
    assert started_run.status == RunStatus.RUNNING
    assert started_run.started_at is not None
    assert started_run.deadline_at is not None
    first_deadline = started_run.deadline_at

    recovered = await acquire_run_execution(runtime_test_session, run.id)
    assert recovered is not None
    recovered_run, second_epoch = recovered
    assert second_epoch == first_epoch + 1
    assert recovered_run.deadline_at == first_deadline

    changed_request = request.model_copy(
        update={"input": TextInput(text="Different objective")}
    )
    with pytest.raises(RuntimeExecutionError, match="different request"):
        await enqueue_agent_run(
            runtime_test_session,
            FakeRegistry(),  # type: ignore[arg-type]
            changed_request,
            "integration-key-1",
        )
