"""Desktop OAuth and authenticated requests for Google Workspace."""

import asyncio
import base64
import hashlib
import json
import secrets
import time
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import parse_qs, urlencode, urlsplit

import httpx

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
SCOPES = tuple(
    f"https://www.googleapis.com/auth/{scope}"
    for scope in ("gmail.readonly", "gmail.compose", "drive.file")
)


class WorkspaceError(Exception):
    """A Google Workspace message safe to display locally."""


class GoogleWorkspace:
    def __init__(self, directory: Path) -> None:
        self.path = directory / "google-workspace.json"
        self.login: asyncio.Task[None] | None = None
        self.phase = ""
        self.generation = 0
        self._lock = asyncio.Lock()
        try:
            self.credentials = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(self.credentials, dict) or not self.credentials.get("refresh_token"):
                self.credentials = None
        except (ValueError, OSError):
            self.credentials = None

    def status(self) -> str:
        return self.phase or ("connected" if self.credentials else "disconnected")

    def _save(self, credentials: dict) -> None:
        with NamedTemporaryFile(dir=self.path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            try:
                stream.write(json.dumps(credentials).encode())
                stream.close()
                temporary.replace(self.path)
            finally:
                temporary.unlink(missing_ok=True)
        self.credentials = credentials

    async def start(self, client_file: str) -> str:
        if self._lock.locked():
            raise WorkspaceError("Google Workspace is busy. Try again in a moment.")
        if self.phase == "pending" or self.credentials:
            raise WorkspaceError("Disconnect Google Workspace before connecting another account.")
        try:
            with Path(client_file).open("rb") as stream:
                installed = json.loads(stream.read(65_537))["installed"]
            client = {key: installed[key] for key in ("client_id", "client_secret")}
            if not all(isinstance(value, str) and value for value in client.values()):
                raise ValueError
        except (OSError, ValueError, KeyError, TypeError):
            raise WorkspaceError("Select the JSON credentials for a Google OAuth Desktop app.") from None

        state = secrets.token_urlsafe(32)
        verifier = secrets.token_urlsafe(64)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
        callback: asyncio.Future[str | None] = asyncio.get_running_loop().create_future()

        async def receive(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
            try:
                async with asyncio.timeout(3):
                    method, target, _ = (await reader.readline()).decode("ascii").split()
                url = urlsplit(target)
                query = parse_qs(url.query)
                valid = (
                    method == "GET" and url.path == "/oauth/google" and
                    secrets.compare_digest(query.get("state", [""])[0].encode(), state.encode())
                    and not callback.done()
                )
                code = query.get("code", [None])[0] if valid else None
                message = (
                    b"Return to OpenAssistant to check your connection."
                    if valid else b"Invalid sign-in callback."
                )
                status = b"200 OK" if valid else b"400 Bad Request"
                writer.write(b"HTTP/1.1 " + status + b"\r\nContent-Type: text/plain\r\n"
                             b"Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n"
                             b"Connection: close\r\n\r\n" + message)
                if valid:
                    callback.set_result(code)
                async with asyncio.timeout(3):
                    await writer.drain()
            except (ValueError, OSError, TimeoutError):
                pass
            finally:
                writer.close()

        async with self._lock:
            server = await asyncio.start_server(receive, "127.0.0.1", 0, limit=8192)
        redirect = f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}/oauth/google"

        async def complete() -> None:
            try:
                async with asyncio.timeout(180):
                    code = await callback
                    if not code:
                        raise WorkspaceError("Google sign-in was declined.")
                    tokens = await self._token({
                        **client, "grant_type": "authorization_code", "code": code,
                        "redirect_uri": redirect, "code_verifier": verifier,
                    })
                    if not tokens.get("refresh_token") or not set(SCOPES).issubset(tokens.get("scope", "").split()):
                        raise WorkspaceError("Google Workspace permissions were incomplete.")
                    self._save({**client, **tokens})
                    self.generation += 1
                    self.phase = ""
            except Exception:
                self.phase = "failed"
            finally:
                server.close()

        self.phase = "pending"
        self.login = asyncio.create_task(complete())
        # Also close the listener if cancelled before the task starts.
        self.login.add_done_callback(lambda _: server.close())
        return AUTH_URL + "?" + urlencode({
            "client_id": client["client_id"], "response_type": "code", "redirect_uri": redirect,
            "scope": " ".join(SCOPES), "state": state, "code_challenge": challenge,
            "code_challenge_method": "S256", "access_type": "offline", "prompt": "consent",
        })

    def cancel(self) -> None:
        if self.login and not self.login.done():
            self.login.cancel()
            self.phase = ""
        self.login = None

    async def disconnect(self) -> None:
        self.cancel()
        async with self._lock:
            credentials = self.credentials
            self.path.unlink(missing_ok=True)
            self.credentials = None
            self.generation += 1
            self.phase = ""
            if credentials:
                try:
                    async with httpx.AsyncClient(timeout=8) as client:
                        response = await client.post(REVOKE_URL, data={"token": credentials["refresh_token"]})
                    response.raise_for_status()
                except httpx.HTTPError:
                    raise WorkspaceError(
                        "Disconnected locally. Google did not confirm revocation. "
                        "You can remove access in your Google Account."
                    ) from None

    async def _token(self, data: dict) -> dict:
        try:
            async with httpx.AsyncClient(timeout=10) as client:
                response = await client.post(TOKEN_URL, data=data)
            if response.status_code == 400 and response.json().get("error") == "invalid_grant":
                self.phase = "reauthorize"
                raise WorkspaceError("Reconnect Google Workspace in Settings.")
            response.raise_for_status()
            tokens = response.json()
            return {**tokens, "expires_at": time.time() + int(tokens["expires_in"])}
        except (httpx.HTTPError, KeyError, ValueError, TypeError):
            raise WorkspaceError("Google could not authorize the request. Try again.") from None

    async def request(self, method: str, url: str, *, generation: int, **kwargs) -> dict:
        async with self._lock:
            credentials = self.credentials
            if generation != self.generation or not credentials or self.phase == "reauthorize":
                raise WorkspaceError("Connect Google Workspace in Settings and start a new chat turn.")
            if credentials["expires_at"] <= time.time() + 60:
                tokens = await self._token({
                    key: credentials[key] for key in ("client_id", "client_secret", "refresh_token")
                } | {"grant_type": "refresh_token"})
                self._save(credentials | tokens)
            try:
                async with httpx.AsyncClient(timeout=20) as client:
                    response = await client.request(
                        method, url, headers={"Authorization": f"Bearer {self.credentials['access_token']}"}, **kwargs,
                    )
                if response.status_code == 401:
                    self.phase = "reauthorize"
                    raise WorkspaceError("Reconnect Google Workspace in Settings.")
                if response.is_error:
                    raise WorkspaceError(f"Google Workspace rejected the request (HTTP {response.status_code}).")
                return response.json()
            except (httpx.HTTPError, ValueError):
                raise WorkspaceError("Google Workspace did not return a usable response.") from None
