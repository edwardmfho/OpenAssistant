"""Own the desktop app's ChatGPT plan connection and OAuth credentials."""

import asyncio
import json
from dataclasses import asdict
from pathlib import Path
from socket import socket
from tempfile import NamedTemporaryFile
from uuid import uuid4

from pydantic_ai.exceptions import UserError
from pydantic_ai.models.openai import OpenAIResponsesModel
from pydantic_ai.providers.openai_chatgpt import (
    OpenAIChatGPTCredentials,
    OpenAIChatGPTOAuthFlow,
    OpenAIChatGPTProvider,
)


class ChatGPTPlanUnavailable(UserError):
    """The selected model requires an active ChatGPT plan connection."""


class CredentialFile:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.active = True

    async def load(self) -> OpenAIChatGPTCredentials:
        if not self.active:
            raise UserError("ChatGPT was disconnected.")
        return OpenAIChatGPTCredentials(**json.loads(self.path.read_text(encoding="utf-8")))

    async def save(self, credentials: OpenAIChatGPTCredentials) -> None:
        if not self.active:
            raise UserError("ChatGPT was disconnected.")
        # The temporary file is created with owner-only permissions on POSIX.
        with NamedTemporaryFile(dir=self.path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            try:
                stream.write(json.dumps(asdict(credentials)).encode("utf-8"))
                stream.close()
                temporary.replace(self.path)
            finally:
                temporary.unlink(missing_ok=True)


def loopback_port() -> int:
    with socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


class ChatGPTConnection:
    def __init__(self, directory: Path) -> None:
        self.directory = directory
        self.source = CredentialFile(directory / "chatgpt-credentials.json")
        self.provider = OpenAIChatGPTProvider(credential_source=self.source)
        self.login: asyncio.Task[None] | None = None
        self.failed = False

    async def credentials(self) -> OpenAIChatGPTCredentials | None:
        try:
            return await self.source.load()
        except (FileNotFoundError, ValueError, TypeError):
            return None

    async def status(self) -> str:
        if self.login and not self.login.done():
            return "pending"
        if self.failed:
            return "failed"
        credentials = await self.credentials()
        if credentials is None:
            return "disconnected"
        return "connected" if credentials.plan_usage_granted else "declined"

    async def start(self) -> str:
        if self.login and not self.login.done():
            raise UserError("ChatGPT sign-in is already in progress.")
        host_file = self.directory / "chatgpt-host-id"
        if not host_file.exists():
            host_file.write_text(uuid4().urn, encoding="utf-8")
        saved = await self.credentials()
        port = loopback_port()
        flow = OpenAIChatGPTOAuthFlow(
            app_name="OpenAssistant",
            redirect_uri=f"http://127.0.0.1:{port}/auth/callback",
            host_id=host_file.read_text(encoding="utf-8").strip(),
            client_id=saved.client_id if saved else None,
            id_token_hint=saved.id_token if saved else None,
        )
        consent = {"prompt": "consent"} if saved and not saved.plan_usage_granted else None
        url = flow.authorization_url(extra_params=consent)
        self.failed = False
        self.login = asyncio.create_task(self.complete(flow))
        return url

    async def complete(self, flow: OpenAIChatGPTOAuthFlow) -> None:
        try:
            async with asyncio.timeout(180):
                credentials = await flow.exchange_code_from_callback()
                await self.replace_credentials(credentials)
        except Exception:
            # OAuth errors can contain provider-supplied details. Keep them out of logs and IPC.
            self.failed = True

    async def replace_credentials(self, credentials: OpenAIChatGPTCredentials) -> None:
        source = CredentialFile(self.source.path)
        await source.save(credentials)
        self.source.active = False
        self.source = source
        self.provider = OpenAIChatGPTProvider(credential_source=source)

    def cancel(self) -> None:
        if self.login:
            self.login.cancel()
            self.login = None
        self.failed = False

    def disconnect(self) -> None:
        self.source.path.unlink(missing_ok=True)
        self.cancel()
        self.source.active = False
        self.source = CredentialFile(self.source.path)
        self.provider = OpenAIChatGPTProvider(credential_source=self.source)

    async def model(self, model_id: str | None) -> OpenAIResponsesModel | None:
        if model_id is None or not model_id.startswith("openai-chatgpt:"):
            return None
        credentials = await self.credentials()
        if credentials is None or not credentials.plan_usage_granted:
            raise ChatGPTPlanUnavailable("Connect your ChatGPT plan in Agent & models.")
        return OpenAIResponsesModel(model_id.split(":", 1)[1], provider=self.provider)
