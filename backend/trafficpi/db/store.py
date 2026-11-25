"""Everything the services read and write, in one place."""

from __future__ import annotations

from collections.abc import Collection, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from itertools import batched
from pathlib import Path
from typing import Any, NamedTuple, cast

from sqlalchemy import (
    ColumnElement,
    CursorResult,
    Engine,
    Select,
    case,
    delete,
    func,
    literal,
    or_,
    select,
    update,
)
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.orm import Session, sessionmaker

from trafficpi.core import evidence_settings as ev
from trafficpi.core import stop_hours as sh
from trafficpi.core.clock import WallClock
from trafficpi.core.evidence_settings import EvidenceSettings
from trafficpi.core.ground import calibration_id
from trafficpi.core.paths import ensure_private_dir
from trafficpi.core.profile import ProfileError, parse_profile
from trafficpi.core.stop_hours import StopHours, ranges_as_stored, read_stop_hours
from trafficpi.core.trail_settings import (
    DEFAULT_KEEP_DAYS,
    ENABLED_KEY,
    KEEP_DAYS_KEY,
    MAX_KEEP_DAYS,
    PEOPLE_KEY,
    TrailSettings,
)
from trafficpi.db.models import (
    Camera,
    Event,
    HealthSample,
    MinuteCount,
    Profile,
    Setting,
    Trail,
    User,
)
from trafficpi.db.session import BUSY_TIMEOUT_MS, create_db_engine, upgrade_to_head
from trafficpi.vision.health import HealthRow
from trafficpi.vision.rules import CountEvent, StopEvent
from trafficpi.vision.trails import FinishedTrail

DEFAULT_CAMERA = "default"
QUARTER_S = 900
MAX_BOUND_VALUES = 10_000  # in one statement; SQLite's own limit is 32,766
STOP_OUTCOMES = ("stopped", "rolling", "did_not_stop", "indeterminate")
REVIEW_STATES = ("confirmed", "false_positive")  # and None: not looked at yet


def _event_row(r: Event) -> EventRow:
    """An event as plain data, which can be used after its session has ended."""
    return EventRow(
        r.id,
        r.occurred_at,
        r.type,
        r.track_id,
        r.class_label,
        r.line_id,
        r.direction,
        r.details,
        r.evidence_path,
        r.review,
        r.reviewed_at,
    )


# Rows that are read by the ten thousand (``CountRow``, ``StopStatRow``, ``SpeedRow``) are named
# tuples: a page of a year's data makes hundreds of thousands, and a dataclass costs three times as
# much to make. For the same reason the queries that fill them ask for columns and not for objects.


@dataclass(frozen=True, slots=True)
class EventRow:
    """An event as it is read back, a count or a stop. What does not apply to its type is None."""

    id: int
    occurred_at: int  # ms since the epoch, UTC
    type: str
    track_id: int | None
    class_label: str | None
    line_id: str | None
    direction: int | None
    details: dict[str, Any] | None
    evidence_path: str | None
    review: str | None = None  # stop events: "confirmed", "false_positive", or None
    reviewed_at: int | None = None


class StopStatRow(NamedTuple):
    """What the sums over stop events need of one of them (the Data page)."""

    occurred_at: int  # ms since the epoch, UTC
    kind: str  # the vehicle's class label; "" if the event has none
    sign: str  # the stop sign's id; "" if the event has none
    outcome: str
    review: str | None  # "confirmed", "false_positive", or None
    hold_s: float
    min_speed: float  # in the vehicle's own sizes a second; -1 if it was not measured
    observed_s: float
    max_speed: float = -1.0  # the fastest it went, the same units; -1 if it was not measured
    # With a calibrated camera: the same, measured in metres a second; -1 if the
    # camera was not calibrated, or the speed could not be believed.
    min_speed_ms: float = -1.0
    max_speed_ms: float = -1.0
    line_speed_ms: float = -1.0
    calibration: str = ""  # the calibration those were measured under; "" if there are none


class SpeedRow(NamedTuple):
    """What the speed sums need of a count that has a measured speed."""

    occurred_at: int  # ms since the epoch, UTC
    kind: str  # the vehicle's class label; "" if the event has none
    line: str  # the counting line's id; "" if the event has none
    direction: int
    speed_ms: float  # metres a second, as the speed meter measured it as the vehicle crossed
    calibration: str  # the calibration it was measured under; "" if unknown


class CountRow(NamedTuple):
    """How many vehicles of one kind crossed one line one way in a minute (``minute_counts``) or in
    a quarter of an hour (``quarter_counts``), from ``bucket_start`` on.
    """

    bucket_start: int  # s since the epoch, UTC, aligned to a minute
    line_id: str
    direction: int
    class_label: str
    count: int  # pyright: ignore[reportIncompatibleMethodOverride] (nobody counts in a row)


@dataclass(frozen=True, slots=True)
class TrailRow:
    """A saved trail, with its path still packed."""

    id: int
    started_at: int  # ms since the epoch, UTC
    ended_at: int
    class_label: str
    points: int
    extent: float
    path: bytes  # decode with ``trafficpi.vision.trails.decode_path``


