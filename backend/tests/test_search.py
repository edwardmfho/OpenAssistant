import asyncio
import json
import sys
from pathlib import Path

import pytest
from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart, ToolReturnPart
from pydantic_ai.models.function import FunctionModel
from pydantic_ai.models.test import TestModel as AgentTestModel

from local_backend.agents.chat.agent import ChatAgent
from local_backend.services import fetch, search


class SearchModel(AgentTestModel):
    @property
    def system(self) -> str:
        return "search-integration-test"


class TaskModel(FunctionModel):
    @property
    def system(self) -> str:
        return "search-integration-test"


def task_model(tool_call: str) -> FunctionModel:
    def respond(messages, info):
        assert {tool.name for tool in info.function_tools} == {"run_code"}
        for part in messages[-1].parts:
            if isinstance(part, ToolReturnPart):
                return ModelResponse(parts=[TextPart(json.dumps(part.content))])
        return ModelResponse(parts=[ToolCallPart("run_code", {"code": tool_call})])

    return TaskModel(respond)


def test_chat_and_tasks_can_use_searxng(monkeypatch, tmp_path: Path) -> None:
    worker = tmp_path / "worker.py"
    result = {"url": "https://example.com/source", "title": "Example", "content": "A search snippet"}
    payload = {
        "results": [
            {"url": "file:///private.txt"},
            result,
            result,
        ],
        "unresponsive_engines": [],
    }
    worker.write_text(
        f"import sys\nassert sys.stdin.read()\nprint({json.dumps(payload)!r})\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(search, "search_command", lambda: [sys.executable, str(worker)])
    chat = ChatAgent(lambda _: "task-id")
    with chat.agent.override(model=SearchModel(call_tools=["web_search"])):
        reply = asyncio.run(chat.reply("Search the public web for an example."))
    task_output = asyncio.run(chat.run_task(
        "task-id", "Search for an example", lambda _: None,
        model=task_model("await web_search(query='example')"),
    ))
    assert json.loads(reply)["web_search"] == json.loads(task_output) == {
        "results": [{
            "title": "Example",
            "url": "https://example.com/source",
            "snippet": "A search snippet",
        }],
        "error": None,
    }


def test_chat_and_tasks_can_fetch_a_url(monkeypatch) -> None:
    def fetch_page(url: str, pattern: str | None) -> fetch.FetchResponse:
        return {"url": url, "content": "Example page text", "truncated": False, "error": None}

    async def run_inline(function, *args):
        return function(*args)

    monkeypatch.setattr(fetch, "to_thread", run_inline)
    monkeypatch.setattr(fetch, "fetch_page", fetch_page)
    chat = ChatAgent(lambda _: "task-id")
    with chat.agent.override(model=SearchModel(call_tools=["fetch_url"])):
        reply = asyncio.run(chat.reply("Read a webpage.", conversation="fetch-integration-test"))
    task_output = asyncio.run(chat.run_task(
        "task-id", "Read a webpage.", lambda _: None,
        model=task_model("await fetch_url(url='https://example.com/')"),
    ))
    assert json.loads(reply)["fetch_url"]["content"] == json.loads(task_output)["content"] == "Example page text"


def test_fetch_rejects_private_addresses() -> None:
    for url in ("http://127.0.0.1/", "http://[::ffff:127.0.0.1]/"):
        with pytest.raises(ValueError, match="The URL must resolve to a public address"):
            fetch.fetch_page(url)


def test_fetch_filters_extracted_page_text(monkeypatch) -> None:
    from io import BytesIO
    from unittest.mock import Mock

    mock_socket = Mock()
    mock_socket.makefile.return_value = BytesIO(
        b"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\r\n"
        b"<p>First line</p><script>find this script</script>"
        b"<p>Find <strong>this</strong> line</p><p>Last line</p>"
    )
    monkeypatch.setattr(fetch.socket, "socket", lambda *args: mock_socket)
    result = fetch.fetch_page("http://93.184.215.14/", "FIND THIS")

    mock_socket.connect.assert_called_once_with(("93.184.215.14", 80))
    assert result == {
        "url": "http://93.184.215.14/",
        "content": "Find this line",
        "truncated": False,
        "error": None,
    }
