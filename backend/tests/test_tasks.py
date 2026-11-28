import asyncio
import json
import os
import sys
from pathlib import Path

from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart, ToolCallPart, ToolReturnPart
from pydantic_ai.models import Model
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel

from local_backend.agents.chat import ChatAgent
from local_backend.rpc import Request, dispatch
from local_backend.services import search
from local_backend.services.tasks import Progress, TaskManager, TaskSnapshot
from local_backend.storage import Database, register_document


def test_scheduler_limits_concurrency_and_handles_all_terminal_states():
    async def scenario():
        events: list[TaskSnapshot] = []
        started: asyncio.Queue[str] = asyncio.Queue()
        release = asyncio.Event()

        async def runner(task_id: str, prompt: str, progress: Progress) -> str:
            started.put_nowait(task_id)
            progress(25)
            await release.wait()
            if prompt == "fail":
                raise RuntimeError("test failure")
            return prompt

        manager = TaskManager(runner, events.append, concurrency=2)
        try:
            first, second, third, fourth = [
                manager.submit(prompt) for prompt in ("complete", "cancel", "fail", "skip")
            ]
            assert await started.get() == first.id
            assert await started.get() == second.id
            assert manager.get(third.id).status == "queued"
            assert manager.cancel(fourth.id).status == "cancelled"
            assert manager.cancel(second.id).status == "cancelled"
            assert await started.get() == third.id
            assert manager.get(third.id).progress == 25

            release.set()
            await asyncio.sleep(0)
            assert manager.get(first.id).result == "complete"
            assert manager.get(first.id).progress == 100
            assert manager.get(third.id).status == "failed"
            assert manager.get(third.id).error
            assert [item.status for item in events if item.id == fourth.id] == ["queued", "cancelled"]
            assert manager.cancel(first.id).status == "completed"
        finally:
            await manager.close()

    asyncio.run(asyncio.wait_for(scenario(), 3))


def test_chat_queues_agent_work_and_reports_progress_independently():
    async def scenario():
        events: asyncio.Queue[TaskSnapshot] = asyncio.Queue()
        chat = ChatAgent(lambda prompt: manager.submit(prompt).id, step_seconds=0.02)
        manager = TaskManager(chat.run_task, events.put_nowait)
        try:
            response = await chat.reply("task: Draft a plan")
            queued = await events.get()
            assert queued.status == "queued"
            assert queued.id in response
            assert queued.prompt == "Draft a plan"
            assert manager.get(queued.id).status in ("queued", "running")
            assert "task:" in await chat.reply("Hello")

            progresses = []
            while True:
                task = await events.get()
                progresses.append(task.progress)
                if task.status == "completed":
                    assert task.result == "Simulated work finished."
                    break
            assert progresses == [0, 20, 40, 60, 80, 100]
        finally:
            await manager.close()

    asyncio.run(asyncio.wait_for(scenario(), 3))


