import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from urllib.parse import parse_qs, urlencode, urlsplit

from local_backend.services.google_tools import workspace_tools
from local_backend.services.google_workspace import SCOPES, GoogleWorkspace


def test_gmail_send_waits_for_explicit_confirmation(tmp_path: Path, monkeypatch) -> None:
    async def scenario() -> None:
        workspace = GoogleWorkspace(tmp_path)
        request = AsyncMock(return_value={"id": "sent-id"})
        monkeypatch.setattr(workspace, "request", request)

        for answer, expected in [("no", "Sending declined."), ("SEND", "sent")]:
            form = SimpleNamespace(form_shown=False, ask=AsyncMock(return_value=answer), state=lambda _: None)
            tool = workspace_tools(workspace, form).tools["gmail_send"]
            result = await tool.function("alice@example.com", "Hello", "Example")
            assert result["status"] == expected
            assert ("To", "alice@example.com") in form.ask.await_args.args[2]
            if answer == "no":
                request.assert_not_awaited()

        request.assert_awaited_once()
        assert request.await_args.args[1].endswith("/messages/send")

    asyncio.run(scenario())


def test_oauth_requires_state_before_exchanging_code(tmp_path: Path, monkeypatch) -> None:
    async def scenario() -> None:
        workspace = GoogleWorkspace(tmp_path)
        client_file = tmp_path / "client.json"
        client_file.write_text(json.dumps({"installed": {"client_id": "test", "client_secret": "test"}}))
        server = Mock(sockets=[Mock()])
        server.sockets[0].getsockname.return_value = ("127.0.0.1", 30211)
        start_server = AsyncMock(return_value=server)
        monkeypatch.setattr(asyncio, "start_server", start_server)
        token = AsyncMock(return_value={
            "refresh_token": "refresh", "access_token": "access", "scope": " ".join(SCOPES),
        })
        monkeypatch.setattr(workspace, "_token", token)
        query = parse_qs(urlsplit(await workspace.start(str(client_file))).query)
        redirect = urlsplit(query["redirect_uri"][0])
        receive = start_server.await_args.args[0]

        async def callback(state: str) -> bytes:
            params = urlencode({"state": state, "code": "test-code"})
            reader = asyncio.StreamReader()
            reader.feed_data(f"GET {redirect.path}?{params} HTTP/1.1\r\n".encode())
            writer = Mock(drain=AsyncMock())
            await receive(reader, writer)
            return writer.write.call_args.args[0]

        assert b"400 Bad Request" in await callback("wrong-state")
        token.assert_not_awaited()
        assert workspace.status() == "pending"
        assert b"200 OK" in await callback(query["state"][0])
        await workspace.login
        exchange = token.await_args.args[0]
        assert exchange["code"] == "test-code"
        assert exchange["redirect_uri"] == query["redirect_uri"][0]
        assert exchange["code_verifier"] != query["code_challenge"][0]
        assert GoogleWorkspace(tmp_path).status() == "connected"

    asyncio.run(scenario())


def test_connected_chat_can_create_a_google_doc(tmp_path: Path, monkeypatch) -> None:
    from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart, ToolReturnPart
    from pydantic_ai.models.function import FunctionModel

    from local_backend.agents.chat import ChatAgent

    workspace = GoogleWorkspace(tmp_path)
    workspace.credentials = {"refresh_token": "mock"}
    request = AsyncMock(side_effect=[{"documentId": "test-doc"}, {}])
    monkeypatch.setattr(workspace, "request", request)

    class ChatModel(FunctionModel):
        @property
        def system(self) -> str:
            return "workspace-integration-test"

    async def respond(messages, info) -> ModelResponse:
        assert {"run_code", "google_doc_create"} <= {tool.name for tool in info.function_tools}
        if not any(isinstance(part, ToolReturnPart) for part in messages[-1].parts):
            return ModelResponse(parts=[ToolCallPart("google_doc_create", {
                "title": "Notes", "text": "Meeting notes",
            })])
        result = next(part for part in messages[-1].parts if isinstance(part, ToolReturnPart))
        assert "https://docs.google.com/document/d/test-doc/edit" in str(result.content)
        return ModelResponse(parts=[TextPart("Document created.")])

    chat = ChatAgent(lambda _: "unused", google=workspace)
    response = asyncio.run(asyncio.wait_for(chat.reply_with_surface(
        "Create a Google Doc with meeting notes.", conversation="workspace-test", model=None,
        submit=None, resolved_model=ChatModel(respond),
    ), 5))
    assert response["message"] == "Document created."
    assert request.await_count == 2
    assert request.await_args.kwargs["json"]["requests"][0]["insertText"]["text"] == "Meeting notes"
