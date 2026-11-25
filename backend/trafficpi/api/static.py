"""The built dashboard, and the Content-Security-Policy each of its pages is sent with.

Next.js writes three inline ``<script>`` elements into every exported page (its start-up code and
the page's data), so a policy that allows scripts from the page itself has to allow inline ones too,
and then it would also allow a script that someone managed to inject. Instead the policy of a page
lists the hash of each inline script that page really contains: the browser runs those and no
others. The hashes are worked out from the file that is being sent (and again when the file
changes), so a rebuilt dashboard needs no restart and no list to keep up.

The text files are sent compressed, which makes them a third of the size, and the files whose names
hold a hash of what is in them are kept by the browser for good: over a Wi-Fi link of a megabit a
second the first visit took 11 seconds for the scripts alone, and every later one asked about each
of them again.
"""

from __future__ import annotations

import base64
import gzip
import hashlib
import os
from collections.abc import Iterable
from functools import lru_cache
from html.parser import HTMLParser
from pathlib import Path

from starlette.concurrency import run_in_threadpool
from starlette.datastructures import Headers
from starlette.responses import FileResponse, RedirectResponse, Response
from starlette.staticfiles import PathLike, StaticFiles
from starlette.types import Scope


def content_security_policy(script_hashes: Iterable[str] = ()) -> str:
    """The policy for a response; ``script_hashes`` are the inline scripts a page may run."""
    scripts = " ".join(["'self'", *script_hashes])
    return "; ".join(
        [
            "default-src 'self'",
            f"script-src {scripts}",
            # Styles stay open: React sets style attributes, and the not-found page has a <style>.
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob:",
            "media-src 'self'",
            "connect-src 'self'",
            "font-src 'self'",
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'none'",
        ]
    )


class _InlineScripts(HTMLParser):
    """Collects the text of every ``<script>`` that has no ``src``, as the browser reads it."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self.scripts: list[str] = []
        self._current: list[str] | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        """An inline script begins."""
        if tag == "script" and all(name != "src" for name, _ in attrs):
            self._current = []

    def handle_data(self, data: str) -> None:
        """A piece of the script's text; there can be several."""
        if self._current is not None:
            self._current.append(data)

    def handle_endtag(self, tag: str) -> None:
        """The script is whole."""
        if tag == "script" and self._current is not None:
            self.scripts.append("".join(self._current))
            self._current = None


def script_source(text: str) -> str:
    """A CSP source expression for one script: the SHA-256 of its exact text."""
    digest = hashlib.sha256(text.encode()).digest()
    return f"'sha256-{base64.b64encode(digest).decode()}'"


@lru_cache(maxsize=64)
def _inline_script_hashes(path: str, mtime_ns: int, size: int) -> tuple[str, ...]:
    """The hashes for one version of one file (its time and size are part of the cache key)."""
    parser = _InlineScripts()
    parser.feed(Path(path).read_text(encoding="utf-8", errors="replace"))
    parser.close()
    return tuple(dict.fromkeys(script_source(text) for text in parser.scripts if text))


def _set_policy(response: Response, path: str | Path, stat: os.stat_result) -> None:
    """Put the Content-Security-Policy that fits an HTML file on the response that sends it."""
    if str(path).endswith(".html"):
        hashes = _inline_script_hashes(str(path), stat.st_mtime_ns, stat.st_size)
        response.headers["Content-Security-Policy"] = content_security_policy(hashes)


COMPRESSIBLE = {".js", ".css", ".html", ".json", ".svg", ".txt", ".webmanifest"}
MIN_COMPRESSED_BYTES = 1024  # a smaller file fits in a packet as it is
# Next.js names the files in here by what is in them, so a name never means anything else.
HASHED_FOLDER = "/_next/static/"
KEEP_FOR_GOOD = "public, max-age=31536000, immutable"
ASK_EVERY_TIME = "no-cache"  # kept, and shown only after asking whether it is still the newest


@lru_cache(maxsize=128)
def _gzipped(path: str, mtime_ns: int, size: int) -> bytes:
    """One version of one file, compressed once (its time and size are part of the cache key). The
    whole dashboard is under half a megabyte like this."""
    return gzip.compress(Path(path).read_bytes(), 9, mtime=0)


def _accepts_gzip(header: str) -> bool:
    """Whether an Accept-Encoding header names gzip and does not refuse it (``gzip;q=0``)."""
    for part in header.lower().split(","):
        name, _, weight = part.partition(";")
        if name.strip() in ("gzip", "*"):
            return weight.replace(" ", "") not in ("q=0", "q=0.0", "q=0.00", "q=0.000")
    return False


async def _compressed(response: Response, scope: Scope) -> Response:
    """The same answer with its body compressed, when that is worth doing and the browser can read
    it. A part of a file (``Range``) is sent as it is: its offsets are those of the file."""
    if not isinstance(response, FileResponse) or response.status_code != 200:
        return response
    if Path(response.path).suffix not in COMPRESSIBLE:
        return response
    response.headers.add_vary_header("Accept-Encoding")
    asked = Headers(scope=scope)
    stat = response.stat_result
    if (
        scope["method"] != "GET"
        or "range" in asked
        or not _accepts_gzip(asked.get("accept-encoding", ""))
        or stat is None
        or stat.st_size < MIN_COMPRESSED_BYTES
    ):
        return response
    body = await run_in_threadpool(_gzipped, str(response.path), stat.st_mtime_ns, stat.st_size)
    headers = {
        name: value
        for name, value in response.headers.items()
        if name not in ("content-length", "accept-ranges")
    }
    headers["content-encoding"] = "gzip"
    # Not byte for byte the file, so the tag is a weak one; it still answers "not modified".
    headers["etag"] = "W/" + headers["etag"].removeprefix("W/")
    return Response(body, headers=headers)


# Pages that have a new address. A bookmark or a link to the old one is sent on. The redirect is
# temporary (307) so that a browser never keeps it: the old name could be used again.
MOVED_PAGES = {"history": "/review/"}


class DashboardFiles(StaticFiles):
    """The exported dashboard, every HTML page with a policy that fits its own inline scripts.

    The policy goes on the "304 Not Modified" that answers a reload as well as on the page: a
    browser merges the headers of a 304 into the page it has kept, so a 304 with the plain policy
    (no inline script allowed) left the reloaded page blank.
    """

    def file_response(
        self, full_path: PathLike, stat_result: os.stat_result, scope: Scope, status_code: int = 200
    ) -> Response:
        """One file, with how long the browser may keep it."""
        response = super().file_response(full_path, stat_result, scope, status_code)
        _set_policy(
            response, str(full_path), stat_result
        )  # a 200, or the 304 that answers a reload
        hashed = HASHED_FOLDER in Path(full_path).as_posix()
        response.headers["Cache-Control"] = KEEP_FOR_GOOD if hashed else ASK_EVERY_TIME
        return response

    async def get_response(self, path: str, scope: Scope) -> Response:
        """What is at a path of the dashboard; an address that a page once had is sent on to the new
        one.
        """
        moved = MOVED_PAGES.get(path.split("/", 1)[0])
        if moved is not None:  # first, so that an old export still on the disk is not served
            return RedirectResponse(moved, status_code=307)
        response = await super().get_response(path, scope)
        # The not-found page does not come through file_response, so look at what comes back.
        if isinstance(response, FileResponse) and response.status_code == 404:
            stat = response.stat_result or Path(response.path).stat()
            await run_in_threadpool(_set_policy, response, str(response.path), stat)
        return await _compressed(response, scope)
