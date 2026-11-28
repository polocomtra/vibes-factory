"""VibesFactory FastAPI application entrypoint."""

from contextlib import asynccontextmanager

import structlog
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import SQLAlchemyError
from starlette import status

from .agents.routes import router as agent_router
from .approvals.routes import router as approval_router
from .attachments.routes import router as attachment_router
from .config import get_settings
from .credentials.routes import router as credential_router
from .db import check_database, dispose_engine
from .deployments.routes import router as deployment_router
from .errors import error_response, register_exception_handlers
from .evaluations.routes import router as evaluation_router
from .guardrails.routes import router as guardrail_router
from .knowledge.routes import router as knowledge_router
from .logging import configure_logging
from .mcp.routes import router as mcp_router
from .memory.routes import router as memory_router
from .middleware import request_id_middleware
from .model_connections.routes import router as model_connection_router
from .model_providers.routes import router as model_provider_router
from .monitoring.routes import router as monitoring_router
from .runs.routes import router as run_router
from .sessions.routes import router as session_router
from .telemetry import initialize_telemetry
from .tools.routes import router as tool_router
from .traces.routes import router as trace_router
from .workflows.chat import router as workflow_chat_router
from .workflows.routes import router as workflow_router
from .workspaces.routes import router as workspace_router

settings = get_settings()
configure_logging(settings)
logger = structlog.get_logger(__name__)


@asynccontextmanager
async def lifespan(_: FastAPI):
    initialize_telemetry(settings)
    logger.info("application_started", environment=settings.environment)
    yield
    await dispose_engine()
    logger.info("application_stopped")


app = FastAPI(
    title="VibesFactory API",
    version="0.1.0",
    description="Production-inspired Agentic AI Platform API",
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.middleware("http")(request_id_middleware)
register_exception_handlers(app)
app.include_router(workspace_router)
app.include_router(agent_router)
app.include_router(approval_router)
app.include_router(model_provider_router)
app.include_router(model_connection_router)
app.include_router(session_router)
app.include_router(attachment_router)
app.include_router(run_router)
app.include_router(trace_router)
app.include_router(tool_router)
app.include_router(credential_router)
app.include_router(mcp_router)
app.include_router(knowledge_router)
app.include_router(memory_router)
app.include_router(guardrail_router)
app.include_router(workflow_router)
app.include_router(workflow_chat_router)
app.include_router(evaluation_router)
app.include_router(deployment_router)
app.include_router(monitoring_router)


@app.get("/health", tags=["system"])
async def health() -> dict[str, str]:
    """Return process health without requiring external dependencies."""

    return {"status": "ok", "service": "vibesfactory-api"}


@app.get("/ready", tags=["system"], response_model=None)
async def readiness(request: Request) -> dict[str, object] | JSONResponse:
    """Return readiness only when PostgreSQL is reachable."""

    try:
        await check_database()
    except (SQLAlchemyError, OSError):
        logger.exception("readiness_database_check_failed")
        return error_response(
            request,
            code="SERVICE_NOT_READY",
            message="The database is not ready.",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            details={"database": "unavailable"},
        )

    return {"status": "ready", "checks": {"database": "ok"}}
