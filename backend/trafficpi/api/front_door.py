"""What a connection has to get past before the application sees it: its name, and its patience.

Two weaknesses of any small web server on a home network are closed here, outside the application,
so that nothing in it has to think of them:

* **DNS rebinding.** A web page on ``evil.example`` can make a visitor's browser look that name up
  again and be told the Pi's own address. The browser then takes the Pi for part of that site: the
  page may send it anything, and the check that a change comes from the same origin agrees. But the
  requests still carry the name, and the Pi does not answer to it (:class:`HostGuard`).
* **Connections that never finish a request.** Each takes a file descriptor, and endless headers
  take memory as well, all before anyone has logged in (:class:`PatientProtocol`).
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
from collections.abc import Collection

import h11
from starlette.datastructures import Headers
from starlette.types import ASGIApp, Receive, Scope, Send
from uvicorn.protocols.http.h11_impl import H11Protocol

# Names under these can only be given out on the local network, by the owner's own Tailscale, or not
# at all: nobody can register one and point it at the Pi. (``home.arpa`` and ``internal`` are set
# aside for this; ``local`` is mDNS; the rest are names the public DNS does not have.)
PRIVATE_SUFFIXES = (
    ".local",
    ".localhost",
    ".lan",
    ".home",
    ".home.arpa",
    ".internal",
    ".intranet",
    ".localdomain",
    ".private",
    ".corp",
    ".ts.net",
)
# What a proxy puts on the requests it passes on, and a browser's own requests do not have.
PROXY_HEADERS = ("cf-ray", "x-forwarded-for", "forwarded")

MAX_REQUEST_HEAD = (
    32 * 1024
)  # bytes of a request's first line and headers; real ones have 1 to 4 KB
REQUEST_WITHIN_S = 20.0  # a request that has not arrived whole by then is not waited for
LOOK_EVERY_S = 5.0


def host_name(header: str) -> str | None:
    """The name (or address) in a Host header, without the port; None if it is not one."""
    host = header.strip().lower()
    if host.startswith("["):  # an IPv6 address: [::1]:8000
        end = host.find("]")
        rest = host[end + 1 :]
        if end < 0 or (rest and not (rest[0] == ":" and rest[1:].isdigit())):
            return None
        return host[1:end]
    name, colon, port = host.partition(":")
    if colon and not port.isdigit():
        return None
    return name.removesuffix(".") or None


def is_own_name(name: str, allowed: Collection[str]) -> bool:
    """Whether the Pi answers to this name: an address, a name of the local network, or one the
    owner listed. A name without a dot cannot be registered by anyone."""
    if "." not in name and ":" not in name:
        return True
    try:
        ipaddress.ip_address(name)
        return True
    except ValueError:
        return name.endswith(PRIVATE_SUFFIXES) or name in allowed


def is_loopback(address: str) -> bool:
    """Whether a connection comes from this machine (IPv4-in-IPv6 included)."""
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    mapped = getattr(ip, "ipv4_mapped", None)
    return (mapped or ip).is_loopback


class HostGuard:
    """Refuses, with a 421, a request for a name that is not this Pi's (:func:`is_own_name`).

    A request that a proxy on this machine passes on (a Cloudflare Tunnel, Caddy, Tailscale) may
    carry any name, because the proxy only passes on the names it was set up for; so may one from a
    trusted proxy elsewhere. A page that rebinds its name arrives from the visitor's own address.
    A request without a Host (HTTP/1.0) cannot come from a browser and is let through.
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        allowed: Collection[str] = (),
        trusted_proxies: Collection[str] = (),
    ) -> None:
        self.app = app
        self.allowed = frozenset(
            name for name in (host_name(text) for text in allowed) if name is not None
        )
        self.trusted_proxies = frozenset(trusted_proxies)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Pass a welcome request on, and answer any other with the refusal."""
        if scope["type"] not in ("http", "websocket") or self._welcome(scope):
            await self.app(scope, receive, send)
        elif scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
        else:
            await _refuse(send, Headers(scope=scope).get("host", ""))

    def _welcome(self, scope: Scope) -> bool:
        headers = Headers(scope=scope)
        header = headers.get("host")
        if header is None:
            return True
        name = host_name(header)
        if name is not None and is_own_name(name, self.allowed):
            return True
        peer = scope["client"][0] if scope.get("client") else ""
        from_proxy = is_loopback(peer) or peer.removeprefix("::ffff:") in self.trusted_proxies
        return from_proxy and any(name in headers for name in PROXY_HEADERS)


async def _refuse(send: Send, host: str) -> None:
    said = host_name(host) or "that name"
    detail = (
        f"this TrafficPi does not answer to {said[:100]}; if the name is yours, start "
        "trafficpi-api with --allowed-host and the name (docs/security.md)"
    )
    body = json.dumps({"detail": detail}).encode()
    await send(
        {
            "type": "http.response.start",
            "status": 421,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode()),
                (b"cache-control", b"no-store"),
                (b"x-content-type-options", b"nosniff"),
                (b"connection", b"close"),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})


class PatientProtocol(H11Protocol):
    """HTTP with a limit on how long and how large a request may be before it is complete.

    Uvicorn's other parser takes headers without end, and either waits for ever for the rest of a
    request. Here the first line and the headers may have ``MAX_REQUEST_HEAD`` bytes (set where the
    server is configured), and a connection whose request has not arrived whole within
    ``REQUEST_WITHIN_S`` is closed. Waiting between requests is uvicorn's own business (it closes an
    idle connection after a few seconds), and an answer may take as long as it likes: a video
    stream never ends. A connection that became a WebSocket is no longer this protocol's.
    """

    _waiting_since: float | None = None  # loop time; None while no request is expected
    _look: asyncio.TimerHandle | None = None

    def connection_made(self, transport: asyncio.Transport) -> None:  # type: ignore[override]
        """A connection: from now on its first request is waited for."""
        super().connection_made(transport)
        self._waiting_since = self.loop.time()
        self._look = self.loop.call_later(LOOK_EVERY_S, self._look_at_the_clock)

    def data_received(self, data: bytes) -> None:
        """Some bytes: the waiting begins with a request's first and ends with its last."""
        super().data_received(data)
        if self.conn.their_state in (h11.IDLE, h11.SEND_BODY):  # a request has begun, not ended
            if self._waiting_since is None:
                self._waiting_since = self.loop.time()
        else:
            self._waiting_since = None

    def on_response_complete(self) -> None:
        """An answer has been sent: nothing is waited for until the next request begins."""
        self._waiting_since = None  # the next request has not begun: uvicorn's idle timeout
        super().on_response_complete()
        if self.conn.their_state is h11.SEND_BODY:  # it has: it came along with the last one
            self._waiting_since = self.loop.time()

    def connection_lost(self, exc: Exception | None) -> None:
        """The connection is gone, and the clock with it."""
        if self._look is not None:
            self._look.cancel()
        super().connection_lost(exc)

    def _look_at_the_clock(self) -> None:
        if self not in self.connections:  # closed, or handed over to a WebSocket
            return
        waited = 0.0 if self._waiting_since is None else self.loop.time() - self._waiting_since
        if waited > REQUEST_WITHIN_S:
            self.transport.abort()  # not close: there may be bytes it will never take
            return
        self._look = self.loop.call_later(LOOK_EVERY_S, self._look_at_the_clock)
