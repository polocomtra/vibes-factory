"""Request-boundary checks before multipart spooling or blob writes."""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import FastAPI, HTTPException
from httpx import ASGITransport, AsyncClient, Request
from starlette.requests import Request as StarletteRequest

from apps.api.app.attachments import routes
from apps.api.app.attachments.service import AttachmentError
from apps.api.app.attachments.uploads import read_upload
from apps.api.app.auth.dependencies import get_current_user
from apps.api.app.config import Settings, get_settings
from apps.api.app.db import get_session
from apps.api.app.errors import register_exception_handlers


def upload_app(monkeypatch, *, authenticated=True):
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(routes.router)
    settings = Settings(
        _env_file=None, max_attachment_document_bytes=8, max_attachment_image_bytes=8
    )

    async def user():
        if not authenticated:
            raise HTTPException(401, detail={"code": "AUTHENTICATION_REQUIRED"})
        return SimpleNamespace(id=uuid4())

    app.dependency_overrides[get_current_user] = user
    app.dependency_overrides[get_session] = lambda: object()
    app.dependency_overrides[get_settings] = lambda: settings
    monkeypatch.setattr(routes, "_owned_session", AsyncMock(return_value=object()))
    register = AsyncMock()
    monkeypatch.setattr(routes, "register_attachment", register)
    return app, register


@pytest.mark.asyncio
async def test_unauthenticated_upload_does_not_consume_body(monkeypatch):
    app, register = upload_app(monkeypatch, authenticated=False)

    async def body():
        raise AssertionError("Unauthorized multipart body was consumed")
        yield b""  # pragma: no cover

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as c:
        response = await c.post(
            f"/v1/sessions/{uuid4()}/attachments",
            content=body(),
            headers={
                "Content-Type": "multipart/form-data; boundary=test",
                "Idempotency-Key": "one",
            },
        )
    assert response.status_code == 401
    register.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("declared_length", [True, False])
async def test_oversized_multipart_is_bounded_before_registration(
    monkeypatch, declared_length
):
    app, register = upload_app(monkeypatch)
    prefix = (
        b'--test\r\nContent-Disposition: form-data; name="file"; '
        b'filename="a.txt"\r\nContent-Type: text/plain\r\n\r\n'
    )
    data = prefix + b"x" * (70 * 1024) + b"\r\n--test--\r\n"

    async def chunks():
        for index in range(0, len(data), 4096):
            yield data[index : index + 4096]

    headers = {
        "Content-Type": "multipart/form-data; boundary=test",
        "Idempotency-Key": "one",
    }
    if declared_length:
        headers["Content-Length"] = str(len(data))
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as c:
        response = await c.post(
            f"/v1/sessions/{uuid4()}/attachments", content=chunks(), headers=headers
        )
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "DOCUMENT_TOO_LARGE"
    register.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "files,expected_status",
    [
        ([("file", ("a.txt", b"x" * 9, "text/plain"))], 413),
        (
            [
                ("file", ("a.txt", b"a", "text/plain")),
                ("extra", ("b.txt", b"b", "text/plain")),
            ],
            422,
        ),
        ([("wrong_name", ("a.txt", b"a", "text/plain"))], 422),
    ],
)
async def test_file_limit_and_single_file_contract(files, expected_status):
    upload = Request("POST", "http://test", files=files)
    upload.read()

    async def receive():
        return {"type": "http.request", "body": upload.content, "more_body": False}

    request = StarletteRequest(
        {
            "type": "http",
            "method": "POST",
            "path": "/",
            "app": FastAPI(),
            "headers": [(key.lower(), value) for key, value in upload.headers.raw],
        },
        receive=receive,
    )
    settings = Settings(
        _env_file=None, max_attachment_document_bytes=8, max_attachment_image_bytes=8
    )
    with pytest.raises(AttachmentError) as error:
        await read_upload(request, settings)
    assert error.value.status_code == expected_status
