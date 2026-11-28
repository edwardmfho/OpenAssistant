"""Serve newline-delimited JSON-RPC on stdin and stdout."""

import asyncio
import json
import logging
import os
import sys
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from stat import S_ISREG
from typing import Annotated, BinaryIO, Literal

from ag_ui.core import (
    BaseEvent, CustomEvent, EventType, RunAgentInput, RunErrorEvent,
    RunFinishedCancelledOutcome, RunFinishedEvent, RunStartedEvent, TextMessageEndEvent, ToolCallEndEvent,
)
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError
from pydantic_ai.exceptions import ModelHTTPError, UserError
from pydantic_ai.providers.openai_chatgpt import CredentialsPersistenceError, CredentialsRefreshError
from sqlmodel import select

from .agents.chat import ChatAgent
from .agents.feed import FeedAgent, FeedGenerationError
from .agents.chat.extensions import ChatExtensions, ChatExtensionsError
from .agents.chat.protocol import ChatRun, FormAction
from .services.credentials import CredentialBridge
from .services.chatgpt import ChatGPTConnection, ChatGPTPlanUnavailable
from .services.google_workspace import GoogleWorkspace, WorkspaceError
from .services.greeting import hello_world
from .services.surfaces import FileId, StateDelta, save_delta
from .services.tasks import Progress, Prompt, TaskManager, TaskSnapshot
from .storage import Database, FileRecord, LocalStorage, register_document

MAX_FRAME = 1_048_576
TASK_PAGE_SIZE = 2  # Keep full snapshots within a single transport frame.
logger = logging.getLogger("backend")


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry = {
            "timestamp": datetime.now(UTC).isoformat(),
            "level": record.levelname.lower(),
            "event": record.getMessage(),
        }
        if record.exc_info:
            entry["exception"] = self.formatException(record.exc_info)
        return json.dumps(entry)


