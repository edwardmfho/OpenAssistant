"""SQLite records and app-managed files."""

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from sqlalchemy import JSON, URL, Column
from sqlmodel import Field, Session, SQLModel, create_engine


class ConversationRecord(SQLModel, table=True):
    __tablename__ = "conversations"

    id: str = Field(primary_key=True)
    model: str | None = None
    history: str
    turns: list[dict[str, str | list[dict[str, str]]]] = Field(sa_column=Column(JSON, nullable=False))


class FeedEditionRecord(SQLModel, table=True):
    __tablename__ = "feed_editions"

    workspace_id: str = Field(primary_key=True)
    generated_at: float
    items: list[dict[str, str]] = Field(sa_column=Column(JSON, nullable=False))


class SurfaceRecord(SQLModel, table=True):
    __tablename__ = "ui_surfaces"

    id: str = Field(primary_key=True)
    conversation_id: str = Field(index=True)
    version: int
    snapshot: dict = Field(sa_column=Column(JSON, nullable=False))


class TaskRecord(SQLModel, table=True):
    __tablename__ = "tasks"

    sequence: int | None = Field(default=None, primary_key=True)
    id: str = Field(unique=True)
    prompt: str
    status: str
    progress: int
    result: str | None = None
    error: str | None = None


class FileRecord(SQLModel, table=True):
    __tablename__ = "files"

    id: str = Field(primary_key=True)
    name: str
    path: str
    conversation_id: str | None = Field(default=None, index=True)
    task_id: str | None = Field(default=None, index=True)
    generated: bool = False


class Database:
    def __init__(self, directory: Path | None = None) -> None:
        if directory is not None:
            directory.mkdir(parents=True, exist_ok=True)
        self.path = directory / "openassistant.sqlite3" if directory is not None else None
        url = URL.create("sqlite", database=str(self.path) if self.path is not None else ":memory:")
        self.engine = create_engine(url)
        SQLModel.metadata.create_all(self.engine)

    def session(self) -> Session:
        return Session(self.engine)

    def close(self) -> None:
        self.engine.dispose()


class LocalStorage:
    def __init__(self, directory: Path) -> None:
        self.root = directory / "artifacts"

    def save(
        self, session: Session, name: str, content: bytes, *, task_id: str | None = None,
    ) -> FileRecord:
        """Save a generated file and commit its metadata with the pending database changes."""
        with self.stage(session, str(uuid4()), name, content, task_id=task_id) as record:
            session.commit()
        return record

    @contextmanager
    def stage(
        self, session: Session, file_id: str, name: str, content: bytes, *,
        task_id: str | None = None, conversation_id: str | None = None,
    ) -> Iterator[FileRecord]:
        """Write the file and add its metadata to the caller's transaction."""
        self.root.mkdir(parents=True, exist_ok=True)
        path = self.root / file_id
        destination = path.open("xb")
        try:
            with destination:
                destination.write(content)
            record = FileRecord(
                id=file_id, name=name, path=file_id, task_id=task_id,
                conversation_id=conversation_id, generated=True,
            )
            session.add(record)
            yield record
        except BaseException:
            session.rollback()
            path.unlink(missing_ok=True)
            raise

    def path_for(self, file: FileRecord) -> Path:
        return self.root / file.path if file.generated else Path(file.path)


def register_document(session: Session, path: Path, conversation_id: str) -> FileRecord:
    if not path.is_absolute() or not path.is_file():
        raise ValueError("Select an existing local file.")
    record = FileRecord(
        id=str(uuid4()), name=path.name, path=str(path.resolve(strict=True)), conversation_id=conversation_id
    )
    session.add(record)
    return record
