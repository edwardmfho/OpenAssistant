import asyncio
import json
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import pytest
from local_backend.agents.chat import ChatAgent
from local_backend.rpc import run
from local_backend.services.surfaces import new_checklist
from local_backend.services.tasks import Progress, TaskManager, TaskSnapshot
from local_backend.storage import ConversationRecord, Database, FileRecord, LocalStorage, SurfaceRecord, TaskRecord, register_document
from pydantic_ai.messages import ModelMessage, ModelMessagesTypeAdapter, ModelRequest, ModelResponse, TextPart, ToolCallPart, ToolReturnPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai_harness.memory import SqliteMemoryStore
from sqlalchemy.exc import IntegrityError
from sqlmodel import select


def test_onboarding_saves_persona_as_first_memory(tmp_path: Path):
    def save(persona: str) -> dict:
        frame = {"jsonrpc": "2.0", "id": "setup", "method": "memory.save_persona", "params": {"persona": persona}}
        sink = BytesIO()
        run(BytesIO(json.dumps(frame).encode() + b"\n"), sink, tmp_path)
        return json.loads(sink.getvalue())

    store = SqliteMemoryStore(database=tmp_path / "openassistant.sqlite3")
    assert save("   ")["error"]["code"] == -32602
    assert asyncio.run(store.read("MEMORY.md", max_chars=2000)) is None
    assert save("  I prefer concise answers.  ")["result"] is True
    first = asyncio.run(store.read("MEMORY.md", max_chars=2000))
    assert first is not None
    assert first.content == "# User persona\n\nI prefer concise answers.\n"

    assert save("I prefer concise answers.")["result"] is True
    assert asyncio.run(store.read("MEMORY.md", max_chars=2000)) == first


