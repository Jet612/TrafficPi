"""Talking to the vision service on localhost."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Any

import httpx


class VisionUnavailable(Exception):
    """The vision service did not answer."""


class Chunks:
    """The bytes of an open stream. Closing it (:meth:`aclose`) closes the connection behind it,
    also when nothing was ever read: a generator that was not started would not."""

    def __init__(self, upstream: httpx.Response) -> None:
        self._upstream = upstream

    async def __aiter__(self) -> AsyncIterator[bytes]:
        """The chunks as they come, until the stream ends or breaks off."""
        try:
            async for chunk in self._upstream.aiter_raw():
                yield chunk
        except httpx.HTTPError:
            return

    async def aclose(self) -> None:
        """Hang up on the vision service."""
        await self._upstream.aclose()


class VisionClient:
    """The vision service's endpoints, as the API uses them, from the event loop. A service that
    does not answer within ``timeout`` seconds, or not properly, is ``VisionUnavailable``; only
    ``reload`` says it with a False.
    """

    def __init__(
        self,
        base_url: str,
        *,
        timeout: float = 2.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self._client = httpx.AsyncClient(
            base_url=self.base_url, timeout=timeout, transport=transport
        )

    @property
    def ws_url(self) -> str:
        """The address of the socket with the live state."""
        return self.base_url.replace("http", "ws", 1) + "/live"

    async def _get_json(self, path: str) -> dict[str, Any]:
        """What is at a path."""
        try:
            response = await self._client.get(path)
            response.raise_for_status()
            data = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise VisionUnavailable(str(exc)) from exc
        return data

    async def health(self) -> dict[str, Any]:
        """How the vision service is, and what it has done since it started."""
        return await self._get_json("/health")

    async def state(self) -> dict[str, Any]:
        """Everything the live view shows, as it is now."""
        return await self._get_json("/state")

    async def reload(self) -> bool:
        """Ask the vision service to reload its profile; False if it could not be reached."""
        try:
            return (await self._client.post("/reload")).is_success
        except httpx.HTTPError:
            return False

    async def snapshot(self) -> bytes:
        """A still of what the camera sees, as a JPEG. The camera may take its time: ten seconds at
        most.
        """
        try:
            response = await self._client.get("/snapshot.jpg", timeout=10.0)
        except httpx.HTTPError as exc:
            raise VisionUnavailable(str(exc)) from exc
        if response.status_code != 200:
            raise VisionUnavailable(f"vision service answered {response.status_code}")
        return response.content

    async def open_preview(self) -> tuple[str, Chunks]:
        """Start the MJPEG stream: its content type and an iterator over the raw bytes."""
        request = self._client.build_request(
            "GET", "/preview.mjpg", timeout=httpx.Timeout(5.0, read=None)
        )
        try:  # (no limit on reading, because the stream never ends; but it has to begin)
            upstream = await asyncio.wait_for(self._client.send(request, stream=True), 5.0)
        except (httpx.HTTPError, TimeoutError) as exc:
            raise VisionUnavailable(str(exc)) from exc
        if upstream.status_code != 200:
            await upstream.aclose()
            raise VisionUnavailable(f"vision service answered {upstream.status_code}")

        return upstream.headers.get("content-type", "multipart/x-mixed-replace"), Chunks(upstream)

    async def close(self) -> None:
        """Let go of the connections."""
        await self._client.aclose()
