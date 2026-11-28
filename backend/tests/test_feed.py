import asyncio
import json
from datetime import UTC, datetime, timedelta, tzinfo
from pathlib import Path

import pytest
from pydantic_ai.messages import ModelMessage, ModelRequest, ModelResponse, ToolCallPart, UserPromptPart
from pydantic_ai.models.function import AgentInfo, FunctionModel

from local_backend.agents import feed
from local_backend.services.search import SearchResponse
from local_backend.storage import ConversationRecord, Database, FeedEditionRecord


@pytest.mark.parametrize("hours_ago,uses_previous_item", [(23, True), (24, True), (25, False)])
def test_daily_feed_uses_main_chat_and_rolling_history(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, hours_ago: int, uses_previous_item: bool,
) -> None:
    local_now = datetime(2026, 11, 23, 12).astimezone().astimezone(UTC)
    previous = {
        "topic": "Premier League", "title": "Old result", "summary": "Yesterday's result.",
        "url": "https://example.com/old",
    }
    latest = {
        "topic": "Premier League", "title": "New result", "summary": "Today's result.",
        "url": "https://example.com/new",
    }

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz: tzinfo | None = None) -> datetime:
            return local_now.astimezone(tz)

    async def search(query: str) -> SearchResponse:
        assert query == "Premier League results"
        return {
            "results": [{"title": latest["title"], "snippet": latest["summary"], "url": latest["url"]}],
            "error": None,
        }

    prompts = []

    async def respond(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        last = messages[-1]
        assert isinstance(last, ModelRequest)
        if prompt := next((part for part in last.parts if isinstance(part, UserPromptPart)), None):
            prompts.append(json.loads(prompt.content))
            return ModelResponse(parts=[ToolCallPart("search_public_updates", {"query": "Premier League results"})])
        return ModelResponse(parts=[ToolCallPart(info.output_tools[0].name, {"items": [latest, latest]})])

    monkeypatch.setattr(feed, "datetime", FixedDateTime)
    monkeypatch.setattr(feed, "web_search", search)
    database = Database(tmp_path)
    with database.session() as session:
        session.add(ConversationRecord(
            id="main-chat", history="[]", turns=[{"message": "Follow the Premier League", "reply": "Sure."}],
        ))
        session.add(FeedEditionRecord(
            workspace_id="default", generated_at=(local_now - timedelta(hours=hours_ago)).timestamp(),
            items=[previous],
        ))
        session.commit()

    async def refresh() -> feed.FeedSnapshot:
        agent = feed.FeedAgent(database)
        with agent.agent.override(model=FunctionModel(respond)):
            return await asyncio.wait_for(agent.refresh("default", "main-chat", "example:model"), 5)

    edition = asyncio.run(refresh())

    # A second refresh, even after opening a new database connection, serves the same edition.
    database.close()
    reopened = Database(tmp_path)
    try:
        assert asyncio.run(feed.FeedAgent(reopened).refresh("default", "main-chat", "example:model")) == edition
        assert asyncio.run(feed.FeedAgent(reopened).refresh("other", None, "example:model")).status == "no_chat"
        assert asyncio.run(feed.FeedAgent(reopened).refresh("other", "main-chat", "")).status == "offline"
    finally:
        reopened.close()

    assert [item.model_dump() for item in edition.items] == [latest]
    assert len(prompts) == 1
    assert prompts[0]["recent_main_chat_messages"] == ["Follow the Premier League"]
    assert prompts[0]["earlier_feed_items"] == ([previous] if uses_previous_item else [])
