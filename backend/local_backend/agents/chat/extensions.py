"""User-configured MCP servers and Agent Skills for chat runs."""

import os
from pathlib import Path
from typing import Annotated
from urllib.parse import urlsplit

from pydantic import AnyHttpUrl, BaseModel, ConfigDict, Field, StringConstraints, TypeAdapter, field_validator
from pydantic_ai.capabilities import AbstractCapability, MCP
from pydantic_ai.exceptions import UserError
from pydantic_ai.tools import AgentDepsT
from pydantic_ai.workspaces import LocalWorkspaceBackend, WindowsWorkspaceBackend
from pydantic_ai_harness import Skills

_http_url = TypeAdapter(AnyHttpUrl)


class MCPServer(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    name: Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9-]{0,23}$")]
    url: Annotated[str, StringConstraints(max_length=1024)]

    @field_validator("url")
    @classmethod
    def validate_url(cls, value: str) -> str:
        if not value.lower().startswith(("https://", "http://")) or any(
            not 32 < ord(char) < 127 or char in "\\#" for char in value
        ):
            raise ValueError("Use an HTTP or HTTPS MCP endpoint.")
        parsed = _http_url.validate_python(value)
        if not urlsplit(value).hostname or parsed.username is not None or parsed.password is not None:
            raise ValueError("MCP endpoints cannot contain embedded credentials.")
        return value


class ChatExtensions(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    mcp_servers: list[MCPServer] = Field(default_factory=list, max_length=6)
    skill_libraries: list[Annotated[str, StringConstraints(max_length=512)]] = Field(
        default_factory=list, max_length=4,
    )

    @field_validator("mcp_servers")
    @classmethod
    def unique_server_names(cls, servers: list[MCPServer]) -> list[MCPServer]:
        if len({server.name for server in servers}) != len(servers):
            raise ValueError("MCP server names must be unique.")
        return servers

    @field_validator("skill_libraries")
    @classmethod
    def absolute_libraries(cls, libraries: list[str]) -> list[str]:
        if len(set(libraries)) != len(libraries) or any(
            not Path(path).is_absolute() or any(ord(char) < 32 for char in path) for path in libraries
        ):
            raise ValueError("Use unique absolute skill library paths.")
        return libraries

    def capabilities(self, _deps_type: type[AgentDepsT]) -> list[AbstractCapability[AgentDepsT]]:
        capabilities: list[AbstractCapability[AgentDepsT]] = [
            MCP(
                server.url, id=f"mcp_{server.name}", tool_prefix=True,
                include_instructions=False,
            )
            for server in self.mcp_servers
        ]
        if self.skill_libraries:
            if any(not Path(path).is_dir() for path in self.skill_libraries):
                raise ChatExtensionsError("A configured skill library is unavailable. Check Agent & models settings.")
            workspace_type = WindowsWorkspaceBackend if os.name == "nt" else LocalWorkspaceBackend
            capabilities.append(Skills(
                self.skill_libraries, workspace=workspace_type(Path.cwd()),
                duplicate_names="keep_first", read_files=True,
            ))
        return capabilities


class ChatExtensionsError(UserError):
    pass
