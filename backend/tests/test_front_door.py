"""What a connection must get past first: the name it asks for, and how long it takes to ask."""

import contextlib
import json
import socket
import threading
import time
from collections.abc import Iterator

import pytest
import uvicorn
from fastapi import FastAPI, Response
from fastapi.testclient import TestClient

from trafficpi.api import front_door
from trafficpi.api.front_door import HostGuard, PatientProtocol, host_name, is_own_name


@pytest.mark.parametrize(
    ("header", "name"),
    [
        ("192.168.1.9:8000", "192.168.1.9"),
        ("Street-Pi.local", "street-pi.local"),
        ("street-pi.local.:8000", "street-pi.local"),
        ("[fe80::1]:8000", "fe80::1"),
        ("[::1]", "::1"),
        ("host:port", None),
        ("[::1", None),
        ("[::1]x", None),
        ("", None),
        (":8000", None),
    ],
)
def test_the_name_in_a_host_header(header: str, name: str | None) -> None:
    assert host_name(header) == name


@pytest.mark.parametrize(
    "name",
    [
        "192.168.1.9", "10.0.0.1", "100.64.0.9", "::1", "fe80::1", "localhost", "street-pi",
        "street-pi.local", "pi.lan", "pi.home.arpa", "street-pi.tail1234.ts.net", "cam.internal",
        "traffic.example.org",
    ],
)  # fmt: skip
def test_names_the_pi_answers_to(name: str) -> None:
    assert is_own_name(name, {"traffic.example.org"})


@pytest.mark.parametrize(
    "name",
    ["evil.example", "local.evil.example", "evil-ts.net", "notlocal", "ts.net.evil.example",
     "192.168.1.9.evil.example", "example.org", "1.2.3"],
)  # fmt: skip
def test_names_anyone_could_register_are_not_the_pis(name: str) -> None:
    assert is_own_name(name, {"traffic.example.org"}) is (name == "notlocal")  # no dot: nobody's


def guarded(peer: str, **kw: object) -> TestClient:
    app = FastAPI()

    @app.get("/")
    def home() -> dict[str, bool]:
        return {"here": True}

    app.add_middleware(HostGuard, **kw)  # type: ignore[arg-type]
    return TestClient(app, client=(peer, 50_000))


def test_a_page_that_rebinds_its_name_to_the_pi_gets_nothing() -> None:
    """The visitor's browser asks the Pi for evil.example: Host and Origin match each other."""
    client = guarded("192.168.1.50")
    headers = {"host": "evil.example", "origin": "http://evil.example"}
    refused = client.get("/", headers=headers)
    assert refused.status_code == 421 and "--allowed-host" in refused.json()["detail"]
    # and it cannot pass itself off as a proxy's request, because it does not come from this machine
    refused = client.get("/", headers={**headers, "cf-ray": "1", "x-forwarded-for": "1.2.3.4"})
    assert refused.status_code == 421


@pytest.mark.parametrize("host", ["192.168.1.9:8000", "street-pi.local", "pi.tail1.ts.net:8443"])
def test_the_pis_own_names_are_answered(host: str) -> None:
    assert guarded("192.168.1.50").get("/", headers={"host": host}).status_code == 200


def test_a_listed_name_is_answered_with_any_port_and_case() -> None:
    client = guarded("192.168.1.50", allowed=("Traffic.Example.org:8000",))
    assert client.get("/", headers={"host": "traffic.example.ORG:9"}).status_code == 200
    assert client.get("/", headers={"host": "other.example.org"}).status_code == 421


def test_what_a_proxy_on_this_machine_passes_on_may_have_any_name() -> None:
    for peer in ("127.0.0.1", "::1", "::ffff:127.0.0.1"):
        client = guarded(peer)
        assert client.get("/", headers={"host": "pi.example", "cf-ray": "x"}).status_code == 200
        assert client.get("/", headers={"host": "pi.example"}).status_code == 421  # not passed on
    far = guarded("10.0.0.9", trusted_proxies=("10.0.0.9",))
    forwarded = {"host": "pi.example", "x-forwarded-for": "1.2.3.4"}
    assert far.get("/", headers=forwarded).status_code == 200
    assert guarded("10.0.0.8").get("/", headers=forwarded).status_code == 421


def test_a_refused_name_is_not_repeated_at_length() -> None:
    refused = guarded("192.168.1.50").get("/", headers={"host": "a" * 5_000 + ".example"})
    assert refused.status_code == 421 and len(refused.content) < 400


# --- a request has to arrive whole, soon, and with headers of a sensible size ---------------------


@pytest.fixture
def port(monkeypatch: pytest.MonkeyPatch) -> Iterator[int]:
    """A server with the real protocol, and little patience."""
    monkeypatch.setattr(front_door, "REQUEST_WITHIN_S", 0.6)
    monkeypatch.setattr(front_door, "SENDING_STUCK_S", 0.6)
    monkeypatch.setattr(front_door, "LOOK_EVERY_S", 0.1)
    app = FastAPI()

    @app.get("/")
    def home() -> dict[str, bool]:
        return {"here": True}

    @app.get("/slow")
    def slow() -> dict[str, bool]:
        time.sleep(1.5)
        return {"here": True}

    @app.get("/big")
    def big() -> Response:
        return Response(b"x" * 20_000_000)

    @app.post("/echo")
    def echo(body: dict[str, int]) -> dict[str, int]:
        return body

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        free = probe.getsockname()[1]
    server = uvicorn.Server(
        uvicorn.Config(
            app,
            host="127.0.0.1",
            port=free,
            log_level="error",
            http=PatientProtocol,
            h11_max_incomplete_event_size=front_door.MAX_REQUEST_HEAD,
        )
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.02)
    yield free
    server.should_exit = True
    thread.join(5)