class Request(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    jsonrpc: Literal["2.0"]
    id: str = Field(min_length=1, max_length=64)
    method: str
    params: dict = Field(default_factory=dict)


def error(request_id: str | None, code: int, message: str) -> dict:
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


ModelId = Annotated[str, StringConstraints(max_length=256, pattern=r"^(test|[a-z0-9_/-]+:[^\s]+)$")]


RunId = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$")]


class RunTarget(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    conversation: RunId
    run_id: RunId


class RunAction(RunTarget):
    action: FormAction


class ChatOptions(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    chat_model: ModelId | None = None
    task_model: ModelId | None = None
    extensions: ChatExtensions | None = None


class MessageParams(ChatOptions):
    message: Prompt
    conversation: str = Field(default="", max_length=64)


class PersonaParams(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    persona: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]


class AgentRunParams(ChatOptions):
    input: RunAgentInput

    def chat_params(self) -> MessageParams:
        data = self.input
        RunTarget(conversation=data.thread_id, run_id=data.run_id)
        if (
            data.protocol_version != "1.0" or data.state != {} or data.tools or data.context
            or data.forwarded_props or data.parent_run_id is not None or data.resume is not None
            or len(data.messages) != 1 or data.messages[0].role != "user"
            or data.messages[0].id != data.run_id or data.messages[0].metadata is not None
        ):
            raise ValueError("Only a single user message is accepted for a local run.")
        return MessageParams(
            conversation=data.thread_id, message=data.messages[0].content,
            chat_model=self.chat_model, task_model=self.task_model, extensions=self.extensions,
        )


class FeedParams(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    workspace: RunId | Literal["default"]
    conversation: RunId | None = None
    model: ModelId | None = None


class ChatHistoryParams(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    conversation: str = Field(min_length=1, max_length=64)
    offset: int = Field(default=0, ge=0)


class MoveTurnsParams(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    source: RunId
    destination: RunId
    count: int = Field(gt=0)
    selected: list[int] = Field(min_length=1)


class SurfaceParams(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    conversation: str = Field(min_length=1, max_length=64)
    surface_id: str = Field(min_length=1, max_length=64)
    event: StateDelta


class DocumentParams(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    conversation: str = Field(min_length=1, max_length=64)
    path: str = Field(min_length=1)


class GeneratedFileParams(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    conversation: str = Field(min_length=1, max_length=64)
    file_id: FileId


class TaskParams(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    task_id: str = Field(min_length=1, max_length=64)


class ListParams(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    offset: int = Field(default=0, ge=0)


def parse(frame: bytes) -> Request | dict:
    try:
        raw = json.loads(frame.decode("utf-8"))
    except (ValueError, RecursionError):
        return error(None, -32700, "Parse error")

    try:
        request = Request.model_validate(raw)
    except ValidationError:
        return error(None, -32600, "Invalid request")

    return request


async def dispatch(
    request: Request, chat: ChatAgent, tasks: TaskManager, database: Database | None = None,
    preview: Callable[[dict], None] | None = None,
    chatgpt: ChatGPTConnection | None = None,
    stream_text: Callable[[str | None], None] | None = None,
    run: ChatRun | None = None,
    feed: FeedAgent | None = None,
) -> dict:
    try:
        match request.method:
            case "hello_world":
                if request.params:
                    return error(request.id, -32602, "Invalid params")
                result = {"message": hello_world()}
            case "memory.save_persona":
                params = PersonaParams.model_validate(request.params)
                await chat.save_persona(params.persona)
                result = True
            case "chatgpt.status" | "chatgpt.start" | "chatgpt.cancel" | "chatgpt.disconnect" if chatgpt is not None:
                if request.params:
                    return error(request.id, -32602, "Invalid params")
                if request.method == "chatgpt.start":
                    result = await chatgpt.start()
                else:
                    if request.method == "chatgpt.cancel":
                        chatgpt.cancel()
                    elif request.method == "chatgpt.disconnect":
                        chatgpt.disconnect()
                    result = await chatgpt.status()
            case "google.start" | "google.status" | "google.cancel" | "google.disconnect" if chat.google is not None:
                google = chat.google
                if request.method == "google.start":
                    path = request.params.get("client_file")
                    if set(request.params) != {"client_file"} or not isinstance(path, str) or not 1 <= len(path) <= 4096:
                        return error(request.id, -32602, "Invalid params")
                    result = await google.start(path)
                else:
                    if request.params:
                        return error(request.id, -32602, "Invalid params")
                    if request.method == "google.cancel":
                        google.cancel()
                    elif request.method == "google.disconnect":
                        await google.disconnect()
                    result = google.status()
            case "chat.send" | "chat.run":
                params = (AgentRunParams.model_validate(request.params).chat_params()
                          if run else MessageParams.model_validate(request.params))

                async def runner(task_id: str, prompt: str, progress: Progress) -> str:
                    task_model = await chatgpt.model(params.task_model) if chatgpt else None
                    return await chat.run_task(task_id, prompt, progress, model=task_model or params.task_model)

                def submit(prompt: str) -> str:
                    return tasks.submit(prompt, runner=runner).id

                def submit_many(prompts: list[str]) -> list[str]:
                    return [task.id for task in tasks.submit_many(prompts, runner=runner)]

                async with asyncio.timeout(180 if run is not None else 45):
                    chat_model = await chatgpt.model(params.chat_model) if chatgpt else None
                    result = await chat.reply_with_surface(
                        params.message,
                        conversation=params.conversation,
                        model=params.chat_model,
                        resolved_model=chat_model,
                        extensions=params.extensions,
                        submit=submit,
                        submit_many=submit_many,
                        preview=preview,
                        stream_text=stream_text,
                        run=run,
                    )
            case "feed.refresh" if feed is not None:
                params = FeedParams.model_validate(request.params)
                async with asyncio.timeout(90):
                    edition = await feed.refresh(
                        params.workspace, params.conversation, params.model or "",
                        chatgpt.model if chatgpt else None,
                    )
                result = edition.model_dump()
            case "chat.history":
                params = ChatHistoryParams.model_validate(request.params)
                # A single turn stays within the frame limit even with JSON escaping.
                turns = chat.transcript(params.conversation, params.offset, 2)
                result = {
                    "turns": turns[:1],
                    "next_offset": params.offset + 1 if len(turns) > 1 else None,
                }
            case "chat.move":
                params = MoveTurnsParams.model_validate(request.params)
                try:
                    result = chat.move_turns(params.source, params.destination, params.count, set(params.selected))
                except ValueError:
                    result = False
            case "surfaces.update" if database is not None:
                params = SurfaceParams.model_validate(request.params)
                with database.session() as session:
                    try:
                        result = save_delta(session, params.conversation, params.surface_id, params.event)
                    except KeyError:
                        return error(request.id, -32006, "UI card not found")
                    except ValueError:
                        return error(request.id, -32602, "Invalid checklist change")
            case "documents.list" if database is not None:
                params = ChatHistoryParams.model_validate(request.params)
                with database.session() as session:
                    statement = select(FileRecord).where(
                        FileRecord.conversation_id == params.conversation, FileRecord.generated.is_(False),
                    ).order_by(FileRecord.id).offset(params.offset).limit(6)
                    page = session.exec(statement).all()
                    result = {
                        "names": [file.name[:255] for file in page[:5]],
                        "next_offset": params.offset + 5 if len(page) > 5 else None,
                    }
            case "documents.add" if database is not None:
                params = DocumentParams.model_validate(request.params)
                with database.session() as session:
                    try:
                        document = register_document(session, Path(params.path), params.conversation)
                    except (ValueError, OSError):
                        return error(request.id, -32602, "Select an existing local file.")
                    result = {"message": document.name}
                    session.commit()
            case "documents.generated" if database is not None:
                params = GeneratedFileParams.model_validate(request.params)
                with database.session() as session:
                    file = session.get(FileRecord, params.file_id)
                    if file is None or not file.generated or file.conversation_id != params.conversation:
                        return error(request.id, -32006, "Generated file not found")
                    result = {"message": file.name}
            case "tasks.list":
                params = ListParams.model_validate(request.params)
                page = tasks.list(params.offset, TASK_PAGE_SIZE + 1)
                result = {
                    "tasks": [task.model_dump() for task in page[:TASK_PAGE_SIZE]],
                    "next_offset": params.offset + TASK_PAGE_SIZE if len(page) > TASK_PAGE_SIZE else None,
                }
            case "tasks.get" | "tasks.cancel":
                params = TaskParams.model_validate(request.params)
                operation = tasks.get if request.method == "tasks.get" else tasks.cancel
                try:
                    result = operation(params.task_id).model_dump()
                except KeyError:
                    return error(request.id, -32001, "Task not found")
            case _:
                return error(request.id, -32601, "Method not found")
    except ValidationError:
        return error(request.id, -32602, "Invalid params")
    except TimeoutError:
        return error(request.id, -32002, "Feed request timed out" if request.method == "feed.refresh" else "Chat request timed out")
    except (ChatGPTPlanUnavailable, WorkspaceError, FeedGenerationError, ChatExtensionsError) as exc:
        return error(request.id, -32004, str(exc))
    except CredentialsRefreshError:
        return error(request.id, -32004, "Sign in again in Agent & models to reconnect your model provider.")
    except CredentialsPersistenceError:
        return error(request.id, -32004, "The refreshed model credentials could not be saved on this device.")
    except (UserError, ImportError):
        return error(request.id, -32004, "Check the model ID and provider credentials in your setup.")
    except ModelHTTPError as exc:
        return error(request.id, -32005, f"The model provider rejected the request (HTTP {exc.status_code}).")
    except Exception:
        logger.exception("request_failed")
        if request.method == "feed.refresh":
            return error(request.id, -32603, "Could not generate the daily feed.")
        return error(request.id, -32603, "Internal error")
    return {"jsonrpc": "2.0", "id": request.id, "result": result}


@asynccontextmanager
async def frame_reader(source: BinaryIO) -> AsyncIterator[Callable[[], Awaitable[bytes]]]:
    try:
        fd = source.fileno()
    except OSError:
        fd = None

    if fd is None or S_ISREG(os.fstat(fd).st_mode):
        async def read() -> bytes:
            await asyncio.sleep(0)
            return source.readline(MAX_FRAME + 1)
        yield read
    elif sys.platform == "win32":
        # Windows event loops cannot register the inherited stdin handle as a read pipe.
        async def read_thread() -> bytes:
            return await asyncio.to_thread(source.readline, MAX_FRAME + 1)
        yield read_thread
    else:
        reader = asyncio.StreamReader(limit=MAX_FRAME)
        transport, _ = await asyncio.get_running_loop().connect_read_pipe(
            lambda: asyncio.StreamReaderProtocol(reader), source,
        )
        try:
            yield reader.readline
        finally:
            transport.close()


async def run_async(
    source: BinaryIO, sink: BinaryIO, database: Database, storage: LocalStorage | None,
    chatgpt: ChatGPTConnection | None = None,
) -> None:
    def write(message: dict, *, bounded: bool = False) -> None:
        # Each write happens on the event loop, so replies and events cannot interleave.
        frame = json.dumps(message, ensure_ascii=False, allow_nan=False).encode("utf-8", errors="backslashreplace")
        if bounded and len(frame) >= MAX_FRAME:
            raise ValueError("AG-UI event exceeded the local frame limit.")
        sink.write(frame + b"\n")
        sink.flush()

    def publish(task: TaskSnapshot) -> None:
        write({"jsonrpc": "2.0", "method": "tasks.updated", "params": task.model_dump()})

    google = GoogleWorkspace(database.path.parent) if database.path is not None else None
    credentials = CredentialBridge(write)
    chat = ChatAgent(
        lambda prompt: tasks.submit(prompt).id, database=database, google=google, storage=storage,
        credentials=credentials,
    )
    tasks = TaskManager(
        chat.run_task, publish, int(os.environ.get("OPENASSISTANT_TASK_CONCURRENCY", "3")),
        database=database, storage=storage,
    )
    feed = FeedAgent(database)
    requests: set[asyncio.Task[None]] = set()

    active: dict[str, tuple[ChatRun, asyncio.Task[None]]] = {}

    def new_run(request: Request, run_input: RunAgentInput) -> ChatRun:
        open_messages: set[str] = set()
        open_tool_calls: set[str] = set()

        def emit(event: BaseEvent) -> None:
            # Forward displayable text while keeping reasoning metadata and tool payloads local.
            if event.type not in {
                EventType.RUN_STARTED, EventType.RUN_FINISHED, EventType.RUN_ERROR,
                EventType.TEXT_MESSAGE_START, EventType.TEXT_MESSAGE_CONTENT, EventType.TEXT_MESSAGE_END,
                EventType.REASONING_MESSAGE_CONTENT,
                EventType.TOOL_CALL_START, EventType.TOOL_CALL_END, EventType.TOOL_CALL_RESULT,
                EventType.STATE_SNAPSHOT, EventType.CUSTOM,
            }:
                return
            payload = event.model_dump(
                mode="json", by_alias=True, exclude_none=True, exclude={"raw_event", "metadata"},
            )
            if event.type in (EventType.RUN_FINISHED, EventType.RUN_ERROR):
                # Cancellation can interrupt the adapter between start and end events.
                for message_id in tuple(open_messages):
                    emit(TextMessageEndEvent(message_id=message_id))
                for tool_call_id in tuple(open_tool_calls):
                    emit(ToolCallEndEvent(tool_call_id=tool_call_id))
            if event.type == EventType.TOOL_CALL_RESULT:
                payload["content"] = ""
            if event.type in (EventType.TEXT_MESSAGE_CONTENT, EventType.REASONING_MESSAGE_CONTENT):
                # A provider may deliver an entire response in a single delta.
                delta = payload["delta"]
                for offset in range(0, len(delta), 1000):
                    write_event({**payload, "delta": delta[offset:offset + 1000]})
            else:
                write_event(payload)
                match event.type:
                    case EventType.TEXT_MESSAGE_START:
                        open_messages.add(payload["messageId"])
                    case EventType.TEXT_MESSAGE_END:
                        open_messages.discard(payload["messageId"])
                    case EventType.TOOL_CALL_START:
                        open_tool_calls.add(payload["toolCallId"])
                    case EventType.TOOL_CALL_END:
                        open_tool_calls.discard(payload["toolCallId"])

        def write_event(payload: dict) -> None:
            write(
                {"jsonrpc": "2.0", "method": "chat.event", "params": {"id": request.id, "event": payload}},
                bounded=True,
            )

        return ChatRun(run_input, emit)

    async def respond(request: Request, run: ChatRun | None = None) -> None:
        def preview(surface: dict) -> None:
            if run is not None:
                run.emit(CustomEvent(name="openassistant.checklist", value=surface))
                return
            write({"jsonrpc": "2.0", "method": "chat.surface", "params": {"id": request.id, "surface": surface}})

        def stream_text(text: str | None) -> None:
            write({"jsonrpc": "2.0", "method": "chat.text", "params": {"id": request.id, "text": text}})

        if run is not None:
            run.emit(RunStartedEvent(thread_id=run.conversation, run_id=run.run_id, protocol_version="1.0"))
            run.state("queued")
        try:
            reply = await dispatch(
                request, chat, tasks, database, preview, chatgpt, None if run else stream_text, run, feed,
            )
        except asyncio.CancelledError:
            if run is None or closing:
                raise
            run.state("cancelled")
            run.emit(RunFinishedEvent(
                thread_id=run.conversation, run_id=run.run_id, outcome=RunFinishedCancelledOutcome(),
            ))
            reply = {"jsonrpc": "2.0", "id": request.id, "result": {"message": "Run cancelled.", "cancelled": True}}
        else:
            if run is not None:
                if "error" in reply:
                    run.state("failed")
                    run.emit(RunErrorEvent(message=reply["error"]["message"], code=str(reply["error"]["code"])))
                else:
                    run.state("completed")
                    run.emit(RunFinishedEvent(thread_id=run.conversation, run_id=run.run_id))
        write(reply)

    def control(request: Request) -> None:
        try:
            params = (RunAction if request.method == "chat.action" else RunTarget).model_validate(request.params)
            run, job = active[params.run_id]
            if run.conversation != params.conversation or job.done() or job.cancelling():
                raise KeyError(params.run_id)
            if isinstance(params, RunAction):
                run.submit(params.action)
            else:
                job.cancel()
        except KeyError:
            write(error(request.id, -32006, "Active run not found"))
        except (ValidationError, ValueError):
            write(error(request.id, -32602, "Invalid form submission or run target"))
        else:
            write({"jsonrpc": "2.0", "id": request.id, "result": True})

    closing = False

    async with chat.agent, feed.agent, frame_reader(source) as read_frame:
        try:
            while frame := await read_frame():
                if len(frame) > MAX_FRAME or not frame.endswith(b"\n"):
                    logger.warning("invalid_frame")
                    return
                request = parse(frame)
                if isinstance(request, dict):
                    write(request)
                elif request.method == "vault.result":
                    credentials.resolve(request.id, request.params.get("password"))
                elif request.method in ("chat.cancel", "chat.action"):
                    control(request)
                elif request.method in ("chat.send", "chat.run", "feed.refresh"):
                    if len(requests) >= 16:
                        write(error(request.id, -32003, "Backend is busy" if request.method == "feed.refresh" else "Chat is busy"))
                        continue
                    run = None
                    if request.method == "chat.run":
                        try:
                            params = AgentRunParams.model_validate(request.params)
                            params.chat_params()
                            if params.input.run_id in active:
                                raise ValueError("Duplicate active run ID.")
                        except (ValidationError, ValueError):
                            write(error(request.id, -32602, "Invalid run input or duplicate active run ID"))
                            continue
                        run = new_run(request, params.input)
                    job = asyncio.create_task(respond(request, run))
                    if run is not None:
                        active[run.run_id] = (run, job)
                        job.add_done_callback(lambda _, run_id=run.run_id: active.pop(run_id, None))
                    requests.add(job)
                    job.add_done_callback(requests.discard)
                    # Start the handler before another buffered frame can cancel it.
                    await asyncio.sleep(0)
                else:
                    await respond(request)
        except ValueError:
            logger.warning("invalid_frame")
        finally:
            closing = True
            for job in requests:
                job.cancel()
            await asyncio.gather(*requests, return_exceptions=True)
            if chatgpt:
                chatgpt.cancel()
            if google:
                google.cancel()
            await tasks.close()
            await credentials.close()


def run(source: BinaryIO, sink: BinaryIO, directory: Path | None = None) -> None:
    database = Database(directory)
    try:
        storage = LocalStorage(directory) if directory else None
        chatgpt = ChatGPTConnection(directory) if directory else None
        asyncio.run(run_async(source, sink, database, storage, chatgpt))
    finally:
        database.close()


def serve() -> None:
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(JsonFormatter())
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)

    logger.info("started")
    try:
        directory = os.environ.get("OPENASSISTANT_DATA_DIR")
        run(sys.stdin.buffer, sys.stdout.buffer, Path(directory) if directory else None)
    finally:
        logger.info("stopped")
