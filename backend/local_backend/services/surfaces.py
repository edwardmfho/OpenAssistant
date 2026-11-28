"""Versioned checklist surfaces exchanged through AG-UI state events."""

from typing import Annotated, Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlmodel import Session, select

from ..storage import FileRecord, SurfaceRecord

Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
FileId = Annotated[str, StringConstraints(pattern=r"^[0-9a-f-]{36}$")]
FileIds = Annotated[list[FileId], Field(max_length=2)]
ItemLabels = Annotated[list[Label], Field(min_length=1, max_length=8)]


class ChecklistItem(BaseModel):
    label: Label
    checked: bool = False


class FileReference(BaseModel):
    id: str
    name: str


class Checklist(BaseModel):
    kind: Literal["checklist"] = "checklist"
    title: Label
    items: list[ChecklistItem] = Field(min_length=1, max_length=8)
    files: list[FileReference] = Field(default_factory=list, max_length=2)


class ReplaceCheckbox(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    op: Literal["replace"]
    path: Annotated[str, StringConstraints(pattern=r"^/items/[0-7]/checked$")]
    value: bool


class StateDelta(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    type: Literal["STATE_DELTA"]
    delta: list[ReplaceCheckbox] = Field(min_length=1, max_length=8)


def list_surface_files(
    session: Session, conversation: str, task_id: str | None, *, offset: int = 0,
) -> list[FileReference]:
    statement = select(FileRecord)
    if task_id is None:
        statement = statement.where(FileRecord.conversation_id == conversation, FileRecord.generated.is_(False))
    else:
        statement = statement.where(FileRecord.task_id == task_id, FileRecord.generated.is_(True))
    return [
        FileReference(id=file.id, name=file.name[:60])
        for file in session.exec(statement.order_by(FileRecord.id).offset(offset).limit(20))
    ]


def new_checklist(
    session: Session, conversation: str, title: str, labels: list[str], file_ids: list[str]
) -> SurfaceRecord:
    files = []
    for file_id in dict.fromkeys(file_ids):
        file = session.get(FileRecord, file_id)
        if file is None or (
            file.conversation_id != conversation and (not file.generated or file.conversation_id is not None)
        ):
            raise KeyError(file_id)
        files.append(FileReference(id=file.id, name=file.name[:60]))
    checklist = Checklist(title=title, items=[ChecklistItem(label=label) for label in labels], files=files)
    return SurfaceRecord(id=str(uuid4()), conversation_id=conversation, version=1, snapshot=checklist.model_dump())


def snapshot_event(surface: SurfaceRecord) -> dict:
    return {
        "id": surface.id,
        "version": surface.version,
        "event": {"type": "STATE_SNAPSHOT", "snapshot": surface.snapshot},
    }


def save_delta(session: Session, conversation: str, surface_id: str, event: StateDelta) -> dict:
    surface = session.get(SurfaceRecord, surface_id)
    if surface is None or surface.conversation_id != conversation:
        raise KeyError(surface_id)
    checklist = Checklist.model_validate(surface.snapshot)
    for change in event.delta:
        index = int(change.path.split("/")[2])
        if index >= len(checklist.items):
            raise ValueError("Checklist item does not exist.")
        checklist.items[index].checked = change.value
    surface.snapshot = checklist.model_dump()
    result = snapshot_event(surface)
    session.commit()
    return result
