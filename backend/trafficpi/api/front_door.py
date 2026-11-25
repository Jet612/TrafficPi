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
import socket
import struct
from collections.abc import Collection
from typing import ClassVar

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
SENDING_STUCK_S = 30.0  # an answer of which nothing has been taken for this long is given up
MAX_PER_ADDRESS = 64  # connections from one address at once (a browser has a dozen)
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


# Where Linux keeps ``tcpi_bytes_acked`` in its ``struct tcp_info``: after 8 bytes, 24 numbers of 4
# and two of 8 (the pacing rates).
_BYTES_ACKED_AT = 120


def _acknowledged(transport: asyncio.Transport) -> int | None:
    """How many bytes the other end of a TCP connection has acknowledged; None if nobody can say."""
    sock = transport.get_extra_info("socket")
    try:
        info = sock.getsockopt(socket.IPPROTO_TCP, socket.TCP_INFO, _BYTES_ACKED_AT + 8)
        return int(struct.unpack_from("=Q", info, _BYTES_ACKED_AT)[0])
    except (AttributeError, OSError, struct.error):  # not TCP, not Linux, or just closed
        return None


class PatientProtocol(H11Protocol):
    """HTTP with a limit on how long and how large a request may be before it is complete.

    Uvicorn's other parser takes headers without end, and either waits for ever for the rest of a
    request. Here the first line and the headers may have ``MAX_REQUEST_HEAD`` bytes (set where the
    server is configured), and a connection whose request has not arrived whole within
    ``REQUEST_WITHIN_S`` is closed. Waiting between requests is uvicorn's own business (it closes an
    idle connection after a few seconds), and an answer may take as long as it likes: a video
    stream never ends. But it has to be taken: when none of it has left for ``SENDING_STUCK_S``, the
    reader is not slow but gone, and the connection is closed. One address may have
    ``MAX_PER_ADDRESS`` connections; a proxy on this machine, through which everybody comes, as many
    as it likes. A connection that became a WebSocket is no longer this protocol's.
    """

    # Addresses that may have any number of connections: proxies, through which everybody comes.
    unlimited: ClassVar[frozenset[str]] = frozenset()

    _waiting_since: float | None = None  # loop time; None while no request is expected
    _acked: int | None = None  # bytes of our answers the other end has had, when last looked at
    _moving_since = 0.0  # loop time when there were last more of them
    _look: asyncio.TimerHandle | None = None

    def connection_made(self, transport: asyncio.Transport) -> None:  # type: ignore[override]
        """A connection: from now on its first request is waited for."""
        super().connection_made(transport)
        self._waiting_since = self._moving_since = self.loop.time()
        address = self.client[0] if self.client else ""
        known = is_loopback(address) or address.removeprefix("::ffff:") in self.unlimited
        if not known and self._from(address) > MAX_PER_ADDRESS:
            transport.abort()
            return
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

    def _from(self, address: str) -> int:
        """How many connections there are from an address, this one included."""
        clients = (getattr(c, "client", None) for c in self.connections)
        return sum(1 for client in clients if client and client[0] == address)

    def _stuck(self) -> bool:
        """Whether an answer waits to leave, and the other end has acknowledged none of it for a
        while. What has left our own buffer says too little: the kernel takes a megabyte or two at a
        time from it, which on a slow link is half a minute of reading."""
        acknowledged = _acknowledged(self.transport)
        if acknowledged is None or acknowledged != self._acked:
            self._acked, self._moving_since = acknowledged, self.loop.time()
        waiting = self.transport.get_write_buffer_size() > 0
        return waiting and self.loop.time() - self._moving_since > SENDING_STUCK_S

    def connection_lost(self, exc: Exception | None) -> None:
        """The connection is gone, and the clock with it."""
        if self._look is not None:
            self._look.cancel()
        super().connection_lost(exc)

    def _look_at_the_clock(self) -> None:
        if self not in self.connections:  # closed, or handed over to a WebSocket
            return
        waited = 0.0 if self._waiting_since is None else self.loop.time() - self._waiting_since
        if waited > REQUEST_WITHIN_S or self._stuck():
            self.transport.abort()  # not close: there may be bytes it will never take
            return
        self._look = self.loop.call_later(LOOK_EVERY_S, self._look_at_the_clock)
