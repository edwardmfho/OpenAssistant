import asyncio
import json
from unittest.mock import AsyncMock, Mock

from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart, ToolReturnPart, UserPromptPart
from pydantic_ai.models.function import FunctionModel

from local_backend.agents.chat.agent import ChatAgent
from local_backend.services.browser import BrowserSession
from local_backend.storage import Database


class BrowserTestModel(FunctionModel):
    @property
    def system(self) -> str:
        return "browser-integration-test"


def test_chat_and_tasks_can_navigate_and_click(monkeypatch, tmp_path) -> None:
    page = Mock(url="https://example.com/")
    page.goto = AsyncMock()
    page.get_by_role.return_value.click = AsyncMock()
    page.locator.return_value.aria_snapshot = AsyncMock(return_value='- button "Continue"')

    async def start(session):
        session.page = page
        return page

    monkeypatch.setattr(BrowserSession, "start", start)

    def respond(messages, info):
        tool_names = {tool.name for tool in info.function_tools}
        prompt = next(part for part in messages[0].parts if isinstance(part, UserPromptPart))
        if prompt.content == "Navigate to example.com and click Continue.":
            assert tool_names == {"run_code"}
            last = messages[-1].parts[0]
            if isinstance(last, ToolReturnPart):
                return ModelResponse(parts=[TextPart(json.dumps(last.content))])
            return ModelResponse(parts=[ToolCallPart("run_code", {"code": (
                "browser_control(action='navigate', url='https://example.com/')\n"
                "browser_control(action='click', role='button', name='Continue')"
            )})])
        assert {"browser_control", "schedule_task"} <= tool_names
        assert "simulate_work" not in tool_names
        last = messages[-1].parts[0]
        if isinstance(last, ToolReturnPart):
            assert last.content["snapshot"] == '- button "Continue"'
            if last.tool_call_id == "click":
                return ModelResponse(parts=[TextPart(json.dumps(last.content))])
            return ModelResponse(parts=[ToolCallPart(
                "browser_control", {"action": "click", "role": "button", "name": "Continue"}, "click",
            )])
        return ModelResponse(parts=[ToolCallPart(
            "browser_control", {"action": "navigate", "url": "https://example.com/"}, "navigate",
        )])

    chat = ChatAgent(lambda _: "task-id", database=Database(tmp_path))
    with chat.agent.override(model=BrowserTestModel(respond)):
        replies = (
            asyncio.run(chat.reply("Open https://example.com/ and click Continue.")),
            asyncio.run(chat.run_task("id", "Navigate to example.com and click Continue.", lambda _: None)),
        )
    for reply in replies:
        assert json.loads(reply)["url"] == "https://example.com/"

    assert page.goto.await_count == 2
    assert page.get_by_role.return_value.click.await_count == 2
