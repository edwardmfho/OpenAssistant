import asyncio
from collections.abc import Callable
from contextlib import AsyncExitStack
from uuid import uuid4

from playwright.async_api import Page
from playwright.async_api import Error as PlaywrightError


class CredentialBridge:
    def __init__(self, publish: Callable[[dict], None]) -> None:
        self.publish = publish
        self.pending: dict[str, asyncio.Future[str | None]] = {}
        self.handoffs: dict[asyncio.Task[None], AsyncExitStack] = {}

    async def approve(self, origin: str) -> str | None:
        token = str(uuid4())
        future: asyncio.Future[str | None] = asyncio.get_running_loop().create_future()
        self.pending[token] = future
        try:
            self.publish({"jsonrpc": "2.0", "method": "vault.approval", "params": {"token": token, "origin": origin}})
            return await asyncio.wait_for(future, 32)
        except TimeoutError:
            return None
        finally:
            self.pending.pop(token, None)
            if future.cancelled():
                self.publish({"jsonrpc": "2.0", "method": "vault.cancel", "params": {"token": token}})

    def resolve(self, token: str, password: object) -> None:
        future = self.pending.get(token)
        if future is not None and not future.done():
            future.set_result(password if isinstance(password, str) and 0 < len(password) <= 1024 else None)

    def handoff(self, page: Page, resources: AsyncExitStack) -> None:
        async def keep_open() -> None:
            async with resources:
                if page.is_closed():
                    return
                try:
                    await page.wait_for_event("close", timeout=300_000)
                except PlaywrightError:
                    pass

        task = asyncio.create_task(keep_open())
        self.handoffs[task] = resources

        def finished(done: asyncio.Task[None]) -> None:
            self.handoffs.pop(done, None)
            if not done.cancelled():
                done.exception()

        task.add_done_callback(finished)

    async def close(self) -> None:
        handoffs = self.handoffs.copy()
        for task in handoffs:
            task.cancel()
        await asyncio.gather(*handoffs, return_exceptions=True)
        for resources in handoffs.values():
            await resources.aclose()
