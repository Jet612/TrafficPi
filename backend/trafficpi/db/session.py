"""Opening the database and bringing its schema up to date."""

from __future__ import annotations

import fcntl
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import Engine, create_engine, event
from sqlalchemy.engine.interfaces import DBAPIConnection
from sqlalchemy.pool import ConnectionPoolEntry, StaticPool

MIGRATIONS = Path(__file__).parent / "migrations"


BUSY_TIMEOUT_MS = 5_000


def create_db_engine(
    path: Path | str, *, echo: bool = False, busy_timeout_ms: int = BUSY_TIMEOUT_MS
) -> Engine:
    """An engine for the SQLite database at ``path`` (``":memory:"`` for tests).

    Two processes use the same file: the vision service writes and the API reads and writes
    settings. WAL mode lets them do so concurrently, and the busy timeout makes a writer wait
    briefly for another instead of failing.
    """
    in_memory = str(path) == ":memory:"
    engine = create_engine(
        "sqlite://" if in_memory else f"sqlite:///{path}",
        echo=echo,
        connect_args={"check_same_thread": False},
        **({"poolclass": StaticPool} if in_memory else {}),
    )

    @event.listens_for(engine, "connect")
    def _configure(dbapi_connection: DBAPIConnection, _record: ConnectionPoolEntry) -> None:
        """Set up a new connection: all of these but WAL mode are the connection's own, not the
        file's.
        """
        cursor = dbapi_connection.cursor()
        if not in_memory:
            cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute(f"PRAGMA busy_timeout={int(busy_timeout_ms)}")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    return engine


def _alembic_config(**attributes: Any) -> Config:
    config = Config()
    config.set_main_option("script_location", str(MIGRATIONS))
    config.attributes.update(attributes)
    return config


@contextmanager
def _migration_lock(engine: Engine) -> Iterator[None]:
    """Make processes take turns migrating one database file.

    Both services migrate at start-up, and systemd starts them together. On a fresh database the
    second one would otherwise fail with "database is locked" (SQLite does not wait for a write
    that follows a read in the same transaction). The lock file sits next to the database.
    """
    database = engine.url.database
    if not database or database == ":memory:":
        yield
        return
    with Path(f"{database}.migrate-lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)  # released when the file is closed
        yield


def known_schema(revision: str) -> bool:
    """Whether this version of TrafficPi knows the database schema ``revision``.

    It does not when the database comes from a newer one: such a database must not be opened by
    older code, which would not know what the newer migrations changed.
    """
    script = ScriptDirectory.from_config(_alembic_config())
    return revision in {known.revision for known in script.walk_revisions()}


def head_revision() -> str:
    """The newest schema revision: what a database made, or brought up to date, now has."""
    head = ScriptDirectory.from_config(_alembic_config()).get_current_head()
    assert head is not None  # there is at least one migration
    return head


def upgrade_to_head(engine: Engine) -> None:
    """Apply any migrations the database has not seen yet."""
    with _migration_lock(engine), engine.begin() as connection:
        command.upgrade(_alembic_config(connection=connection), "head")
