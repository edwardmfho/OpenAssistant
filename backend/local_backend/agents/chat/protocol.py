"""AG-UI runs and the bounded A2UI catalog exposed by chat."""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated, Literal

from ag_ui.core import BaseEvent, CustomEvent, RunAgentInput, StateSnapshotEvent
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

CATALOG_ID = "https://openassistant.local/a2ui/chat/v1"
A2UI_EVENT = "openassistant.a2ui"
Answer = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class FormAction(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    surface_id: str = Field(alias="surfaceId")
    source_component_id: str = Field(alias="sourceComponentId")
    name: str
    context: dict[str, Answer]


@dataclass
class ChatRun:
    input: RunAgentInput
    emit: Callable[[BaseEvent], None]
    answer: asyncio.Future[str] | None = None
    form_shown: bool = False

    @property
    def run_id(self) -> str:
        return self.input.run_id

    @property
    def conversation(self) -> str:
        return self.input.thread_id

    def state(self, phase: Literal["queued", "running", "awaiting_input", "completed", "failed", "cancelled"]) -> None:
        self.emit(StateSnapshotEvent(snapshot={"phase": phase}))

    def submit(self, action: FormAction) -> None:
        if (
            action.surface_id != self.run_id or action.source_component_id != "submit"
            or action.name != "submitAnswer" or action.context.keys() != {"answer"}
            or self.answer is None or self.answer.done()
        ):
            raise ValueError("This form is no longer accepting submissions.")
        self.answer.set_result(action.context["answer"])

    async def ask(self, title: str, label: str, rows: list[tuple[str, str]]) -> str:
        surface_id = self.run_id
        path = {"@path": "/answer"}
        components = [
            {"id": "root", "component": "Card", "title": title,
             "children": ["details", "answer", "submit"]},
            {"id": "details", "component": "Table", "rows": [
                {"label": key, "value": value} for key, value in rows
            ]},
            {"id": "answer", "component": "TextField", "label": label, "value": path},
            {"id": "submit", "component": "Button", "label": "Submit",
             "action": {"event": {"name": "submitAnswer", "context": {"answer": path}}}},
        ]
        self.form_shown = True
        self.answer = asyncio.get_running_loop().create_future()
        self.emit(CustomEvent(name=A2UI_EVENT, value=[
            {"version": "1.0", "createSurface": {"surfaceId": surface_id, "catalogId": CATALOG_ID}},
            {"version": "1.0", "updateComponents": {"surfaceId": surface_id, "components": components}},
            {"version": "1.0", "updateDataModel": {"surfaceId": surface_id, "path": "/answer", "value": ""}},
        ]))
        self.state("awaiting_input")
        try:
            return await self.answer
        finally:
            self.answer = None
