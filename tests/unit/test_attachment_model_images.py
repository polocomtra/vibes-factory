import pytest

from apps.api.app.model_providers.contracts import (
    ModelImage,
    ModelMessage,
    ModelRequest,
)
from apps.api.app.model_providers.errors import ProviderError
from apps.api.app.model_providers.providers.deepseek import DeepSeekProvider
from apps.api.app.model_providers.providers.gemini import _generate_contents
from apps.api.app.model_providers.providers.openai import _response_input
from apps.api.app.runtime.budget import estimate_model_request


def image_request(provider: str) -> ModelRequest:
    return ModelRequest(
        provider=provider,
        model="example",
        messages=(
            ModelMessage(
                role="user",
                content="Describe",
                images=(
                    ModelImage(
                        mime_type="image/png",
                        data=b"image bytes",
                        width=100,
                        height=100,
                    ),
                ),
            ),
        ),
    )


def test_openai_image_uses_multimodal_content_for_single_message() -> None:
    result = _response_input(image_request("openai"))
    assert isinstance(result, list)
    assert (
        result[0]["content"][1]["image_url"] == "data:image/png;base64,aW1hZ2UgYnl0ZXM="
    )


def test_gemini_image_uses_inline_bytes() -> None:
    result = _generate_contents(image_request("google"))
    assert result[0]["parts"][1]["inline_data"]["data"] == b"image bytes"


def test_images_never_serialize_raw_bytes_and_are_included_in_budget() -> None:
    request = image_request("openai")
    assert "data" not in request.model_dump()["messages"][0]["images"][0]
    assert estimate_model_request(request) >= 4096


def test_unsupported_adapter_rejects_image() -> None:
    with pytest.raises(ProviderError) as error:
        DeepSeekProvider._messages(image_request("deepseek"))
    assert error.value.code == "MODEL_CAPABILITY_UNSUPPORTED"
