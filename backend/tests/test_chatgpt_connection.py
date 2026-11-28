import asyncio
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
from local_backend.services.chatgpt import ChatGPTConnection, ChatGPTPlanUnavailable
from pydantic_ai.providers.openai_chatgpt import OpenAIChatGPTCredentials, OpenAIChatGPTOAuthFlow


def test_chatgpt_plan_can_be_granted_reloaded_and_disconnected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    scope = ""

    async def exchange(flow: OpenAIChatGPTOAuthFlow) -> OpenAIChatGPTCredentials:
        return OpenAIChatGPTCredentials(
            client_id=flow.client_id or "oaiapp_test",
            access_token="test",
            refresh_token="test",
            scope=scope,
        )

    async def exercise() -> None:
        nonlocal scope
        connection = ChatGPTConnection(tmp_path)
        assert await connection.status() == "disconnected"
        query = parse_qs(urlsplit(await connection.start()).query)
        assert query["client_id"] == ["dynamic_agent_client"]
        assert query["code_challenge_method"] == ["S256"]
        assert connection.login is not None
        await connection.login
        assert await connection.status() == "declined"
        with pytest.raises(ChatGPTPlanUnavailable):
            await connection.model("openai-chatgpt:gpt-6.1-sol")

        scope = "chatgpt.tokens.use.direct"
        connection = ChatGPTConnection(tmp_path)
        query = parse_qs(urlsplit(await connection.start()).query)
        assert query["client_id"] == ["oaiapp_test"]
        assert query["prompt"] == ["consent"]
        assert connection.login is not None
        await connection.login
        assert await connection.status() == "connected"
        model = await connection.model("openai-chatgpt:gpt-6.1-sol")
        assert model is not None and model.system == "openai-chatgpt"

        connection.disconnect()
        assert await connection.status() == "disconnected"
        with pytest.raises(ChatGPTPlanUnavailable):
            await connection.model("openai-chatgpt:gpt-6.1-sol")

    monkeypatch.setattr("local_backend.services.chatgpt.loopback_port", lambda: 1455)
    monkeypatch.setattr(OpenAIChatGPTOAuthFlow, "exchange_code_from_callback", exchange)
    asyncio.run(exercise())