def test_chat_memory_survives_reopening_and_is_available_in_a_new_chat(tmp_path: Path):
    preference = "The user prefers temperatures in Celsius."

    def remember(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        assert {tool.name for tool in info.function_tools} == {"run_code"}
        request = messages[-1]
        assert isinstance(request, ModelRequest)
        if any(isinstance(part, ToolReturnPart) and part.tool_name == "run_code" for part in request.parts):
            return ModelResponse(parts=[TextPart("Saved.")])
        return ModelResponse(parts=[ToolCallPart("run_code", {"code": f"await write_memory(content={preference!r})"})])

    def recall(messages: list[ModelMessage], _: AgentInfo) -> ModelResponse:
        assert len(messages) == 1
        assert preference in str(messages[0])
        return ModelResponse(parts=[TextPart("Celsius.")])

    async def chat_once(conversation: str, prompt: str, model: FunctionModel) -> dict:
        database = Database(tmp_path)
        try:
            chat = ChatAgent(lambda _: "task-id", database=database)
            return await chat.reply_with_surface(
                prompt, conversation=conversation, model=None, submit=None, resolved_model=model,
            )
        finally:
            database.close()

    assert asyncio.run(chat_once("first", "Remember that I prefer Celsius.", FunctionModel(remember))) == {
        "message": "Saved.",
    }
    assert asyncio.run(chat_once("second", "Which temperature unit do I prefer?", FunctionModel(recall))) == {
        "message": "Celsius.",
    }


def test_chat_and_document_can_be_read_after_reopening(tmp_path: Path):
    async def save_chat():
        database = Database(tmp_path)
        try:
            chat = ChatAgent(lambda _: "task-id", database=database)
            await chat.reply("Hello", conversation="conversation")
            await chat.reply("Another prompt", conversation="conversation", model="test")
        finally:
            database.close()

    asyncio.run(save_chat())
    document = tmp_path / "notes.txt"
    document.write_text("User contents")
    requests = [
        ("documents.add", {"conversation": "conversation", "path": str(document)}),
        ("documents.list", {"conversation": "conversation"}),
        ("documents.list", {"conversation": "other"}),
        ("chat.history", {"conversation": "conversation"}),
        ("chat.history", {"conversation": "conversation", "offset": 1}),
    ]
    frames = BytesIO(b"".join(
        json.dumps({"jsonrpc": "2.0", "id": str(i), "method": method, "params": params}).encode() + b"\n"
        for i, (method, params) in enumerate(requests)
    ))
    sink = BytesIO()
    run(frames, sink, tmp_path)
    added, attachments, other_attachments, first_page, second_page = [json.loads(line)["result"] for line in sink.getvalue().splitlines()]
    assert added == {"message": "notes.txt"}
    assert attachments == {"names": ["notes.txt"], "next_offset": None}
    assert other_attachments == {"names": [], "next_offset": None}
    assert first_page["turns"][0]["message"] == "Hello"
    assert first_page["next_offset"] == 1
    assert second_page["turns"][0]["message"] == "Another prompt"
    assert second_page["next_offset"] is None

    database = Database(tmp_path)
    try:
        with database.session() as session:
            saved = session.exec(select(FileRecord)).one()
            assert saved.path == str(document)
            assert saved.conversation_id == "conversation"
            assert not saved.generated
        assert not (tmp_path / "artifacts").exists()
    finally:
        database.close()


def test_task_retains_full_output_and_recovers_interrupted_work(tmp_path: Path):
    output = "Full result. " * 100

    async def runner(_id: str, _prompt: str, _progress: Progress) -> str:
        return output

    async def finish_task() -> str:
        database = Database(tmp_path)
        storage = LocalStorage(tmp_path)
        completed: asyncio.Queue[str] = asyncio.Queue()

        def publish(task: TaskSnapshot) -> None:
            if task.status == "completed":
                completed.put_nowait(task.id)

        manager = TaskManager(runner, publish, database=database, storage=storage)
        try:
            task = manager.submit("Generate an artifact")
            assert await asyncio.wait_for(completed.get(), 2) == task.id
            with database.session() as session:
                session.add(TaskRecord(id="interrupted", prompt="Interrupted", status="running", progress=20))
                session.commit()
            return task.id
        finally:
            await manager.close()
            database.close()

    task_id = asyncio.run(finish_task())
    database = Database(tmp_path)
    storage = LocalStorage(tmp_path)
    try:
        manager = TaskManager(runner, lambda _: None, database=database)
        assert manager.get(task_id).result == output[:500]
        assert manager.get("interrupted").status == "failed"
        with database.session() as session:
            artifact = session.exec(select(FileRecord)).one()
            assert artifact.task_id == task_id
            assert artifact.generated
            assert storage.path_for(artifact).read_text() == output
    finally:
        database.close()


def test_generated_file_is_removed_if_database_commit_fails(tmp_path: Path):
    database = Database(tmp_path)
    storage = LocalStorage(tmp_path)
    try:
        with database.session() as session:
            session.add_all([
                TaskRecord(id="duplicate", prompt="A", status="queued", progress=0),
                TaskRecord(id="duplicate", prompt="B", status="queued", progress=0),
            ])
            with pytest.raises(IntegrityError):
                storage.save(session, "result.txt", b"Uncommitted output")
            assert session.exec(select(FileRecord)).first() is None
            assert list(storage.root.iterdir()) == []
    finally:
        database.close()


def test_surface_references_documents_and_generated_files_by_id(tmp_path: Path):
    database = Database(tmp_path)
    document = tmp_path / "notes.txt"
    document.write_text("User-owned data")
    try:
        with database.session() as session:
            attachment = register_document(session, document, "chat")
            artifact = LocalStorage(tmp_path).save(session, "results.csv", b"result", task_id="task")
            card = new_checklist(session, "chat", "Review", ["Read the notes"], [attachment.id, artifact.id])
            assert card.snapshot["files"] == [
                {"id": attachment.id, "name": "notes.txt"},
                {"id": artifact.id, "name": "results.csv"},
            ]
            with pytest.raises(KeyError):
                new_checklist(session, "another-chat", "Review", ["Read the notes"], [attachment.id])
    finally:
        database.close()


def test_chat_generates_downloadable_files(tmp_path: Path):
    documents = {
        "html": "<!doctype html><title>Café</title><p>Café</p>",
        "md": "# Café\n\nA short note.",
        "pdf": "Café\n\nA short note.",
    }

    def respond(messages: list[ModelMessage], _: AgentInfo) -> ModelResponse:
        request = messages[-1]
        assert isinstance(request, ModelRequest)
        if any(isinstance(part, ToolReturnPart) for part in request.parts):
            return ModelResponse(parts=[TextPart("Files ready.")])
        code = "\n".join(
            f"await create_file(name='Cafe', format={format!r}, content={content!r})"
            for format, content in documents.items()
        )
        return ModelResponse(parts=[ToolCallPart("run_code", {"code": code})])

    database = Database(tmp_path)
    storage = LocalStorage(tmp_path)
    try:
        chat = ChatAgent(lambda _: "task-id", database=database, storage=storage)
        response = asyncio.run(asyncio.wait_for(chat.reply_with_surface(
            "Create sample HTML, Markdown, and PDF files.",
            conversation="original-chat", model=None, submit=None, resolved_model=FunctionModel(respond),
        ), 10))
        assert response["message"] == "Files ready."
        assert [file["name"] for file in response["files"]] == ["Cafe.html", "Cafe.md", "Cafe.pdf"]
        for file, (format, content) in zip(response["files"], documents.items(), strict=True):
            data = (storage.root / file["id"]).read_bytes()
            if format == "pdf":
                assert data.startswith(b"%PDF-") and data.rstrip().endswith(b"%%EOF")
            else:
                assert data.decode("utf-8") == content
    finally:
        database.close()

    file_id = response["files"][0]["id"]
    requests = [
        ("chat.history", {"conversation": "original-chat"}),
        ("documents.generated", {"conversation": "original-chat", "file_id": file_id}),
        ("documents.generated", {"conversation": "other-chat", "file_id": file_id}),
    ]
    frames = BytesIO(b"".join(
        json.dumps({"jsonrpc": "2.0", "id": str(i), "method": method, "params": params}).encode() + b"\n"
        for i, (method, params) in enumerate(requests)
    ))
    sink = BytesIO()
    run(frames, sink, tmp_path)
    parsed = map(json.loads, sink.getvalue().splitlines())
    replies = {frame["id"]: frame for frame in parsed}
    assert replies["0"]["result"]["turns"][0]["files"] == response["files"]
    assert replies["1"]["result"] == {"message": "Cafe.html"}
    assert replies["2"]["error"]["code"] == -32006


def test_move_selected_turns_and_their_artifacts(tmp_path: Path) -> None:
    database = Database(tmp_path)
    chat = ChatAgent(lambda _: "unused", database=database)
    source, destination, final_destination = (str(uuid4()) for _ in range(3))
    first = {"message": "Keep this", "reply": "Keeping it"}
    with database.session() as session:
        document = FileRecord(id=str(uuid4()), name="notes.txt", path="/notes.txt", conversation_id=source)
        generated = FileRecord(id=str(uuid4()), name="report.pdf", path="report", conversation_id=source, generated=True)
        session.add_all([document, generated])
        session.flush()
        surface = new_checklist(session, source, "Review", ["Read notes"], [document.id])
        second = {
            "message": "Move this", "reply": "Moving it", "surface_id": surface.id,
            "files": [{"id": generated.id, "name": generated.name}],
        }
        session.add(surface)
        session.add(ConversationRecord(id=source, history="[]", turns=[first, second]))
        document_id, generated_id, surface_id = document.id, generated.id, surface.id
        session.commit()

    assert chat.move_turns(source, destination, 2, {1})
    assert chat.move_turns(source, destination, 2, {1})
    assert chat.transcript(source, 0, 10) == [first]
    assert [turn["message"] for turn in chat.transcript(destination, 0, 10)] == ["Move this"]
    with database.session() as session:
        source_record = session.get(ConversationRecord, source)
        assert source_record is not None
        assert ModelMessagesTypeAdapter.validate_json(source_record.history)[0].parts[0].content == "Keep this"
        assert session.get(FileRecord, generated_id).conversation_id == destination
        assert session.get(FileRecord, document_id).conversation_id == source
        moved_surface = session.get(SurfaceRecord, surface_id)
        assert moved_surface.conversation_id == destination
        copied_id = moved_surface.snapshot["files"][0]["id"]
        assert copied_id != document_id
        assert session.get(FileRecord, copied_id).conversation_id == destination

    assert chat.move_turns(source, final_destination, 1, {0})
    assert chat.transcript(source, 0, 10) == []
    assert chat.transcript(final_destination, 0, 10) == [first]
    with database.session() as session:
        assert session.get(ConversationRecord, source) is None
        assert session.get(FileRecord, document_id).conversation_id == final_destination
    database.close()