@dataclass(frozen=True, slots=True)
class UserRow:
    """Someone who can log in, with the hash that their password is checked against."""

    id: int
    username: str
    password_hash: str


def _measured_speeds(event: StopEvent) -> dict[str, Any]:
    """The speeds in metres a second that a calibrated camera measured for a stop, with the
    calibration they came from; nothing at all if none was (so that an uncalibrated pass is stored
    exactly as it always was)."""
    speeds = {
        "min_speed_ms": event.min_speed_ms,
        "max_speed_ms": event.max_speed_ms,
        "line_speed_ms": event.line_speed_ms,
    }
    if all(value < 0 for value in speeds.values()):
        return {}
    return {**speeds, "cal": event.calibration}


def trail_values(settings: TrailSettings) -> dict[str, Any]:
    """Which trails are saved, as the settings they are stored as."""
    return {
        ENABLED_KEY: settings.enabled,
        PEOPLE_KEY: settings.people,
        KEEP_DAYS_KEY: settings.keep_days,
    }


def evidence_values(settings: EvidenceSettings) -> dict[str, Any]:
    """Which evidence is kept, as the settings it is stored as."""
    return {
        ev.ENABLED_KEY: settings.enabled,
        ev.KEEP_DAYS_KEY: settings.keep_days,
        ev.MAX_MB_KEY: settings.max_mb,
        ev.ROLLING_CLIP_HOURS_KEY: settings.rolling_clip_hours,
        ev.DID_NOT_STOP_CLIP_HOURS_KEY: settings.did_not_stop_clip_hours,
        ev.KEEP_ROLLING_KEY: settings.keep_rolling,
        ev.KEEP_DID_NOT_STOP_KEY: settings.keep_did_not_stop,
    }


class ProfileChanged(Exception):
    """Another version of the profile has been saved since the one this was made from."""


