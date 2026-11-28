"""Task scheduling with persistent snapshots."""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from functools import partial
from typing import Annotated, Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import update
from sqlmodel import select

from ..storage import Database, LocalStorage, TaskRecord

Prompt = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
TaskStatus = Literal["queued", "running", "completed", "failed", "cancelled"]
Progress = Callable[[int], None]
TaskRunner = Callable[[str, str, Progress], Awaitable[str]]
logger = logging.getLogger("backend")


class TaskSnapshot(BaseModel):
    model_config = ConfigDict(frozen=True)

    id: str
    prompt: Prompt
    status: TaskStatus = "queued"
    progress: int = Field(default=0, ge=0, le=100)
    result: str | None = None
    error: str | None = None


class TaskManager:
    def __init__(
        self,
        runner: TaskRunner,
        publish: Callable[[TaskSnapshot], None],
        concurrency: int = 3,
        *,
        database: Database | None = None,
        storage: LocalStorage | None = None,
    ) -> None:
        if concurrency < 1:
            raise ValueError("Task concurrency must be positive")
        self._runner = runner
        self._publish = publish
        self._concurrency = concurrency
        self._database = database or Database()
        self._storage = storage
        with self._database.session() as session:
            session.exec(
                update(TaskRecord)
                .where(TaskRecord.status.in_(("queued", "running")))
                .values(status="failed", error="The backend stopped before the task finished.")
            )
            session.commit()
        self._queued: dict[str, TaskRunner] = {}
        self._running: dict[str, asyncio.Task[None]] = {}
        self._closed = False

    def submit(self, prompt: str, *, runner: TaskRunner | None = None) -> TaskSnapshot:
        return self.submit_many([prompt], runner=runner)[0]

    def submit_many(self, prompts: list[str], *, runner: TaskRunner | None = None) -> list[TaskSnapshot]:
        if self._closed:
            raise RuntimeError("Task manager is closed")
        tasks = [TaskSnapshot(id=str(uuid4()), prompt=prompt) for prompt in prompts]
        with self._database.session() as session:
            session.add_all(TaskRecord(**task.model_dump()) for task in tasks)
            session.commit()
        for task in tasks:
            self._queued[task.id] = runner if runner is not None else self._runner
        for task in tasks:
            self._publish(task)
        self._schedule()
        return tasks

    def get(self, task_id: str) -> TaskSnapshot:
        with self._database.session() as session:
            record = session.exec(select(TaskRecord).where(TaskRecord.id == task_id)).one_or_none()
            if record is None:
                raise KeyError(task_id)
            return TaskSnapshot.model_validate(record, from_attributes=True)

    def list(self, offset: int, limit: int) -> list[TaskSnapshot]:
        with self._database.session() as session:
            records = session.exec(select(TaskRecord).order_by(TaskRecord.sequence).offset(offset).limit(limit))
            return [TaskSnapshot.model_validate(record, from_attributes=True) for record in records]

    def cancel(self, task_id: str) -> TaskSnapshot:
        task = self.get(task_id)
        if task.status in ("queued", "running"):
            self._update(task_id, status="cancelled")
            self._queued.pop(task_id, None)
            if job := self._running.get(task_id):
                job.cancel()
        return self.get(task_id)

    async def close(self) -> None:
        self._closed = True
        for task_id in [*self._queued, *self._running]:
            self.cancel(task_id)
        await asyncio.gather(*self._running.values(), return_exceptions=True)

    def _update(self, task_id: str, *, output: str | None = None, **changes: object) -> None:
        with self._database.session() as session:
            record = session.exec(select(TaskRecord).where(TaskRecord.id == task_id)).one()
            record.sqlmodel_update(changes)
            snapshot = TaskSnapshot.model_validate(record, from_attributes=True)
            if output is not None and self._storage is not None:
                self._storage.save(session, "result.txt", output.encode(), task_id=task_id)
            else:
                session.commit()
        self._publish(snapshot)

    def _schedule(self) -> None:
        while not self._closed and self._queued and len(self._running) < self._concurrency:
            task_id = next(iter(self._queued))
            runner = self._queued.pop(task_id)
            job = asyncio.create_task(self._execute(task_id, runner))
            self._running[task_id] = job
            job.add_done_callback(partial(self._finished, task_id))

    def _finished(self, task_id: str, _job: asyncio.Task[None]) -> None:
        del self._running[task_id]
        self._schedule()

    async def _execute(self, task_id: str, runner: TaskRunner) -> None:
        def progress(value: int) -> None:
            task = self.get(task_id)
            if task.status == "running" and task.progress < value < 100:
                self._update(task_id, progress=value)

        try:
            self._update(task_id, status="running")
            result = await runner(task_id, self.get(task_id).prompt, progress)
            if self.get(task_id).status == "running":
                self._update(task_id, status="completed", progress=100, result=result[:500], output=result)
        except asyncio.CancelledError:
            if self.get(task_id).status == "running":
                self._update(task_id, status="cancelled")
            raise
        except Exception:
            logger.exception("task_failed")
            if self.get(task_id).status in ("queued", "running"):
                self._update(task_id, status="failed", error="The task could not finish.")