def everything(connection: socket.socket, within_s: float = 5.0) -> bytes:
    """What comes until the other end closes; a timeout here means that it did not."""
    connection.settimeout(within_s)
    got = b""
    with contextlib.suppress(ConnectionResetError):
        while part := connection.recv(65536):
            got += part
    return got


def test_endless_headers_are_cut_off(port: int) -> None:
    with socket.create_connection(("127.0.0.1", port)) as c:
        c.sendall(b"GET / HTTP/1.1\r\nHost: x\r\n")
        sent = 0
        with contextlib.suppress(OSError):
            while sent < 4_000_000:  # it took 24 MB before, and went on
                sent += c.send(b"X-More: " + b"a" * 8_000 + b"\r\n")
                time.sleep(0.001)
        assert sent < 4_000_000


@pytest.mark.parametrize(
    "start",
    [
        b"",
        b"GET / HTTP/1.1\r\nHost: x\r\n",
        b"POST /echo HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n"
        b"Content-Length: 50\r\n\r\n{",
    ],
    ids=["nothing", "half a header", "half a body"],
)
def test_a_request_that_does_not_arrive_is_not_waited_for(port: int, start: bytes) -> None:
    with socket.create_connection(("127.0.0.1", port)) as c:
        c.sendall(start)
        began = time.monotonic()
        everything(c)
        assert 0.4 < time.monotonic() - began < 3.0


@pytest.mark.parametrize(
    "half",
    [
        b"GET / HTTP/1.1\r\nHost: x\r\n",
        b"POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 9\r\n\r\n{",
    ],
    ids=["half a header", "half a body"],
)
def test_half_a_request_behind_a_whole_one_is_not_waited_for_either(port: int, half: bytes) -> None:
    with socket.create_connection(("127.0.0.1", port)) as c:
        c.sendall(b"GET / HTTP/1.1\r\nHost: x\r\n\r\n" + half)
        began = time.monotonic()
        assert b'{"here":true}' in everything(c, within_s=9.0)
        assert time.monotonic() - began < 8.0  # uvicorn's own idle limit is 5 s


def test_bytes_that_trickle_in_do_not_buy_more_time(port: int) -> None:
    with socket.create_connection(("127.0.0.1", port)) as c:
        began = time.monotonic()
        c.sendall(b"GET / HTTP/1.1\r\nHost: x\r\n")
        with contextlib.suppress(OSError):
            while time.monotonic() - began < 5:
                c.sendall(b"a: b\r\n")
                time.sleep(0.1)
        assert time.monotonic() - began < 3.0


def test_a_reader_that_takes_nothing_is_not_kept(port: int) -> None:
    """Each holds its answer in memory, and thousands of them all of it."""
    with socket.socket() as c:
        c.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
        c.connect(("127.0.0.1", port))
        c.sendall(b"GET /big HTTP/1.1\r\nHost: x\r\n\r\n")
        time.sleep(3.0)  # longer than there is patience for, and nothing is read
        got = everything(c)
        assert 0 < len(got) < 19_000_000  # what was on its way, and no more


def test_a_reader_that_is_only_slow_gets_it_all(port: int) -> None:
    with socket.socket() as c:
        c.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 65536)
        c.connect(("127.0.0.1", port))
        c.sendall(b"GET /big HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
        c.settimeout(5)
        got = 0
        began = time.monotonic()
        while part := c.recv(60_000):
            got += len(part)
            time.sleep(0.005)  # some megabytes a second: the kernel takes one or two at a time
        assert got > 20_000_000 and time.monotonic() - began > 1.0  # longer than that patience


def test_one_address_has_only_so_many_connections(
    port: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(front_door, "is_loopback", lambda _address: False)
    monkeypatch.setattr(front_door, "MAX_PER_ADDRESS", 5)
    monkeypatch.setattr(front_door, "REQUEST_WITHIN_S", 30.0)
    open_ones = [socket.create_connection(("127.0.0.1", port)) for _ in range(9)]
    try:
        time.sleep(0.3)
        kept = 0
        for c in open_ones:
            c.settimeout(0.2)
            try:
                kept += 0 if c.recv(1) == b"" else 1
            except TimeoutError:
                kept += 1  # still open, and nothing said
            except ConnectionResetError:
                pass
        assert kept == 5
    finally:
        for c in open_ones:
            c.close()


def test_a_slow_answer_and_a_kept_connection_are_left_alone(port: int) -> None:
    request = b"GET %s HTTP/1.1\r\nHost: x\r\n%s\r\n"
    with socket.create_connection(("127.0.0.1", port)) as c:
        c.sendall(request % (b"/slow", b""))  # takes longer than the patience there is
        c.settimeout(5)
        assert c.recv(65536).startswith(b"HTTP/1.1 200")
        time.sleep(0.8)  # between two requests, and longer than that patience too
        c.sendall(request % (b"/", b"Connection: close\r\n"))
        assert b'{"here":true}' in everything(c)


def test_a_body_in_pieces_is_read_if_it_comes_in_time(port: int) -> None:
    body = json.dumps({"n": 1}).encode()
    with socket.create_connection(("127.0.0.1", port)) as c:
        c.sendall(
            b"POST /echo HTTP/1.1\r\nHost: x\r\nConnection: close\r\n"
            b"Content-Type: application/json\r\nContent-Length: %d\r\n\r\n" % len(body)
        )
        for i in range(len(body)):
            c.sendall(body[i : i + 1])
            time.sleep(0.02)
        assert everything(c).endswith(body.replace(b" ", b""))