class Store:
    """Reads and writes for one camera. Each call is its own short transaction."""

    def __init__(self, engine: Engine, camera_id: str = DEFAULT_CAMERA) -> None:
        self.camera_id = camera_id
        self._engine = engine
        self._sessions = sessionmaker(engine, expire_on_commit=False)

    def close(self) -> None:
        """Close the database connections (the last one folds the WAL file into the database)."""
        self._engine.dispose()

    @contextmanager
    def _session(self) -> Iterator[Session]:
        with self._sessions() as session, session.begin():
            yield session

    def _plain_rows(self, query: Select[*tuple[Any, ...]]) -> list[tuple[Any, ...]]:
        """The rows of a query of columns, as the driver hands them over. For the questions that
        return tens of thousands: SQLAlchemy's own rows take as long again as SQLite's work. Nothing
        is converted on the way, so the query has to ask for numbers and text (no JSON columns)."""
        with self._session() as s:
            cursor = s.connection().execute(query).cursor
            assert cursor is not None  # a SELECT always has one
            return cast("list[tuple[Any, ...]]", cursor.fetchall())

    @contextmanager
    def transaction(self) -> Iterator[Session]:
        """One short transaction on this store's database, for a module that keeps tables of its own
        (the daily email's, ``db/mail_store.py``): committed when the block ends, undone if it
        raises."""
        with self._session() as session:
            yield session

    # --- cameras ---------------------------------------------------------------------------

    def ensure_camera(self, name: str = "Camera", *, now_ms: int | None = None) -> None:
        """Create this store's camera row if it is not there yet."""
        now = WallClock().now_ms() if now_ms is None else now_ms
        with self._session() as s:
            s.execute(
                insert(Camera)
                .values(id=self.camera_id, name=name, created_at=now)
                .on_conflict_do_nothing()
            )

    # --- events and counts -----------------------------------------------------------------

    def record_count(
        self,
        event: CountEvent,
        occurred_at_ms: int,
        *,
        details: dict[str, Any] | None = None,
        evidence_path: str | None = None,
    ) -> int:
        """Store a count event and add it to its minute's totals; returns the event id.

        With a calibrated camera the event also keeps how fast the vehicle was going (``speed_ms``)
        and under which calibration, as its details.
        """
        bucket = occurred_at_ms // 60_000 * 60
        if details is None and event.speed_ms is not None:
            details = {"speed_ms": event.speed_ms, "cal": event.calibration}
        with self._session() as s:
            row = Event(
                camera_id=self.camera_id,
                occurred_at=occurred_at_ms,
                type="count",
                track_id=event.track_id,
                class_label=event.label,
                line_id=event.line_id,
                direction=event.direction,
                details=details,
                evidence_path=evidence_path,
            )
            s.add(row)
            s.execute(
                insert(MinuteCount)
                .values(
                    camera_id=self.camera_id,
                    bucket_start=bucket,
                    line_id=event.line_id,
                    direction=event.direction,
                    class_label=event.label,
                    count=1,
                )
                .on_conflict_do_update(
                    index_elements=[
                        "camera_id",
                        "bucket_start",
                        "line_id",
                        "direction",
                        "class_label",
                    ],
                    set_={"count": MinuteCount.count + 1},
                )
            )
            s.flush()
            return row.id

    def record_stop(
        self, event: StopEvent, occurred_at_ms: int, *, evidence_path: str | None = None
    ) -> int:
        """Store what a vehicle did at a stop sign; returns the event id.

        The sign's id is kept where a count keeps its line's, and the outcome and the numbers
        behind it are the event's details. A stop is not a count, so no totals change.
        """
        with self._session() as s:
            row = Event(
                camera_id=self.camera_id,
                occurred_at=occurred_at_ms,
                type="stop",
                track_id=event.track_id,
                class_label=event.label,
                line_id=event.sign_id,
                direction=None,
                details={
                    "outcome": event.outcome,
                    "hold_s": event.hold_s,
                    "min_speed": event.min_speed,
                    "observed_s": event.observed_s,
                    "max_speed": event.max_speed,
                    **_measured_speeds(event),
                },
                evidence_path=evidence_path,
            )
            s.add(row)
            s.flush()
            return row.id

    def minute_counts(self, start_s: int, end_s: int) -> list[CountRow]:
        """Per-minute totals for minutes starting in ``[start_s, end_s)``, oldest first."""
        m = MinuteCount
        query = (
            select(m.bucket_start, m.line_id, m.direction, m.class_label, m.count)
            .where(m.camera_id == self.camera_id, m.bucket_start >= start_s, m.bucket_start < end_s)
            .order_by(m.bucket_start, m.line_id, m.direction)
        )
        return [CountRow._make(row) for row in self._plain_rows(query)]

    def quarter_counts(self, start_s: int, end_s: int) -> list[CountRow]:
        """Like :meth:`minute_counts`, with the minutes of each quarter of an hour added together
        (``bucket_start`` is the quarter's first second), oldest first.

        Every time zone's offset is a whole number of quarters, so sums by local hour, day or
        weekday need no finer rows, and the database adds them up much faster than we would.
        """
        m = MinuteCount
        quarter = (m.bucket_start - m.bucket_start % QUARTER_S).label("quarter")
        query = (
            select(quarter, m.line_id, m.direction, m.class_label, func.sum(m.count))
            .where(m.camera_id == self.camera_id, m.bucket_start >= start_s, m.bucket_start < end_s)
            .group_by(quarter, m.line_id, m.direction, m.class_label)
            .order_by(quarter, m.line_id, m.direction)
        )
        return [CountRow._make(row) for row in self._plain_rows(query)]

    def line_totals(self, start_s: int, end_s: int) -> dict[str, int]:
        """How many objects each counting line counted in the minutes in ``[start_s, end_s)``."""
        m = MinuteCount
        query = (
            select(m.line_id, func.sum(m.count))
            .where(m.camera_id == self.camera_id, m.bucket_start >= start_s, m.bucket_start < end_s)
            .group_by(m.line_id)
        )
        with self._session() as s:
            return {line: int(total) for line, total in s.execute(query)}

    def recent_events(
        self,
        *,
        limit: int = 50,
        before_id: int | None = None,
        type: str | None = None,
        since_ms: int | None = None,
    ) -> list[EventRow]:
        """Newest first. Pass the last id seen as ``before_id`` to get the next page."""
        query = select(Event).where(Event.camera_id == self.camera_id)
        if type is not None:
            query = query.where(Event.type == type)
        if since_ms is not None:
            query = query.where(Event.occurred_at >= since_ms)
        with self._session() as s:
            query = self._newest_first(s, query, before_id, limit)
            return [_event_row(r) for r in s.execute(query).scalars()]

    def _newest_first(
        self, s: Session, query: Select[Any], before_id: int | None, limit: int
    ) -> Select[Any]:
        """The newest of the events a query asks for, or those before the one with this id.

        By time and then by id, which is the order of both indexes: SQLite reads the page and stops.
        Ordered by the id alone it sorted every event of the type there has ever been, which took
        half a second for the newest ten.
        """
        if before_id is not None:
            at = s.execute(select(Event.occurred_at).where(Event.id == before_id)).scalar()
            if at is None:  # it is gone: ids are given out in order, near enough
                query = query.where(Event.id < before_id)
            else:
                query = query.where(
                    Event.occurred_at <= at, or_(Event.occurred_at < at, Event.id < before_id)
                )
        return query.order_by(Event.occurred_at.desc(), Event.id.desc()).limit(limit)

    def events_after(
        self,
        type: str,
        start_ms: int,
        end_ms: int,
        *,
        after: tuple[int, int] | None = None,
        limit: int = 2_000,
    ) -> list[EventRow]:
        """Events of one type in ``[start_ms, end_ms)``, oldest first, ``limit`` at a time: pass the
        ``(occurred_at, id)`` of the last one seen as ``after`` for the next page. For an export,
        which must not hold a year of rows in memory at once.

        That pair is what the index on the type and the time is ordered by, so each page starts
        where the last one ended. Ordered by id alone, every page sorted the whole range again.
        """
        query = select(Event).where(
            Event.camera_id == self.camera_id,
            Event.type == type,
            Event.occurred_at >= (start_ms if after is None else after[0]),
            Event.occurred_at < end_ms,
        )
        if after is not None:
            query = query.where(or_(Event.occurred_at > after[0], Event.id > after[1]))
        with self._session() as s:
            rows = s.execute(query.order_by(Event.occurred_at, Event.id).limit(limit)).scalars()
            return [_event_row(r) for r in rows]

    # --- stops: what vehicles did at stop signs, and what a person made of it -------------------

    def stops_between(
        self,
        start_ms: int,
        end_ms: int,
        *,
        outcomes: Collection[str] | None = None,
        review: str | None = None,
        sign: str | None = None,
        limit: int = 50,
        before_id: int | None = None,
    ) -> list[EventRow]:
        """Stop events in ``[start_ms, end_ms)``, newest first.

        ``review`` is "unreviewed", "confirmed" or "false_positive", or "counted" for every pass
        that has not been called a false alarm (None: whichever, false alarms included). Pass the
        last id seen as ``before_id`` to get the next page.
        """
        query = select(Event).where(
            Event.camera_id == self.camera_id,
            Event.type == "stop",
            Event.occurred_at >= start_ms,
            Event.occurred_at < end_ms,
        )
        if outcomes is not None:
            query = query.where(Event.details["outcome"].as_string().in_(list(outcomes)))
        if review == "unreviewed":
            query = query.where(Event.review.is_(None))
        elif review == "counted":
            # SQL's "not equal" is not true for a missing review, so the missing ones are named.
            query = query.where(or_(Event.review.is_(None), Event.review != "false_positive"))
        elif review is not None:
            query = query.where(Event.review == review)
        if sign is not None:
            query = query.where(Event.line_id == sign)
        with self._session() as s:
            query = self._newest_first(s, query, before_id, limit)
            return [_event_row(r) for r in s.execute(query).scalars()]

    def stop_summary(self, start_ms: int, end_ms: int) -> dict[str, dict[str, int]]:
        """For each outcome, how many stop events in the range, and how many are confirmed, marked
        as false positives, or not looked at yet. Every outcome is there, with zeros if need be."""
        outcome = Event.details["outcome"].as_string()
        with self._session() as s:
            rows = s.execute(
                select(outcome, Event.review, func.count(Event.id))
                .where(
                    Event.camera_id == self.camera_id,
                    Event.type == "stop",
                    Event.occurred_at >= start_ms,
                    Event.occurred_at < end_ms,
                )
                .group_by(outcome, Event.review)
            ).all()
        totals = {
            name: {"total": 0, "confirmed": 0, "false_positive": 0, "unreviewed": 0}
            for name in STOP_OUTCOMES
        }
        for name, review, count in rows:
            if name not in totals:
                continue  # an outcome that a newer version knew of
            totals[name]["total"] += count
            totals[name][review or "unreviewed"] += count
        return totals

    def stop_rows(
        self,
        start_ms: int,
        end_ms: int,
        *,
        sign: str | None = None,
        any_calibration: bool = False,
    ) -> list[StopStatRow]:
        """Every stop event in ``[start_ms, end_ms)`` (of one stop sign, if given), as the few
        fields that sums over them need; oldest first. Events without a recognised outcome are
        left to the caller to ignore.

        The speeds in metres a second that were measured under another calibration than the one
        in force now (``current_calibration``) are left out, as if they had not been measured:
        after the rectangle has been corrected, the figures must not be a mixture of the map that
        was wrong and the one that is right. ``any_calibration`` keeps them.
        """
        details = Event.details
        current = self.current_calibration()

        def number(key: str, missing: float = -1.0) -> ColumnElement[float]:
            """A number in the event's details, or ``missing`` if it is not there."""
            return func.coalesce(details[key].as_float(), missing)

        def in_force(key: str) -> ColumnElement[float]:
            """A speed, or -1 if there is none or it was measured under another calibration."""
            if any_calibration:
                return number(key)
            if current is None:
                return literal(-1.0)
            return case((details["cal"].as_string() == current, number(key)), else_=-1.0)

        query = (
            select(  # in the order of StopStatRow's fields, ready to be one
                Event.occurred_at,
                func.coalesce(Event.class_label, ""),
                func.coalesce(Event.line_id, ""),
                func.coalesce(details["outcome"].as_string(), ""),
                Event.review,
                number("hold_s", 0.0),
                number("min_speed"),
                number("observed_s", 0.0),
                number("max_speed"),
                in_force("min_speed_ms"),
                in_force("max_speed_ms"),
                in_force("line_speed_ms"),
                func.coalesce(details["cal"].as_string(), ""),
            )
            .where(
                Event.camera_id == self.camera_id,
                Event.type == "stop",
                Event.occurred_at >= start_ms,
                Event.occurred_at < end_ms,
            )
            .order_by(Event.occurred_at, Event.id)
        )
        if sign is not None:
            query = query.where(Event.line_id == sign)
        return [StopStatRow._make(row) for row in self._plain_rows(query)]

    def speed_rows(self, start_ms: int, end_ms: int, *, line: str | None = None) -> list[SpeedRow]:
        """Every count in ``[start_ms, end_ms)`` that has a measured speed (of one counting line, if
        given), oldest first. A count made before the camera was calibrated, or whose speed could
        not be believed, has none and is not here."""
        details = Event.details
        speed = details["speed_ms"].as_float()
        query = (
            select(  # in the order of SpeedRow's fields, ready to be one
                Event.occurred_at,
                func.coalesce(Event.class_label, ""),
                func.coalesce(Event.line_id, ""),
                func.coalesce(Event.direction, 0),
                speed,
                func.coalesce(details["cal"].as_string(), ""),
            )
            .where(
                Event.camera_id == self.camera_id,
                Event.type == "count",
                Event.occurred_at >= start_ms,
                Event.occurred_at < end_ms,
                speed.is_not(None),
            )
            .order_by(Event.occurred_at, Event.id)
        )
        if line is not None:
            query = query.where(Event.line_id == line)
        return [SpeedRow._make(row) for row in self._plain_rows(query)]

    def current_calibration(self) -> str | None:
        """The name (``GroundCalibration.id``) of the speed calibration in the saved profile; None
        if it has none or cannot be read. A speed is used by the sums only if it was measured under
        this one."""
        stored = self.get_profile()
        if stored is None:
            return None
        try:
            calibration = parse_profile(stored[0]).calibration
        except ProfileError:
            return None
        if calibration is None:
            return None
        corners = [(float(x), float(y)) for x, y in calibration.corners]
        return calibration_id(corners, calibration.width_m, calibration.length_m)

    def first_stop_ms(self, *, sign: str | None = None) -> int | None:
        """When the earliest stop event happened (of one stop sign, if given); None if none has."""
        query = select(func.min(Event.occurred_at)).where(
            Event.camera_id == self.camera_id, Event.type == "stop"
        )
        if sign is not None:
            query = query.where(Event.line_id == sign)
        with self._session() as s:
            return s.execute(query).scalar_one_or_none()

    def first_count_s(self) -> int | None:
        """The earliest minute with a count, in seconds since the epoch; None if there is none."""
        with self._session() as s:
            return s.execute(
                select(func.min(MinuteCount.bucket_start)).where(
                    MinuteCount.camera_id == self.camera_id
                )
            ).scalar_one_or_none()

    def stop_event(self, event_id: int) -> EventRow | None:
        """One stop event, or None if there is no such one (a count has no evidence to show)."""
        with self._session() as s:
            row = s.execute(
                select(Event).where(
                    Event.id == event_id, Event.camera_id == self.camera_id, Event.type == "stop"
                )
            ).scalar_one_or_none()
            return None if row is None else _event_row(row)

    def stop_outcomes(self, event_ids: Collection[int]) -> dict[int, str]:
        """The outcome of each of these stop events (those that exist and have one)."""
        found: dict[int, str] = {}
        with self._session() as s:
            for ids in batched(
                event_ids, MAX_BOUND_VALUES, strict=False
            ):  # SQLite limits a statement's values
                rows = s.execute(
                    select(Event.id, Event.details["outcome"].as_string()).where(
                        Event.camera_id == self.camera_id,
                        Event.type == "stop",
                        Event.id.in_(ids),
                    )
                )
                found.update((event_id, name) for event_id, name in rows if name is not None)
        return found

    def attach_evidence(self, event_id: int, snapshot: str | None, clip: str | None) -> bool:
        """Record where the picture and the clip of a stop event were written (paths relative to
        the data directory; None for one that was not made). False if there is no such event."""
        with self._session() as s:
            row = s.execute(
                select(Event).where(
                    Event.id == event_id, Event.camera_id == self.camera_id, Event.type == "stop"
                )
            ).scalar_one_or_none()
            if row is None:
                return False
            details = dict(row.details or {})
            if clip is None:
                details.pop("clip", None)
            else:
                details["clip"] = clip
            row.evidence_path = snapshot
            row.details = details  # a new dict: a change inside the old one would not be saved
            return True

    def review_stop(
        self, event_id: int, state: str | None, *, now_ms: int | None = None
    ) -> EventRow | None:
        """Record what a person made of a stop event (None takes it back to not looked at).

        Returns the event as it is now, or None if there is no such stop event.
        """
        if state is not None and state not in REVIEW_STATES:
            raise ValueError(f"a review is one of {', '.join(REVIEW_STATES)}, or nothing")
        with self._session() as s:
            row = s.execute(
                select(Event).where(
                    Event.id == event_id,
                    Event.camera_id == self.camera_id,
                    Event.type == "stop",
                )
            ).scalar_one_or_none()
            if row is None:
                return None
            row.review = state
            row.reviewed_at = None if state is None else (now_ms or WallClock().now_ms())
            s.flush()
            return _event_row(row)

    def event_count(self) -> int:
        """How many events this camera has, of every type."""
        with self._session() as s:
            return s.execute(
                select(func.count(Event.id)).where(Event.camera_id == self.camera_id)
            ).scalar_one()

    # --- trails ----------------------------------------------------------------------------

    def add_trails(self, trails: Sequence[FinishedTrail]) -> None:
        """Store finished trails, all in one transaction."""
        if not trails:
            return
        with self._session() as s:
            s.add_all(
                Trail(
                    camera_id=self.camera_id,
                    started_at=t.started_at,
                    ended_at=t.ended_at,
                    class_label=t.label,
                    points=t.points,
                    extent=t.extent,
                    path=t.path,
                )
                for t in trails
            )

    def trails_between(
        self,
        start_ms: int,
        end_ms: int,
        *,
        labels: Collection[str] | None = None,
        limit: int = 20_000,
        every: int = 1,
    ) -> list[TrailRow]:
        """Trails that began in ``[start_ms, end_ms)``, oldest first, at most ``limit`` of them.

        ``every`` thins them out: 3 keeps every third one of those that match (the 3rd, the 6th,
        and so on), spread over the whole range, which is fairer than keeping the first ``limit``.
        """
        wanted = [
            Trail.camera_id == self.camera_id,
            Trail.started_at >= start_ms,
            Trail.started_at < end_ms,
        ]
        if labels is not None:
            wanted.append(Trail.class_label.in_(list(labels)))
        if every > 1:
            # Numbered by id only, so that the paths are read for the chosen ones alone.
            numbered = (
                select(
                    Trail.id.label("id"),
                    func.row_number().over(order_by=(Trail.started_at, Trail.id)).label("n"),
                )
                .where(*wanted)
                .subquery()
            )
            query = (
                select(Trail)
                .join(numbered, numbered.c.id == Trail.id)
                .where(numbered.c.n % every == 0)
                .order_by(numbered.c.n)
            )
        else:
            query = select(Trail).where(*wanted).order_by(Trail.started_at, Trail.id)
        with self._session() as s:
            rows = s.execute(query.limit(limit)).scalars()
            return [
                TrailRow(r.id, r.started_at, r.ended_at, r.class_label, r.points, r.extent, r.path)
                for r in rows
            ]

    def trail_count(
        self,
        start_ms: int | None = None,
        end_ms: int | None = None,
        *,
        labels: Collection[str] | None = None,
    ) -> int:
        """How many trails began in ``[start_ms, end_ms)`` (open ended when a bound is None)."""
        query = select(func.count(Trail.id)).where(Trail.camera_id == self.camera_id)
        if start_ms is not None:
            query = query.where(Trail.started_at >= start_ms)
        if end_ms is not None:
            query = query.where(Trail.started_at < end_ms)
        if labels is not None:
            query = query.where(Trail.class_label.in_(list(labels)))
        with self._session() as s:
            return s.execute(query).scalar_one()

    def trail_times(self, start_ms: int, end_ms: int) -> list[tuple[int, str]]:
        """When each trail in ``[start_ms, end_ms)`` began, and of what kind (no paths: cheap)."""
        with self._session() as s:
            rows = s.execute(
                select(Trail.started_at, Trail.class_label).where(
                    Trail.camera_id == self.camera_id,
                    Trail.started_at >= start_ms,
                    Trail.started_at < end_ms,
                )
            ).all()
            return [(started, label) for started, label in rows]

    def trail_extent(self) -> tuple[int, int] | None:
        """When the first and the last stored trail began; None if there are none."""
        with self._session() as s:
            first, last = s.execute(
                select(func.min(Trail.started_at), func.max(Trail.started_at)).where(
                    Trail.camera_id == self.camera_id
                )
            ).one()
            return None if first is None else (first, last)

    # --- machine health, a row a minute ---------------------------------------------------------

    def add_health(self, rows: Sequence[HealthRow]) -> None:
        """Store minutes of health; a minute that is already there is replaced."""
        if not rows:
            return
        values = [
            {
                "camera_id": self.camera_id,
                "minute_start": r.minute_start,
                "temp_c_max": r.temp_c_max,
                "cpu_percent": r.cpu_percent,
                "fps_mean": r.fps_mean,
                "fps_min": r.fps_min,
                "throttled": r.throttled,
                "samples": r.samples,
                "camera_ok_samples": r.camera_ok_samples,
            }
            for r in rows
        ]
        statement = insert(HealthSample).values(values)
        replaced = {
            c.name: statement.excluded[c.name]
            for c in HealthSample.__table__.columns
            if not c.primary_key
        }
        with self._session() as s:
            s.execute(
                statement.on_conflict_do_update(
                    index_elements=["camera_id", "minute_start"], set_=replaced
                )
            )

    def health_count(self) -> int:
        """How many minutes of health this camera has."""
        with self._session() as s:
            return s.execute(
                select(func.count())
                .select_from(HealthSample)
                .where(HealthSample.camera_id == self.camera_id)
            ).scalar_one()

    def first_health_s(self) -> int | None:
        """The earliest minute with a health row, in seconds since the epoch; None if none yet."""
        with self._session() as s:
            return s.execute(
                select(func.min(HealthSample.minute_start)).where(
                    HealthSample.camera_id == self.camera_id
                )
            ).scalar_one_or_none()

    def health_between(self, from_s: int, to_s: int) -> list[HealthRow]:
        """The minutes that began from ``from_s`` up to ``to_s`` (not included), oldest first."""
        h = HealthSample
        query = (
            select(*(getattr(h, name) for name in HealthRow._fields))
            .where(h.camera_id == self.camera_id, h.minute_start >= from_s, h.minute_start < to_s)
            .order_by(h.minute_start)
        )
        return [HealthRow._make(row) for row in self._plain_rows(query)]

    def delete_health_before(self, cutoff_s: int, *, limit: int = 2_000) -> int:
        """Delete up to ``limit`` minutes older than ``cutoff_s``; returns how many went."""
        oldest = (
            select(HealthSample.minute_start)
            .where(HealthSample.camera_id == self.camera_id, HealthSample.minute_start < cutoff_s)
            .order_by(HealthSample.minute_start)
            .limit(limit)
        )
        with self._session() as s:
            result = cast(
                "CursorResult[Any]",
                s.execute(
                    delete(HealthSample).where(
                        HealthSample.camera_id == self.camera_id,
                        HealthSample.minute_start.in_(oldest),
                    )
                ),
            )
            return result.rowcount

    def delete_trails_before(self, cutoff_ms: int, *, limit: int = 2_000) -> int:
        """Delete up to ``limit`` trails that ended before ``cutoff_ms``; returns how many went.

        A limit keeps each transaction short, so that the camera loop, which writes counts to the
        same file, is never made to wait for a big clean-up: call it again while it returns
        ``limit``.
        """
        # A trail cannot end before it began, so those that ended before the cutoff began before
        # it too: saying so lets the index on the start find them without reading the whole table.
        oldest = (
            select(Trail.id)
            .where(
                Trail.camera_id == self.camera_id,
                Trail.started_at < cutoff_ms,
                Trail.ended_at < cutoff_ms,
            )
            .order_by(Trail.started_at)
            .limit(limit)
        )
        with self._session() as s:
            result = cast("CursorResult[Any]", s.execute(delete(Trail).where(Trail.id.in_(oldest))))
            return result.rowcount

    def get_trail_settings(self) -> TrailSettings:
        """Which trails are saved and for how long; what is stored but unusable is ignored."""
        keep = self.get_setting(KEEP_DAYS_KEY, DEFAULT_KEEP_DAYS)
        usable = isinstance(keep, int) and not isinstance(keep, bool) and 1 <= keep <= MAX_KEEP_DAYS
        return TrailSettings(
            enabled=self.get_setting(ENABLED_KEY, True) is not False,
            people=self.get_setting(PEOPLE_KEY, False) is True,
            keep_days=keep if usable else DEFAULT_KEEP_DAYS,
        )

    def set_trail_settings(self, settings: TrailSettings) -> None:
        """Keep all of them together, for the vision service to read when it is told to reload."""
        self.set_settings(trail_values(settings))

    def get_evidence_settings(self) -> EvidenceSettings:
        """Whether evidence is kept, how long and how much; unusable stored values are ignored."""

        def whole(key: str, default: int, low: int, high: int) -> int:
            """A stored whole number within these limits, or the default."""
            value = self.get_setting(key, default)
            usable = isinstance(value, int) and not isinstance(value, bool) and low <= value <= high
            return value if usable else default

        return EvidenceSettings(
            enabled=self.get_setting(ev.ENABLED_KEY, True) is not False,
            keep_days=whole(ev.KEEP_DAYS_KEY, ev.DEFAULT_KEEP_DAYS, 1, ev.MAX_KEEP_DAYS),
            max_mb=whole(ev.MAX_MB_KEY, ev.DEFAULT_MAX_MB, ev.MIN_MAX_MB, ev.MAX_MAX_MB),
            rolling_clip_hours=whole(
                ev.ROLLING_CLIP_HOURS_KEY, ev.DEFAULT_ROLLING_CLIP_HOURS, 1, ev.MAX_CLIP_HOURS
            ),
            did_not_stop_clip_hours=whole(
                ev.DID_NOT_STOP_CLIP_HOURS_KEY,
                ev.DEFAULT_DID_NOT_STOP_CLIP_HOURS,
                1,
                ev.MAX_CLIP_HOURS,
            ),
            # only a plain "no" turns one off, so that a damaged value never costs the owner the
            # evidence they asked for
            keep_rolling=self.get_setting(ev.KEEP_ROLLING_KEY, True) is not False,
            keep_did_not_stop=self.get_setting(ev.KEEP_DID_NOT_STOP_KEY, True) is not False,
        )

    def set_evidence_settings(self, settings: EvidenceSettings) -> None:
        """Keep all of them together, for the vision service to read when it is told to reload."""
        self.set_settings(evidence_values(settings))

    def get_stop_hours(self) -> StopHours:
        """When stop signs are judged; nothing usable stored is no limit at all."""
        return read_stop_hours(self.get_setting)

    def set_stop_hours(self, hours: StopHours) -> None:
        """Keep both limits together. A place that is not given is stored as null, over any there
        was.
        """
        self.set_settings(
            {
                sh.DAYLIGHT_KEY: hours.daylight,
                sh.LATITUDE_KEY: hours.latitude,
                sh.LONGITUDE_KEY: hours.longitude,
                sh.BEFORE_SUNRISE_KEY: hours.before_sunrise_min,
                sh.AFTER_SUNSET_KEY: hours.after_sunset_min,
                sh.CLOCK_KEY: hours.clock,
                sh.RANGES_KEY: ranges_as_stored(hours.ranges),
                sh.DAYS_KEY: sorted(hours.days),
            }
        )

    # --- settings and profile --------------------------------------------------------------

    def get_setting(self, key: str, default: Any = None) -> Any:
        """What is stored under ``key``, or ``default`` if nothing is. A stored null is None, not
        the default.
        """
        with self._session() as s:
            row = s.get(Setting, key)
            return default if row is None else row.value

    def set_setting(self, key: str, value: Any) -> None:
        """Save one setting in a transaction of its own (``set_settings`` saves several in one)."""
        self.set_settings({key: value})

    def set_settings(self, values: Mapping[str, Any]) -> None:
        """Save several settings together: whoever reads them has all of the new ones or none."""
        with self._session() as s:
            for key, value in values.items():
                s.execute(
                    insert(Setting)
                    .values(key=key, value=value)
                    .on_conflict_do_update(index_elements=["key"], set_={"value": value})
                )

    def get_profile(self) -> tuple[dict[str, Any], int] | None:
        """The camera's configuration document and its version, or None if none was saved."""
        with self._session() as s:
            row = s.get(Profile, self.camera_id)
            return None if row is None else (row.document, row.version)

    def set_profile(
        self,
        document: dict[str, Any],
        *,
        now_ms: int | None = None,
        base_version: int | None = None,
    ) -> int:
        """Save the configuration document; returns the new version.

        ``base_version`` is the version the document was made from (0: none was saved). If another
        is there by now, nothing is saved and ``ProfileChanged`` is raised; None saves over it.
        """
        now = WallClock().now_ms() if now_ms is None else now_ms
        with self._session() as s:
            # First a write, so that two that come together take turns: SQLite's transactions
            # begin by reading, and both would read the same version.
            s.execute(
                update(Profile)
                .where(Profile.camera_id == self.camera_id)
                .values(version=Profile.version)
            )
            row = s.get(Profile, self.camera_id)
            if base_version is not None and base_version != (0 if row is None else row.version):
                raise ProfileChanged
            if row is None:
                s.add(
                    Profile(camera_id=self.camera_id, document=document, version=1, updated_at=now)
                )
                return 1
            row.document, row.version, row.updated_at = document, row.version + 1, now
            return row.version

    # --- users -----------------------------------------------------------------------------

    def create_user(self, username: str, password_hash: str, *, now_ms: int | None = None) -> int:
        """Add someone who can log in, and return their id; a name that is taken is an
        ``IntegrityError``.
        """
        now = WallClock().now_ms() if now_ms is None else now_ms
        with self._session() as s:
            user = User(username=username, password_hash=password_hash, created_at=now)
            s.add(user)
            s.flush()
            return user.id

    def get_user(self, username: str) -> UserRow | None:
        """The user with exactly this name, or None."""
        with self._session() as s:
            user = s.execute(select(User).where(User.username == username)).scalar_one_or_none()
            return None if user is None else UserRow(user.id, user.username, user.password_hash)

    def set_password_hash(self, username: str, password_hash: str) -> bool:
        """Give a user a new password hash; False if there is no such user."""
        with self._session() as s:
            user = s.execute(select(User).where(User.username == username)).scalar_one_or_none()
            if user is None:
                return False
            user.password_hash = password_hash
            return True

    def user_count(self) -> int:
        """How many people can log in; 0 until the first account is made."""
        with self._session() as s:
            return s.execute(select(func.count(User.id))).scalar_one()

    def usernames(self) -> list[str]:
        """Who can log in, in alphabetical order (never their password hashes)."""
        with self._session() as s:
            return list(s.execute(select(User.username).order_by(User.username)).scalars())


def open_store(data_dir: Path, *, busy_timeout_ms: int = BUSY_TIMEOUT_MS) -> Store:
    """The store for the database in ``data_dir``, created and migrated as needed.

    Both services call this at start-up; migrations take turns (see ``upgrade_to_head``).
    ``busy_timeout_ms`` is how long a write waits for another that is going on, once the store is
    open; the opening itself waits as long as ever.
    """
    ensure_private_dir(data_dir)
    path = data_dir / "trafficpi.db"
    engine = create_db_engine(path)
    upgrade_to_head(engine)
    Store(engine).ensure_camera()
    if busy_timeout_ms != BUSY_TIMEOUT_MS:
        engine.dispose()
        engine = create_db_engine(path, busy_timeout_ms=busy_timeout_ms)
    return Store(engine)