def test_stdio_supports_live_events_and_cancellation():
    async def scenario():
        env = {**os.environ, "OPENASSISTANT_MODEL": "ignored:old-config", "OPENASSISTANT_TASK_CONCURRENCY": "1"}
        bootstrap = Path(__file__).resolve().parents[1] / "bootstrap.py"
        process = await asyncio.create_subprocess_exec(
            sys.executable, "-I", "-u", str(bootstrap), env=env,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        )
        assert process.stdin and process.stdout
        events = []

        async def request(request_id: str, method: str, **params) -> dict:
            frame = {"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}
            process.stdin.write(json.dumps(frame).encode() + b"\n")
            await process.stdin.drain()
            while line := await process.stdout.readline():
                message = json.loads(line)
                if message.get("id") == request_id:
                    return message
                if message.get("method") == "tasks.updated":
                    events.append(message)
            raise AssertionError("Backend closed before returning a response")

        try:
            first = await request("chat", "chat.send", message="task: Draft a plan")
            task_id = first["result"]["message"].split()[-1].rstrip(".")
            assert events[0]["method"] == "tasks.updated"
            assert events[0]["params"]["status"] == "queued"
            assert events[0]["params"]["id"] == task_id

            page = await request("list", "tasks.list")
            assert page["result"]["tasks"][0]["id"] == task_id
            await request("second", "chat.send", message="task: Review the plan")
            running = await request("get", "tasks.get", task_id=task_id)
            assert running["result"]["status"] == "running"
            queued = [event["params"] for event in events if event["params"]["status"] == "queued"]
            assert len(queued) == 2
            assert queued[1]["id"] != task_id

            cancelled = await request("cancel", "tasks.cancel", task_id=task_id)
            assert cancelled["result"]["status"] == "cancelled"
            assert any(event["params"]["status"] == "cancelled" for event in events)
            missing = await request("missing", "tasks.get", task_id="missing")
            assert missing["error"]["code"] == -32001
        finally:
            process.stdin.close()
            try:
                await asyncio.wait_for(process.wait(), 3)
            except TimeoutError:
                process.kill()
                await process.wait()
                raise

    asyncio.run(asyncio.wait_for(scenario(), 10))


def test_chat_delegates_parallel_assignments_through_rpc():
    async def scenario():
        started: asyncio.Queue[str] = asyncio.Queue()
        release = asyncio.Event()
        finished = asyncio.Event()
        class WaitingAssistant(ChatAgent):
            async def run_task(
                self, task_id: str, prompt: str, progress: Progress, *, model: str | Model | None = None
            ) -> str:
                assert model is None
                started.put_nowait(task_id)
                await release.wait()
                return prompt

        def publish(snapshot: TaskSnapshot) -> None:
            if snapshot.status == "completed":
                finished.set()

        chat = WaitingAssistant(lambda prompt: manager.submit(prompt).id)
        manager = TaskManager(chat.run_task, publish)
        request = Request(jsonrpc="2.0", id="parallel", method="chat.send", params={
            "message": "parallel: Draft a checklist | Write an announcement",
        })
        try:
            response = await dispatch(request, chat, manager)
            first, second = await started.get(), await started.get()
            assert all(task_id in response["result"]["message"] for task_id in (first, second))
            assert manager.get(first).status == manager.get(second).status == "running"
            manager.cancel(first)
            release.set()
            await finished.wait()
            assert manager.get(first).status == "cancelled"
            assert manager.get(second).result == "Write an announcement"
        finally:
            await manager.close()

    asyncio.run(asyncio.wait_for(scenario(), 3))


def test_code_mode_combines_chat_tools_in_one_model_turn(monkeypatch, tmp_path: Path):
    calls = 0
    queued = []

    worker = tmp_path / "worker.py"
    payload = {"results": [{"title": "Launch guide", "url": "https://example.com/launch"}]}
    worker.write_text(
        'import sys\nassert sys.stdin.read() == "launch planning"\n'
        f"print({json.dumps(payload)!r})\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(search, "search_command", lambda: [sys.executable, str(worker)])

    class CodeModeModel(FunctionModel):
        @property
        def system(self) -> str:
            return "code-mode-integration-test"

    def submit(prompt: str) -> str:
        queued.append(prompt)
        return f"task-{len(queued)}"

    def respond(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        nonlocal calls
        calls += 1
        assert {tool.name for tool in info.function_tools} == {"run_code"}
        if calls == 1:
            return ModelResponse(parts=[ToolCallPart("run_code", {"code": (
                "browser = browser_control(action='inspect')\n"
                "assert browser['error'] == 'Navigate to a page first.'\n"
                "results = await web_search(query='launch planning')\n"
                "await schedule_task(prompt='Write the announcement')\n"
                "await create_parallel_tasks(prompts=['Review pricing', 'Confirm the date'])\n"
                "files = await list_card_files()\n"
                "assert await read_attachment(file_id=files[0]['id']) == 'Launch notes'\n"
                "await create_checklist(title=results['results'][0]['title'], items=['Write the announcement'], "
                "file_ids=[file['id'] for file in files])"
            )})])
        assert any(isinstance(part, ToolReturnPart) for part in messages[-1].parts)
        return ModelResponse(parts=[TextPart("Checklist ready.")])

    database = Database(tmp_path)
    attachment = tmp_path / "notes.txt"
    attachment.write_text("Launch notes", encoding="utf-8")
    with database.session() as session:
        register_document(session, attachment, "code-mode-test")
        session.commit()
    chat = ChatAgent(submit, database=database)
    response = asyncio.run(asyncio.wait_for(chat.reply_with_surface(
        "Create a checklist with my files.",
        conversation="code-mode-test",
        model=None,
        submit=None,
        resolved_model=CodeModeModel(respond),
    ), 5))
    assert calls == 2
    assert queued == ["Write the announcement", "Review pricing", "Confirm the date"]
    assert response["surface"]["event"]["snapshot"]["title"] == "Launch guide"
    assert response["surface"]["event"]["snapshot"]["files"][0]["name"] == "notes.txt"


def test_chat_request_selects_models_for_chat_and_queued_work():
    async def scenario():
        events: asyncio.Queue[TaskSnapshot] = asyncio.Queue()
        chat = ChatAgent(lambda prompt: manager.submit(prompt).id, step_seconds=0)
        manager = TaskManager(chat.run_task, events.put_nowait, concurrency=1)

        async def send(message: str, **models: str) -> dict:
            request = Request(
                jsonrpc="2.0", id="settings", method="chat.send",
                params={"message": message, "conversation": "settings-test", **models},
            )
            return await dispatch(request, chat, manager)

        try:
            external = await send("Hello", chat_model="unknown:example")
            assert external["error"]["code"] == -32004
            offline = await send("Hello")
            assert "task:" in offline["result"]["message"]

            configured = await send("task: Draft a plan", task_model="test")
            queued = await events.get()
            assert queued.id in configured["result"]["message"]
            await send("task: Review the plan")

            completed = []
            while len(completed) < 2:
                snapshot = await events.get()
                if snapshot.status in ("completed", "failed"):
                    completed.append(snapshot)
            assert completed[0].id == queued.id
            assert completed[0].status == "completed"
            assert completed[0].result == "success (no tool calls)"
            assert completed[1].result == "Simulated work finished."

            switched = await send("Hello", chat_model="test")
            assert "schedule_task" in json.loads(switched["result"]["message"])
        finally:
            await manager.close()

    asyncio.run(asyncio.wait_for(scenario(), 3))


def test_chat_streams_intermediate_text_across_tool_calls():
    snapshots: list[str | None] = []
    queued: list[str] = []

    def submit(prompt: str) -> str:
        assert snapshots == ["I’ll check.", "I’ll check. One moment.", None]
        queued.append(prompt)
        return "task-1"

    async def respond(messages: list[ModelMessage], _: AgentInfo):
        if any(isinstance(part, ToolReturnPart) for part in messages[-1].parts):
            yield "Done"
            yield "."
        else:
            yield "I’ll check."
            yield " One moment."
            yield {0: DeltaToolCall("schedule_task", '{"prompt": "Check the launch plan"}')}

    chat = ChatAgent(submit)
    chat._model = FunctionModel(stream_function=respond)
    response = asyncio.run(chat.reply_with_surface(
        "Check the launch plan.",
        conversation="stream-test",
        model=None,
        submit=None,
        stream_text=snapshots.append,
    ))
    assert queued == ["Check the launch plan"]
    assert snapshots == [
        "I’ll check.", "I’ll check. One moment.", None,
        "I’ll check. One moment.\n\nDone", "I’ll check. One moment.\n\nDone.",
    ]
    assert response == {"message": "Done.", "intermediate": "I’ll check. One moment."}
    assert chat.transcript("stream-test", 0, 1) == [{
        "message": "Check the launch plan.", "reply": "Done.", "intermediate": "I’ll check. One moment.",
    }]


def test_parallel_command_keeps_final_reply_without_streaming():
    snapshots: list[str | None] = []
    chat = ChatAgent(lambda prompt: f"id-{prompt}")
    response = asyncio.run(chat.reply_with_surface(
        "parallel: Write the brief | Review pricing",
        conversation="parallel-test",
        model=None,
        submit=None,
        stream_text=snapshots.append,
    ))
    assert response == {"message": "Queued tasks id-Write the brief, id-Review pricing."}
    assert snapshots == []
