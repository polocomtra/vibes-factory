from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest

from apps.api.app.guardrails.contracts import GuardrailEvaluation
from apps.api.app.model_providers.contracts import (
    ModelImage,
    ModelMessage,
    ModelResponse,
    ModelToolCall,
    ModelUsage,
)
from apps.api.app.model_providers.fake import FakeModelProvider
from apps.api.app.models import Span, SpanStatus, SpanType
from apps.api.app.runtime.budget import (
    ExecutionBudgetTracker,
    ExecutionContext,
    estimate_model_cost,
)
from apps.api.app.runtime.context import ContextBuilder
from apps.api.app.runtime.contracts import (
    AgentRunRequest,
    AgentVersionRuntimeConfig,
    ExecutionBudget,
    RuntimeSession,
    SessionMessage,
    TextInput,
    TokenUsage,
)
from apps.api.app.runtime.errors import RuntimeExecutionError
from apps.api.app.runtime.serialization import (
    _safe_model_input,
    _safe_provider_metadata,
)
from apps.api.app.runtime.service import AgentRuntime
from apps.api.app.traces.routes import _span_response


def runtime_request(
    *, messages: tuple[SessionMessage, ...] = (), max_total_tokens: int = 100_000
) -> AgentRunRequest:
    workspace_id = uuid4()
    agent_id = uuid4()
    return AgentRunRequest(
        workspace_id=workspace_id,
        agent_version=AgentVersionRuntimeConfig(
            id=uuid4(),
            agent_id=agent_id,
            workspace_id=workspace_id,
            instructions="Answer accurately and concisely.",
            model_provider="fake",
            model_name="fake-model",
            model_options={"config": {"temperature": 0.2, "max_output_tokens": 128}},
        ),
        session=RuntimeSession(
            id=uuid4(),
            agent_id=agent_id,
            workspace_id=workspace_id,
            messages=messages,
        ),
        input=TextInput(text="What is a trace?"),
        execution_budget=ExecutionBudget(max_total_tokens=max_total_tokens),
    )


def test_context_builder_preserves_history_and_instructions() -> None:
    request = runtime_request(
        messages=(
            SessionMessage(role="USER", content="Hello"),
            SessionMessage(role="ASSISTANT", content="Hi there"),
        )
    )

    built = ContextBuilder().build(request)

    assert built.request.system_instruction == "Answer accurately and concisely."
    assert built.request.messages == (
        ModelMessage(role="user", content="Hello"),
        ModelMessage(role="assistant", content="Hi there"),
        ModelMessage(role="user", content="What is a trace?"),
    )
    assert built.input_token_estimate > 0
    assert built.request.temperature == 0.2
    assert built.request.max_output_tokens == 128


def test_attachment_context_is_present_for_model_but_redacted_from_traces() -> None:
    request = runtime_request().model_copy(
        update={
            "agent_version": runtime_request().agent_version.model_copy(
                update={"model_provider": "openai"}
            ),
            "attachment_text": "sensitive file contents",
            "attachment_images": (
                ModelImage(
                    mime_type="image/png", data=b"image-secret", width=20, height=20
                ),
            ),
        }
    )
    built = ContextBuilder().build(request)
    attachment = next(
        message for message in built.request.messages if message.attachment_context
    )
    assert "sensitive file contents" in attachment.content
    assert attachment.images[0].data == b"image-secret"
    safe = str(_safe_model_input(built.request))
    assert "sensitive file contents" not in safe
    assert "image-secret" not in safe
    assert built.input_token_estimate >= 4096
    assert "attachment_text" not in request.model_dump()


def test_context_builder_does_not_duplicate_session_system_messages() -> None:
    request = runtime_request(
        messages=(SessionMessage(role="SYSTEM", content="old system"),)
    )

    built = ContextBuilder().build(request)

    assert [message.role for message in built.request.messages] == ["user"]


def test_context_builder_omits_temperature_for_azure_openai() -> None:
    request = runtime_request()
    azure_version = request.agent_version.model_copy(
        update={"model_provider": "azure_openai"}
    )
    built = ContextBuilder().build(
        request.model_copy(update={"agent_version": azure_version})
    )

    assert built.request.temperature is None


def test_context_builder_omits_temperature_for_gemini_3_8_flash() -> None:
    request = runtime_request()
    gemini_version = request.agent_version.model_copy(
        update={
            "model_provider": "google",
            "model_name": "gemini-3.8-flash",
        }
    )

    built = ContextBuilder().build(
        request.model_copy(update={"agent_version": gemini_version})
    )

    assert built.request.temperature is None


def test_runtime_budget_rejects_mismatched_workspace() -> None:
    request = runtime_request()
    request = request.model_copy(update={"workspace_id": uuid4()})

    with pytest.raises(RuntimeExecutionError) as error:
        AgentRuntime._validate_request(request)

    assert error.value.code == "ACCESS_DENIED"
    assert error.value.status_code == 403


def test_runtime_budget_rejects_cross_agent_session() -> None:
    request = runtime_request()
    request = request.model_copy(
        update={"session": request.session.model_copy(update={"agent_id": uuid4()})}
    )

    with pytest.raises(RuntimeExecutionError) as error:
        AgentRuntime._validate_request(request)

    assert error.value.code == "RESOURCE_NOT_FOUND"
    assert error.value.status_code == 404


def test_runtime_budget_is_conservative_and_explicit() -> None:
    budget = ExecutionBudget()

    assert budget.max_steps == 20
    assert budget.max_model_calls == 10
    assert budget.max_tool_calls == 10
    assert budget.max_child_runs == 5
    assert budget.max_agent_depth == 3
    assert budget.max_total_tokens == 100_000
    assert budget.timeout_seconds == 120


