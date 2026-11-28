import asyncio
from collections.abc import AsyncIterator

from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    TextPart,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel


def create_demo_model() -> FunctionModel:
    return FunctionModel(demo_chat, stream_function=stream_demo_chat)


async def demo_chat(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
    request = messages[-1]
    assert isinstance(request, ModelRequest)
    for part in request.parts:
        if isinstance(part, ToolReturnPart):
            if part.tool_name == "ask_in_chat":
                return ModelResponse(parts=[TextPart(f"Thanks. Your answer was: {part.content}")])
            if part.tool_name == "create_checklist":
                return ModelResponse(parts=[TextPart("Here’s your editable checklist.")])
            if part.tool_name == "create_parallel_tasks":
                return ModelResponse(parts=[TextPart(f"Queued tasks {', '.join(part.content)}.")])
            return ModelResponse(parts=[TextPart(f"Queued task {part.content}.")])
        if isinstance(part, UserPromptPart) and isinstance(part.content, str) and part.content.lower().startswith("parallel:"):
            prompts = [prompt.strip() for prompt in part.content[9:].split("|")]
            if 2 <= len(prompts) <= 3 and all(0 < len(prompt) <= 500 for prompt in prompts):
                return ModelResponse(parts=[ToolCallPart("create_parallel_tasks", {"prompts": prompts})])
            return ModelResponse(parts=[TextPart("Enter two or three short assignments separated by | after “parallel:”.")])
        if (
            isinstance(part, UserPromptPart) and part.content == "a2ui demo"
            and any(tool.name == "ask_in_chat" for tool in info.function_tools)
        ):
            return ModelResponse(parts=[
                TextPart("I’ll open a short interactive form."),
                ToolCallPart("ask_in_chat", {
                    "title": "Task review", "label": "What should happen next?",
                    "details": [["Task", "Demo review"], ["Status", "Awaiting input"]],
                }),
            ])
        if (
            isinstance(part, UserPromptPart)
            and isinstance(part.content, str)
            and part.content.lower().startswith("task:")
            and (prompt := part.content[5:].strip())
        ):
            return ModelResponse(parts=[ToolCallPart("schedule_task", {"prompt": prompt})])
        if isinstance(part, UserPromptPart) and isinstance(part.content, str) and "checklist" in part.content.lower():
            _, _, details = part.content.partition(":")
            items = [item.strip()[:80] for item in details.split(",") if item.strip()][:8]
            return ModelResponse(parts=[ToolCallPart("create_checklist", {
                "title": "Checklist" if items else "Launch checklist",
                "items": items or ["Draft the announcement", "Review pricing", "Confirm the launch date"],
            })])
    return ModelResponse(parts=[TextPart(
        "Try “task: Draft a plan”, “parallel: Draft a plan | Write an announcement”, "
        "“checklist: Draft the announcement, Review pricing”, or “a2ui demo”."
    )])



async def stream_demo_chat(
    messages: list[ModelMessage], info: AgentInfo,
) -> AsyncIterator[str | dict[int, DeltaToolCall]]:
    response = await demo_chat(messages, info)
    for index, part in enumerate(response.parts):
        if isinstance(part, ToolCallPart):
            yield {index: DeltaToolCall(part.tool_name, part.args_as_json_str(), tool_call_id=part.tool_call_id)}
        elif isinstance(part, TextPart):
            for offset in range(0, len(part.content), 12):
                # Pace the local demo so its stream is visible without a provider account.
                await asyncio.sleep(0.06)
                yield part.content[offset:offset + 12]


def create_task_demo_model() -> FunctionModel:
    return FunctionModel(demo_task)


async def demo_task(messages: list[ModelMessage], _: AgentInfo) -> ModelResponse:
    request = messages[-1]
    assert isinstance(request, ModelRequest)
    for part in request.parts:
        if isinstance(part, ToolReturnPart):
            return ModelResponse(parts=[TextPart(str(part.content))])
    return ModelResponse(parts=[ToolCallPart("run_code", {"code": "await simulate_work()"})])