def test_budget_tracker_accumulates_model_rounds_and_tool_calls() -> None:
    request = runtime_request(max_total_tokens=20)
    tracker = ExecutionBudgetTracker(request)
    remaining = tracker.begin_model_call()
    assert remaining > 0
    tracker.record_response(
        ModelResponse(
            content="answer",
            usage=ModelUsage(input_tokens=4, output_tokens=2, total_tokens=6),
        ),
        ContextBuilder().build(request).request,
    )
    tracker.record_tool_calls(2)

    assert tracker.model_calls == 1
    assert tracker.tool_calls == 2
    assert tracker.usage().total_tokens == 6


def test_shared_execution_context_accumulates_tree_counters_and_reports_limits() -> (
    None
):
    context = ExecutionContext(
        budget={
            "max_steps": 3,
            "max_model_calls": 2,
            "max_tool_calls": 2,
            "max_child_runs": 1,
            "max_agent_runs": 2,
            "max_agent_depth": 1,
            "max_total_tokens": 100,
            "timeout_seconds": 30,
        },
        trace_id=uuid4(),
    )
    child = context.fork(parent_run_id=uuid4(), parent_span_id=uuid4(), agent_depth=1)

    context.increment("agent_runs", limit_name="max_agent_runs")
    child.increment("child_runs", limit_name="max_child_runs")
    child.increment("model_calls", limit_name="max_model_calls")

    assert context.snapshot()["agent_runs"] == 1
    assert context.snapshot()["child_runs"] == 1
    assert child.snapshot() == context.snapshot()

    with pytest.raises(RuntimeExecutionError) as error:
        child.increment("child_runs", limit_name="max_child_runs")

    assert error.value.code == "RUN_LIMIT_EXCEEDED"
    assert error.value.details == {
        "budget": "max_child_runs",
        "used": 2,
        "limit": 1,
    }


def test_estimate_model_cost_applies_cached_input_rate() -> None:
    cost = estimate_model_cost(
        TokenUsage(
            input_tokens=1_000_000,
            output_tokens=100_000,
            total_tokens=1_100_000,
            cached_input_tokens=200_000,
        ),
        input_price_per_million=Decimal("1.25"),
        output_price_per_million=Decimal(10),
        cached_input_price_per_million=Decimal("0.125"),
    )

    assert cost == Decimal("2.02500000")


def test_provider_metadata_drops_secret_shaped_fields() -> None:
    assert _safe_provider_metadata(
        {
            "request_id": "req-123",
            "api_key": "do-not-store",
            "nested": {"token": "secret"},
        }
    ) == {"request_id": "req-123", "nested": {}}


@pytest.mark.asyncio
async def test_tool_approval_returns_token_usage_without_budget_counters() -> None:
    request = runtime_request()
    session = SimpleNamespace(add=Mock(), flush=AsyncMock(), commit=AsyncMock())
    registry = SimpleNamespace(validate_request=Mock())
    runtime = AgentRuntime(session, registry)  # type: ignore[arg-type]
    run_id = uuid4()
    trace_id = uuid4()
    run = SimpleNamespace(id=run_id, started_at=datetime.now(UTC))
    trace = SimpleNamespace(id=trace_id)
    root_span = SimpleNamespace(id=uuid4())
    user_message = SimpleNamespace()
    runtime.lifecycle.start = AsyncMock(  # type: ignore[method-assign]
        return_value=(run, trace, root_span, user_message)
    )
    runtime._apply_input_guardrail = AsyncMock(  # type: ignore[method-assign]
        return_value=request
    )
    runtime._evaluate_guardrail = AsyncMock(  # type: ignore[method-assign]
        return_value=GuardrailEvaluation(value="approved candidate")
    )
    response = ModelResponse(
        content="",
        tool_calls=(ModelToolCall(id="call-1", name="send", arguments={}),),
    )
    provider = FakeModelProvider(lambda _request: response)
    runtime._model_provider_and_key = AsyncMock(  # type: ignore[method-assign]
        return_value=(provider, "test-key")
    )
    runtime.accounting.record_model_accounting = AsyncMock()  # type: ignore[method-assign]
    runtime.tool_executor.execute = AsyncMock(  # type: ignore[method-assign]
        side_effect=RuntimeExecutionError(
            "GUARDRAIL_APPROVAL_REQUIRED",
            "Approval required.",
            status_code=202,
            run_id=run_id,
            trace_id=trace_id,
        )
    )

    result = await runtime.run(request)

    assert result.status == "WAITING_APPROVAL"
    assert result.run_id == run_id
    assert result.trace_id == trace_id
    assert result.completed_at is None
    assert set(result.usage.model_dump(exclude_none=True)) == {
        "input_tokens",
        "output_tokens",
        "total_tokens",
    }
    assert result.usage.total_tokens == (
        result.usage.input_tokens + result.usage.output_tokens
    )


def test_context_span_type_and_usage_are_exposed_by_trace_contract() -> None:
    span = Span(
        id=uuid4(),
        trace_id=uuid4(),
        span_type=SpanType.CONTEXT_BUILD,
        name="context.build",
        status=SpanStatus.COMPLETED,
        attributes={},
        usage={
            "input_tokens": 120,
            "total_tokens": 120,
            "input_tokens_estimated": True,
        },
        started_at=datetime.now(UTC),
    )

    response = _span_response(span)

    assert response.type == SpanType.CONTEXT_BUILD
    assert response.usage["input_tokens"] == 120
    assert response.usage["input_tokens_estimated"] is True
