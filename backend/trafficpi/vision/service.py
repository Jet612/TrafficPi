"""The vision service: camera, detector, tracker and rules, writing what they find to the database.

The loop in :class:`VisionService` does only the vision work. Everything a viewer needs (boxes,
status, the latest frame) is published to a :class:`LiveState` that the web server thread reads;
encoding preview images and talking to browsers never happens on the camera loop.
"""

from __future__ import annotations

import logging
import threading
import time
from collections import deque
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, tzinfo
from pathlib import Path
from typing import Any

import numpy as np
from sqlalchemy.exc import OperationalError

from trafficpi.core.clock import WallClock, resolve_timezone
from trafficpi.core.coco import PERSON_CLASS_ID
from trafficpi.core.detection_settings import DETECT_PEOPLE_KEY, people_wanted
from trafficpi.core.evidence_settings import MIN_FREE_BYTES, EvidenceSettings
from trafficpi.core.paths import evidence_dir, reference_file
from trafficpi.core.profile import Profile, ProfileError, empty_profile, parse_profile
from trafficpi.core.speed import pass_speeds_phrase
from trafficpi.core.stop_hours import (
    CLOCK_KEY,
    DAYLIGHT_KEY,
    StopHours,
    describe_hours,
    judging_at,
    next_change_ms,
)
from trafficpi.core.trail_settings import DEFAULT_KEEP_DAYS
from trafficpi.db.store import Store
from trafficpi.vision import evidence as evidence_module
from trafficpi.vision.detector import Detector
from trafficpi.vision.drift import DriftMonitor, shape_points
from trafficpi.vision.engine import EngineResult, TrafficEngine
from trafficpi.vision.evidence import EvidenceFiles, EvidenceJob, EvidenceRecorder
from trafficpi.vision.health import HealthRecorder, HealthRow
from trafficpi.vision.metrics import SystemSample, SystemSampler, decode_throttled
from trafficpi.vision.profile import DEFAULT_ASPECT, compile_profile
from trafficpi.vision.profile import calibration as compiled_calibration
from trafficpi.vision.rules import CountEvent, CountingRule, Rule, StopEvent, StopSign, StopSignRule
from trafficpi.vision.shutdown import StopRequest
from trafficpi.vision.sources import EndOfStream, Frame, FrameSource
from trafficpi.vision.speedmeter import SpeedMeter
from trafficpi.vision.tracker import ByteTracker, TrackerConfig, TrackUpdate
from trafficpi.vision.trails import FinishedTrail, TrailConfig, TrailRecorder, trail_classes

log = logging.getLogger("trafficpi.vision")

MAX_PENDING_WRITES = 1000
EVENT_RETRY_S = 5.0  # after a failed write of an event, wait this long before trying again
# An event that the database refuses this often, for a reason that is not the database being busy or
# away, is not one it will ever take: it is given up, so that those after it are not held up too.
MAX_EVENT_TRIES = 5
# How long a write on the camera loop waits for another program's: what is refused is kept and tried
# again, and five seconds of waiting are a hundred and fifty frames.
LOOP_BUSY_TIMEOUT_MS = 250
RELOAD_RETRY_S = 5.0  # after the settings or the profile could not be read
MAX_PENDING_TRAILS = 2000
TRAIL_RETRY_S = 5.0  # after a failed write, wait this long before trying again
MAX_PENDING_HEALTH = 2_000  # minutes of health kept in memory while the database is away
HEALTH_RETRY_S = 5.0
HEALTH_KEEP_DAYS = 30  # how long a minute of health is kept
CLEANUP_RETRY_S = 600.0
TRAIL_CLEANUP_CHUNK = 2000  # trails deleted in one transaction
TRAIL_CLEANUP_CHUNKS_PER_PASS = 5  # so that a big backlog never holds up the camera loop


class CameraUnavailable(RuntimeError):
    """The camera could not be brought back within ``ServiceConfig.camera_giveup_s``, or did not
    stop within ``ServiceConfig.camera_stop_timeout_s``."""


@dataclass(frozen=True, slots=True)
class ServiceConfig:
    """How the service paces itself. The defaults are what it runs with, but for
    ``clean_up_on_thread``, which the command line turns on.
    """

    metrics_every_s: float = 5.0  # how often CPU, memory and temperature are sampled
    recent_events: int = 30  # how many count events the live view remembers
    fps_smoothing: float = 0.1  # weight of the newest frame in the frame-rate average
    camera_retry_s: float = 5.0  # pause before trying again to start a camera that failed
    # After this long without a working camera the service stops with CameraUnavailable, so that
    # a supervisor (systemd) restarts the whole process. Starting afresh also resets libcamera,
    # and bounds what Picamera2 leaks (a file descriptor) on every failed attempt.
    camera_giveup_s: float = 300.0
    # A camera that has not stopped after this long never will: on 2026-10-09 Picamera2's stop()
    # hung for good and the watchdog restarted the service a minute later. Giving up at once
    # (CameraUnavailable, the same way out as above) saves most of that minute of counting.
    camera_stop_timeout_s: float = 10.0
    trail_cleanup_every_s: float = (
        6 * 3600.0
    )  # how often trails older than the owner wants are deleted
    evidence_cleanup_every_s: float = 600.0  # and evidence that is too old or too much
    # Whether that deleting has a thread of its own, as it does in the running service. There are
    # some ten thousand files to look at and it takes a third of a second, ten frames, in which the
    # stop-sign rule would see a break in every vehicle's track. Off here, so that a test sees what
    # was deleted at once, and because a database in memory has one connection for every thread.
    clean_up_on_thread: bool = False
    # The loop counts as stuck when it has not moved for this long (see VisionService.alive). It
    # has to be longer than the slowest thing the loop legitimately waits for: a read gives up
    # after 5 s, starting the camera takes a few, a clean-up pass or a busy database a few more.
    stall_after_s: float = 30.0


class LiveState:
    """What the vision service currently sees, shared with the web server thread.

    The loop calls the ``set_*`` and ``publish_*`` methods; the server calls :meth:`snapshot`,
    :meth:`latest_frame` and :meth:`wait_for_frame`. All of it is guarded by one lock held only
    for brief copies.
    """

    def __init__(self, recent_events: int = 30, stale_after_s: float = 5.0) -> None:
        self._condition = threading.Condition()
        self._stale_after_s = stale_after_s
        self._last_frame_at = 0.0  # time.monotonic() when the newest frame arrived
        self._started = time.monotonic()
        self._frame_index = -1
        self._image: np.ndarray | None = None
        self._frame_seq = 0
        self._updated_ms = 0
        self._fps = 0.0
        self._tracks: list[dict[str, Any]] = []
        self._events: deque[dict[str, Any]] = deque(maxlen=recent_events)
        self._lines: list[dict[str, Any]] = []
        self._zones: list[dict[str, Any]] = []
        self._stop_signs: list[dict[str, Any]] = []
        self._calibration: dict[str, Any] | None = None
        self._profile_error: str | None = None
        self._system: dict[str, Any] = {}
        self._drift: dict[str, Any] = {}
        self._camera_ok = False
        self._camera_error: str | None = None
        self._profile_version = 0
        self._detector: str = ""
        self._accelerator: dict[str, Any] = {}

    # --- written by the vision loop ---------------------------------------------------------

    def publish_frame(
        self,
        frame: Frame,
        tracks: Sequence[TrackUpdate],
        updated_ms: int,
        fps: float,
    ) -> None:
        """A frame has been worked on: its picture and its tracks are the newest, and the camera
        works. Whoever waits for a frame is woken. ``updated_ms`` is when it was taken.
        """
        snapshot = [_track_json(t) for t in tracks]
        with self._condition:
            self._frame_index = frame.index
            self._image = frame.image
            self._frame_seq += 1
            self._last_frame_at = time.monotonic()
            self._updated_ms = updated_ms
            self._fps = fps
            self._tracks = snapshot
            self._camera_ok, self._camera_error = True, None
            self._condition.notify_all()

    def add_event(self, event: CountEvent, occurred_at_ms: int) -> None:
        """Put a count at the head of the list that the live view shows."""
        with self._condition:
            self._events.appendleft(
                {
                    "t": occurred_at_ms,
                    "line": event.line_id,
                    "direction": event.direction,
                    "class": event.label,
                    "track": event.track_id,
                }
            )

    def set_profile(self, profile: Profile, version: int) -> None:
        """Publish the lines and zones now in use, and clear any earlier complaint about them."""
        zones = (
            ("detection", profile.detection_zones),
            ("exclusion", profile.exclusion_zones),
        )
        with self._condition:
            self._lines = [
                {"id": c.id, "name": c.name, "a": list(c.a), "b": list(c.b)} for c in profile.lines
            ]
            self._zones = [
                {"id": z.id, "name": z.name, "kind": kind, "points": [list(p) for p in z.points]}
                for kind, group in zones
                for z in group
            ]
            self._stop_signs = [
                {
                    "id": s.id,
                    "name": s.name,
                    "approach": [list(p) for p in s.approach],
                    "a": list(s.a),
                    "b": list(s.b),
                    "direction": s.direction,
                }
                for s in profile.stop_signs
            ]
            self._calibration = (
                None
                if profile.calibration is None
                else {
                    "corners": [list(c) for c in profile.calibration.corners],
                    "width_m": profile.calibration.width_m,
                    "length_m": profile.calibration.length_m,
                }
            )
            self._profile_version = version
            self._profile_error = None

    def set_profile_error(self, message: str) -> None:
        """Say that the saved profile cannot be used (whatever was in use stays in use)."""
        with self._condition:
            self._profile_error = message

    def set_system(self, sample: SystemSample) -> None:
        """Publish a reading of the machine."""
        now, since = (
            decode_throttled(sample.throttled) if sample.throttled is not None else ([], [])
        )
        with self._condition:
            self._system = {
                "cpu_cores": round(sample.process_cores, 2),
                "cpu_percent": round(sample.total_percent, 1),
                "rss_mb": round(sample.rss_mb, 1),
                "soc_temp_c": None if sample.soc_temp_c is None else round(sample.soc_temp_c, 1),
                "throttled_now": now,
                "throttled_since_boot": since,
            }

    def set_drift(self, status: dict[str, Any]) -> None:
        """Publish what the camera-drift check has found (see :class:`DriftMonitor.status`)."""
        with self._condition:
            self._drift = dict(status)

    def set_camera_error(self, message: str) -> None:
        """Say that the camera does not work, and why; the next frame takes it back."""
        with self._condition:
            self._camera_ok, self._camera_error = False, message
            self._condition.notify_all()

    def set_detector(self, name: str) -> None:
        """The name of the model in use, told once at start."""
        with self._condition:
            self._detector = name

    def set_accelerator(self, info: dict[str, Any]) -> None:
        """What is known about the chip (architecture, firmware, model), told once at start."""
        with self._condition:
            self._accelerator = dict(info)

    def update_accelerator(self, *, inference_ms: float, inference_p95_ms: float) -> None:
        """How long inference has been taking lately, in milliseconds (tenths are enough)."""
        with self._condition:
            self._accelerator["inference_ms"] = round(inference_ms, 1)
            self._accelerator["inference_p95_ms"] = round(inference_p95_ms, 1)

    # --- read by the web server -------------------------------------------------------------

    def camera_and_fps(self) -> tuple[bool, float]:
        """Whether the camera works now (a stuck wait for frames is not working), and how fast."""
        with self._condition:
            ok = self._camera_ok and time.monotonic() - self._last_frame_at <= self._stale_after_s
            return ok, (self._fps if ok else 0.0)

    def snapshot(self) -> dict[str, Any]:
        """All of it as plain data, ready to be sent as JSON. A camera that has been silent for too
        long is said to be away, whatever the loop last said.
        """
        with self._condition:
            camera_ok, camera_error, fps = self._camera_ok, self._camera_error, self._fps
            silent_s = time.monotonic() - self._last_frame_at
            if camera_ok and silent_s > self._stale_after_s:
                # The loop is stuck waiting on the camera, so it cannot say so itself.
                camera_ok, camera_error = False, f"no frames for {silent_s:.0f} s"
            if not camera_ok:
                fps = 0.0
            return {
                "uptime_s": round(time.monotonic() - self._started, 1),
                "updated_ms": self._updated_ms,
                "frame": self._frame_index,
                "fps": round(fps, 1),
                "camera": {"ok": camera_ok, "error": camera_error},
                "detector": self._detector,
                "accelerator": dict(self._accelerator),
                "profile_version": self._profile_version,
                "profile_error": self._profile_error,
                "lines": list(self._lines),
                "zones": list(self._zones),
                "stop_signs": list(self._stop_signs),
                "calibration": self._calibration,
                "tracks": list(self._tracks),
                "events": list(self._events),
                "system": dict(self._system),
                "drift": dict(self._drift),
            }

    def latest_frame(self) -> tuple[int, np.ndarray | None]:
        """The sequence number and image of the newest frame (an RGB array, not to be modified)."""
        with self._condition:
            return self._frame_seq, self._image

    def wait_for_frame(self, after_seq: int, timeout: float = 2.0) -> tuple[int, np.ndarray | None]:
        """Block until a frame newer than ``after_seq`` exists, or ``timeout`` passes."""
        with self._condition:
            self._condition.wait_for(lambda: self._frame_seq > after_seq, timeout)
            return self._frame_seq, self._image


def _track_json(track: TrackUpdate) -> dict[str, Any]:
    """A track as the live view gets it: the box in fractions of the picture, the velocity in
    fractions a second, and the speed (metres a second) only if there is one.
    """
    found = {
        "id": track.id,
        "label": track.label,
        "score": round(track.score, 3),
        "box": [round(v, 4) for v in track.box],
        "velocity": [round(v, 4) for v in track.velocity],
        "confirmed": track.confirmed,
    }
    if track.speed_ms is not None:  # only a calibrated camera, and only when it can be believed
        found["speed_ms"] = round(track.speed_ms, 1)
    return found


class VisionService:
    """Runs the camera loop and keeps the database and the live view up to date."""

    def __init__(
        self,
        source: FrameSource,
        detector: Detector,
        store: Store,
        *,
        live: LiveState | None = None,
        clock: WallClock | None = None,
        timestamp_ms: Callable[[Frame], int] | None = None,
        tracker_config: TrackerConfig | None = None,
        config: ServiceConfig | None = None,
        perf_counter: Callable[[], float] = time.perf_counter,
        data_dir: Path | None = None,
        evidence: EvidenceRecorder | None = None,
        drift: DriftMonitor | None = None,
    ) -> None:
        """``data_dir`` is where evidence is kept and the reference picture is looked for (None:
        neither); an ``evidence`` recorder or a ``drift`` monitor can be given, instead of the ones
        made from it, for tests."""
        self.source = source
        self.detector = detector
        self.store = store
        self.config = config or ServiceConfig()
        self.live = live or LiveState(self.config.recent_events)
        self._clock = clock or WallClock()
        self._perf_counter = perf_counter
        # Sensor timestamps are accurate wall time for a camera; a replay overrides this.
        self._timestamp_ms = timestamp_ms or (
            lambda frame: self._clock.epoch_ms(frame.timestamp_ns)
        )
        self._engine = TrafficEngine(ByteTracker(tracker_config))
        self._tracker_config = tracker_config
        self._reload = threading.Event()
        self._reload_not_before = 0.0  # time.monotonic(): after a reload that failed
        self._detect_people = True  # read from the settings at start and on every reload
        # When stop signs are judged: read at start and on every reload. A pass
        # outside the hours is not judged at all, so nothing about it is stored or kept.
        self._stop_hours = StopHours()
        self._stop_zone: tzinfo = UTC  # the camera's time zone, which the set hours are on
        self._stop_hours_seen: tuple[StopHours, tzinfo] | None = None  # what the journal said
        self._stops_paused = False  # whether the hours were closed when last looked at
        self._stop_check_failing = False  # so that a check that always fails says so once
        self.stops_skipped = 0  # passes turned away by the hours since the service started
        self._pending: deque[tuple[CountEvent | StopEvent, int]] = deque(maxlen=MAX_PENDING_WRITES)
        self._event_retry_at = 0.0  # time.monotonic(): do not try to store events before this
        self._event_tries = 0  # how often the oldest of them has been refused
        self.events_lost = 0  # events the database would not take, however often it was asked
        self._cleaner: threading.Thread | None = None  # deletes what is old (see _clean_up_if_due)
        self.profile_version = 0
        self._active_profile: Profile | None = None  # what the engine is running on right now
        self.frames = 0
        self.events_recorded = 0
        self._camera_failures = 0  # in a row, since a frame last arrived
        self._camera_down_since: float | None = None  # time.monotonic() of the first of them
        self._source_stuck = False  # a stop of the camera that never returned (see _close_source)
        self._trails: TrailRecorder | None = None  # None while trails are switched off
        self._pending_trails: deque[FinishedTrail] = deque(maxlen=MAX_PENDING_TRAILS)
        self._trail_retry_at = 0.0  # time.monotonic(): do not try to store trails before this
        self._next_trail_cleanup = 0.0  # time.monotonic(): delete old trails when this has passed
        self._keep_days = DEFAULT_KEEP_DAYS
        self.trails_recorded = 0
        self._data_dir = data_dir
        self._evidence: EvidenceRecorder | None = None  # None while evidence is switched off
        self._given_evidence = evidence  # used whenever evidence is on, instead of making one
        self._evidence_settings = EvidenceSettings()
        self._evidence_waiting: deque[EvidenceFiles] = deque(maxlen=MAX_PENDING_WRITES)
        # Recorders that were switched off, each with the thread on which it finishes what it has.
        self._retired: list[tuple[EvidenceRecorder, threading.Thread]] = []
        self._note_retry_at = 0.0  # time.monotonic(): do not note evidence before this
        self._note_tries = 0  # how often the oldest of it has been refused
        self.evidence_written = 0  # events whose picture or clip was written and noted since start
        self._dropped_by_finished = 0  # frames that finished recorders had no room for
        self._skipped_by_finished = (
            0  # passes that finished recorders left without evidence (no room)
        )
        self._next_evidence_cleanup = 0.0  # time.monotonic()
        self._stop_signs: dict[str, StopSign] = {}
        self._drift = drift  # None until the service runs, and always without a data directory
        self._last_beat = time.monotonic()  # when the loop last moved (see beat and alive)
        self._inference_ms: deque[float] = deque(maxlen=300)  # the last ten seconds at 30 fps
        self._health = HealthRecorder()
        self._pending_health: deque[HealthRow] = deque(maxlen=MAX_PENDING_HEALTH)
        self._health_retry_at = 0.0  # time.monotonic(): do not store health before this
        self._sampler: SystemSampler | None = None  # made when the service runs
        self._next_metrics = 0.0  # time.monotonic(): take the next reading when this has passed

    # --- is it moving? ----------------------------------------------------------------------

    def beat(self) -> None:
        """Note that the loop has moved. Called on every pass, and while it waits for the camera."""
        self._last_beat = time.monotonic()

    def alive(self) -> bool:
        """Whether the loop has moved lately.

        False when it has been inside one call for ``stall_after_s``: the camera, the accelerator
        or the database does not answer, and none of our own timeouts reaches that (HailoRT, for
        one, has none). The heartbeat to systemd stops then, and systemd restarts the service.
        """
        return time.monotonic() - self._last_beat < self.config.stall_after_s

    def status_line(self) -> str:
        """One line for ``systemctl status``."""
        state = self.live.snapshot()
        camera = state["camera"]
        if camera["ok"]:
            return f"counting at {state['fps']:.1f} fps with {state['detector'] or 'no model'}"
        if camera["error"]:
            return f"camera offline: {camera['error']}"
        return "waiting for the camera"

    # --- configuration ----------------------------------------------------------------------

    def load_profile(self) -> int:
        """(Re)load the camera profile from the database; returns the version in use.

        A saved profile that cannot be used is reported (in the log and the live state) and the
        one already running stays, so that a bad edit never stops the counting. At start-up there
        is nothing to keep: nothing is counted until the profile is fixed.
        """
        stored = self.store.get_profile()
        profile, version = empty_profile(), 0
        if stored is not None:
            document, saved_version = stored
            try:
                profile, version = parse_profile(document), saved_version
            except ProfileError as exc:
                problem = f"the saved profile (version {saved_version}) cannot be used: {exc}"
                log.error("%s", problem)
                if self._active_profile is not None:
                    self.live.set_profile_error(problem)
                    return self.profile_version
                profile = empty_profile()
                self._apply(profile, 0)
                self.live.set_profile_error(problem)
                return 0
        if profile == self._active_profile and version == self.profile_version:
            # Every saved setting asks for a reload. New rules would know nothing of the vehicles
            # now in view: which side of a line each is on, how long it has stood at a stop sign.
            self.live.set_profile(profile, version)  # any earlier complaint is cleared
        else:
            self._apply(profile, version)
        return version

    def _aspect(self) -> float:
        """The picture's width over its height: a stop sign measures distances in both."""
        try:
            width, height = self.source.frame_size
        except Exception:  # a source that cannot say yet: the usual shape
            return DEFAULT_ASPECT
        return width / height if width > 0 and height > 0 else DEFAULT_ASPECT

    def _apply(self, profile: Profile, version: int) -> None:
        """Run on a profile from the next frame on. The tracks go on as they are; the rules start
        afresh, and so does the speed meter unless the calibration is the same.
        """
        compiled = compile_profile(profile, self._aspect())
        lines = compiled.counting_lines
        rules: list[Rule] = [CountingRule(lines)] if lines else []
        if compiled.stop_signs:
            rules.append(StopSignRule(compiled.stop_signs))
        self._engine.rules = rules
        self._engine.detection_filter = compiled.detection_filter
        meter = self._engine.speed_meter
        if compiled.calibration is None:
            self._engine.speed_meter = None
        elif meter is None or meter.calibration is not compiled.calibration:
            self._engine.speed_meter = SpeedMeter(compiled.calibration)  # else: keep its history
        self._stop_signs = {sign.id: sign for sign in compiled.stop_signs}
        self._active_profile = profile
        self.profile_version = version
        if self._drift is not None:
            self._drift.set_points(shape_points(profile))
        self.live.set_profile(profile, version)
        log.info(
            "profile v%s loaded: %d counting line(s), %d stop sign(s), %d detection zone(s), "
            "%d exclusion zone(s)",
            version,
            len(lines),
            len(compiled.stop_signs),
            len(profile.detection_zones),
            len(profile.exclusion_zones),
        )

    def request_reload(self) -> None:
        """Ask the loop to reload the profile before its next frame (safe from any thread).

        When the road has been measured anew, how far the new map can be believed is worked out
        first, on a thread of its own: it takes over a second, and the loop then finds it ready
        (``calibration_for`` keeps it).
        """
        active = self._active_profile.calibration if self._active_profile is not None else None
        try:
            stored = self.store.get_profile()
            saved = parse_profile(stored[0]).calibration if stored is not None else None
        except Exception:  # the loop says what is wrong with it
            saved = active
        if saved is None or saved == active:
            self._reload.set()
            return

        def prepare() -> None:
            try:
                compiled_calibration(saved)
            finally:
                self._reload.set()

        threading.Thread(target=prepare, name="calibration", daemon=True).start()

    # --- the loop ---------------------------------------------------------------------------

    def run(self, stop: StopRequest, *, max_frames: int | None = None) -> None:
        """Process frames until ``stop`` is requested, the source ends or ``max_frames`` is hit.

        The service starts and stops the frame source itself, so pass one that is not started. A
        camera that cannot be started, fails or stops delivering is reported through the live
        state and started again every ``camera_retry_s`` seconds. After ``camera_giveup_s`` without
        one, or when it does not stop, ``CameraUnavailable`` is raised, so that a supervisor starts
        the process afresh; what is in hand is saved first.
        """
        self.beat()
        self._sampler = SystemSampler()
        self._next_metrics = time.monotonic()
        self.load_profile()
        self._load_trail_settings()
        self._load_evidence_settings()
        self._load_detection_settings()
        self._load_stop_hours()
        self._start_drift()
        stuck: CameraUnavailable | None = None
        opened = False
        try:
            opened = self._open_source(stop)  # it may also give up (CameraUnavailable)
            if opened:
                self._loop(stop, max_frames)
        finally:
            if opened:
                try:
                    self._close_source()
                except CameraUnavailable as exc:
                    stuck = exc  # said again below, once what is in hand has been saved
            self._finish_events()
            self._finish_clean_up()
            self._finish_trails()
            self._finish_health()
            self._finish_evidence()
            self._finish_drift()
        if stuck is not None:
            raise stuck

    def _tick(self) -> None:
        """Take a reading of the machine every few seconds: for the live view, and for the record
        of how it has been, a row of health a minute. It is called from the loop and from the wait
        for a camera that will not start, so that an outage is recorded as one and not as a service
        that was not running."""
        if self._sampler is None or time.monotonic() < self._next_metrics:
            return
        self._next_metrics = time.monotonic() + self.config.metrics_every_s
        self._note_stop_hours()
        sample = self._sampler.sample()
        self.live.set_system(sample)
        if self._inference_ms:
            recent = sorted(self._inference_ms)
            self.live.update_accelerator(
                inference_ms=sum(recent) / len(recent),
                inference_p95_ms=recent[min(len(recent) - 1, int(0.95 * len(recent)))],
            )
        camera_ok, fps = self.live.camera_and_fps()
        self._pending_health.extend(
            self._health.add(
                self._clock.now_ms(),
                temp_c=sample.soc_temp_c,
                cpu_percent=sample.total_percent,
                fps=fps,
                camera_ok=camera_ok,
                throttled=sample.throttled,
            )
        )
        self._write_health()

    def _loop(self, stop: StopRequest, max_frames: int | None) -> None:
        """Frame after frame, until there is a stop, the source ends or ``max_frames`` is reached.
        ``CameraUnavailable`` if the camera cannot be brought back.
        """
        interval = 0.0  # smoothed time between frames; the frame rate is its inverse
        last = self._perf_counter()
        while not stop.requested and (max_frames is None or self.frames < max_frames):
            self.beat()
            self._tick()
            if self._reload.is_set() and time.monotonic() >= self._reload_not_before:
                self._reload.clear()
                try:
                    self.load_profile()
                except Exception:  # what is in use stays; a busy database is no reason to stop
                    log.exception("could not read the profile; will try again")
                    self._reload_not_before = time.monotonic() + RELOAD_RETRY_S
                    self._reload.set()
                self._load_trail_settings()
                self._load_evidence_settings()
                self._load_detection_settings()
                self._load_stop_hours()
            try:
                frame = self.source.read()
            except EndOfStream:
                break
            except Exception as exc:
                self._report_camera_failure(f"camera failed: {exc}", exc)
                self._close_source()
                if stop.wait(self.config.camera_retry_s) or not self._open_source(stop):
                    break
                self.beat()
                continue
            if self._camera_failures:
                log.info("the camera is delivering frames again")
                self._camera_failures = 0
                self._camera_down_since = None
            if self._drift is not None:
                self._drift.offer(frame.image)  # returns at once unless a check is due
            detections = self.detector.detect(frame.image)
            if not self._detect_people:  # the model still sees them; nothing after it is told
                detections = [d for d in detections if d.class_id != PERSON_CLASS_ID]
            timings = getattr(self.detector, "timings", None)  # a stand-in may not time itself
            if timings is not None and timings.infer_ms > 0:  # the made-up street times nothing
                self._inference_ms.append(timings.infer_ms)
            result = self._engine.update(frame.timestamp_ns, detections)

            now_ms = self._timestamp_ms(frame)
            for event in result.events:
                if isinstance(event, StopEvent) and not self._judging_stops(now_ms):
                    self.stops_skipped += 1  # outside the hours the owner set: not judged at all
                    continue
                if isinstance(event, CountEvent | StopEvent):
                    self._record(event, now_ms)
            self._follow_trails(result, now_ms)
            # Each frame the recorder takes is compressed, so while stop signs are not judged it
            # gets none, except to finish a clip it is already making.
            if (
                self._evidence is not None
                and self._stop_signs  # nothing to show without a sign
                and (not self._stops_paused or self._evidence.waiting)
            ):
                self._evidence.feed(frame.timestamp_ns, frame.image, result.tracks)
            if self._evidence is not None or self._retired or self._evidence_waiting:
                self._note_evidence()

            now = self._perf_counter()
            gap = now - last
            last = now
            # Average the gaps and invert, rather than averaging 1/gap: with jittery arrival
            # times the second reads high (a steady 30 fps camera showed 33).
            interval = (
                gap if interval == 0.0 else interval + self.config.fps_smoothing * (gap - interval)
            )
            self.live.publish_frame(frame, result.tracks, now_ms, 1 / max(interval, 1e-6))
            self.frames += 1

            if self._pending:  # the database was away when the last event happened
                self._write_events()
            self._clean_up_if_due()

    # --- the frame source's life cycle ------------------------------------------------------

    def _open_source(self, stop: StopRequest) -> bool:
        """Start the source, trying again until it works. False if a stop came first."""
        while not stop.requested:
            self.beat()  # a wait for a camera that is not there is the service's own business
            self._tick()
            try:
                self.source.start()
            except Exception as exc:
                self._report_camera_failure(f"cannot start the camera: {exc}", exc)
                self._close_source()  # release whatever was half open
                self._give_up_if_hopeless(exc)
                if stop.wait(self.config.camera_retry_s):
                    return False
                continue
            self.beat()
            return True
        return False

    def _close_source(self) -> None:
        """Stop the source, but not for longer than ``camera_stop_timeout_s``: a stop that does not
        return is given up on (``CameraUnavailable``, so that the process is restarted) and is not
        tried again, since a second one would only hang the same way."""
        if self._source_stuck:
            return
        outcome: list[BaseException] = []
        done = threading.Event()

        def stop_it() -> None:
            """Stop the source, on a thread that is left behind if it never returns."""
            try:
                self.source.stop()
            except Exception as exc:  # reported below, from this thread
                outcome.append(exc)
            finally:
                done.set()

        threading.Thread(target=stop_it, name="camera-stop", daemon=True).start()
        if not done.wait(self.config.camera_stop_timeout_s):
            self._source_stuck = True
            raise CameraUnavailable(
                f"the camera did not stop within {self.config.camera_stop_timeout_s:g} s; "
                "stopping so that the service can be restarted"
            )
        if outcome:
            log.error("could not stop the camera cleanly", exc_info=outcome[0])

    def _give_up_if_hopeless(self, exc: BaseException) -> None:
        """``CameraUnavailable`` if the camera has been away for ``camera_giveup_s``."""
        down_s = time.monotonic() - (self._camera_down_since or time.monotonic())
        if down_s > self.config.camera_giveup_s:
            raise CameraUnavailable(
                f"no camera for {down_s:.0f} s ({exc}); stopping so the service can be restarted"
            ) from exc

    def _report_camera_failure(self, message: str, exc: BaseException) -> None:
        """Say that the camera failed, in the journal and in the live state."""
        if self._camera_down_since is None:
            self._camera_down_since = time.monotonic()
        self._camera_failures += 1
        if self._camera_failures == 1:  # a traceback once per outage is enough
            log.error("%s", message, exc_info=exc)
        else:
            log.error("%s (failure %d in a row)", message, self._camera_failures)
        self.live.set_camera_error(message)

    def _record(self, event: CountEvent | StopEvent, occurred_at_ms: int) -> None:
        """Store a count or a stop; if the database is unavailable, keep it for the next attempt."""
        if len(self._pending) == MAX_PENDING_WRITES:  # the oldest makes room
            self.events_lost += 1
            self._event_tries = 0
            log.error("too many events wait for the database; the oldest is given up")
        self._pending.append((event, occurred_at_ms))
        if isinstance(event, CountEvent):
            self.live.add_event(event, occurred_at_ms)
        self._write_events()

    def _write_events(self) -> None:
        """Store the events that are waiting, oldest first.

        When the database does not answer they are kept, and tried again a few seconds later,
        whether or not anything else has happened by then: on a quiet street the next event may be
        an hour away. An event it goes on refusing for another reason is given up after
        ``MAX_EVENT_TRIES``, with an error in the journal, and the rest are stored.
        """
        if time.monotonic() < self._event_retry_at:
            return
        while self._pending:
            queued, at_ms = self._pending[0]
            try:
                stored_id = (
                    self.store.record_count(queued, at_ms)
                    if isinstance(queued, CountEvent)
                    else self.store.record_stop(queued, at_ms)
                )
            except Exception as exc:
                self._event_retry_at = time.monotonic() + EVENT_RETRY_S
                away = isinstance(exc, OperationalError | OSError)  # busy, full or not there
                self._event_tries += 0 if away else 1
                if self._event_tries >= MAX_EVENT_TRIES:
                    log.exception("an event cannot be stored and is given up: %r", queued)
                    self._pending.popleft()
                    self._event_tries = 0
                    self._event_retry_at = 0.0
                    self.events_lost += 1
                    continue
                log.exception(
                    "could not store an event; will retry (%d waiting)", len(self._pending)
                )
                return
            self._pending.popleft()
            self._event_tries = 0
            self.events_recorded += 1
            if isinstance(queued, StopEvent):
                self._ask_for_evidence(queued, stored_id, at_ms)
                log.info(
                    "%s at %s: %s (still %.1f s, slowest %.2f, fastest %.2f, watched %.1f s)",
                    queued.label,
                    queued.sign_id,
                    queued.outcome,
                    queued.hold_s,
                    queued.min_speed,
                    queued.max_speed,
                    queued.observed_s,
                )

    def _finish_events(self) -> None:
        """The service is stopping: what is still waiting to be stored is tried once more."""
        self._event_retry_at = 0.0
        self._write_events()
        if self._pending:
            log.error("stopping with %d event(s) that could not be stored", len(self._pending))

    # --- the camera's view ---------------------------------------------------------------------

    def _start_drift(self) -> None:
        """Begin checking that the camera still sees what it saw when the reference picture was
        kept. It only warns: nothing it finds changes what is counted."""
        if self._drift is None:
            if self._data_dir is None:
                return
            self._drift = DriftMonitor(reference_file(self._data_dir), publish=self.live.set_drift)
        if self._active_profile is not None:
            self._drift.set_points(shape_points(self._active_profile))
        self.live.set_drift(self._drift.status())

    def _finish_drift(self) -> None:
        if self._drift is not None:
            self._drift.close()
            self._drift = None

    # --- deleting what is old ------------------------------------------------------------------

    def _clean_up_if_due(self) -> None:
        """Delete what is older than the owner wants it kept, when it is time to: trails and health
        every few hours, evidence every ten minutes and whenever its settings change. At most one
        thread does that at a time; what falls due meanwhile is done by the next."""
        now = time.monotonic()
        trails = now >= self._next_trail_cleanup
        evidence = self._data_dir is not None and now >= self._next_evidence_cleanup
        if not (trails or evidence) or (self._cleaner is not None and self._cleaner.is_alive()):
            return

        def work() -> None:
            """Delete what had fallen due when this was begun."""
            if trails:
                self._clean_up_trails()
            if evidence:
                self._clean_up_evidence()

        if self.config.clean_up_on_thread:
            self._cleaner = threading.Thread(target=work, name="clean-up", daemon=True)
            self._cleaner.start()
        else:
            work()

    def _finish_clean_up(self) -> None:
        """The service is stopping: let a deletion that is going on finish what it is at."""
        if self._cleaner is not None:
            self._cleaner.join(timeout=1.0)

    # --- evidence ---------------------------------------------------------------------------

    def _load_evidence_settings(self) -> None:
        """Start or stop keeping evidence as the settings say (at start, and on every reload)."""
        try:
            settings = self.store.get_evidence_settings()
        except Exception:
            log.exception("could not read the evidence settings; keeping the ones in use")
            return
        self._evidence_settings = settings
        self._next_evidence_cleanup = 0.0  # new limits are applied at once
        if settings.enabled and self._data_dir is not None and self._evidence is None:
            self._evidence = self._given_evidence or EvidenceRecorder(self._data_dir)
            log.info("keeping evidence of passes that need a look in %s", self._evidence.folder)
        elif not (settings.enabled and self._data_dir is not None) and self._evidence is not None:
            self._retire_evidence()
            log.info("evidence is switched off")

    def _ask_for_evidence(self, event: StopEvent, event_id: int, at_ms: int) -> None:
        """A stop that needs a look gets a picture and a clip, once the seconds after it are in.

        A roll and a pass that did not stop each have a switch; with theirs off they are
        judged and stored as ever and get no evidence. A pass that could not be told has none.
        """
        if self._evidence is None or event.outcome == "stopped":
            return
        settings = self._evidence_settings
        if event.outcome == "rolling" and not settings.keep_rolling:
            return
        if event.outcome == "did_not_stop" and not settings.keep_did_not_stop:
            return
        try:
            sign = self._stop_signs.get(event.sign_id)
            tz = resolve_timezone(self.store.get_setting("timezone"))
            when = datetime.fromtimestamp(at_ms / 1000, tz).strftime("%Y-%m-%d %H:%M:%S")
            what = {"rolling": "rolled through", "did_not_stop": "did not stop"}.get(
                event.outcome, "could not be judged"
            )
            name = (sign.name if sign else "") or "Stop sign"
            day = datetime.fromtimestamp(at_ms / 1000, UTC).strftime("%Y-%m-%d")
            caption = f"{name}: {event.label} #{event.track_id} {what} - {when}"
            # A calibrated camera also measured how fast it went. Said as the pages say it:
            # calibrated, and not yet checked against a vehicle of known speed (MEASURED_CAVEAT).
            units = "kmh" if self.store.get_setting("units", "mph") == "kmh" else "mph"
            speeds = pass_speeds_phrase(event.min_speed_ms, event.line_speed_ms, units)
            if speeds:
                caption += f" - speed (calibrated, not checked): {speeds}"
            self._evidence.request(
                EvidenceJob(
                    event_id=event_id,
                    track_id=event.track_id,
                    at_ns=event.timestamp_ns,
                    caption=caption,
                    sign=sign,
                    stem=f"{day}/stop-{event_id}",
                    deadline=time.monotonic() + evidence_module.GIVE_UP_AFTER_S,
                )
            )
        except Exception:  # evidence helps the owner look; it must never stop the counting
            log.exception("could not ask for evidence of event %d", event_id)

    def _note_evidence(self) -> None:
        """Note in the database where written evidence is. What the database does not take is kept
        and tried again as events are (``_write_events``): not at every frame, and not for ever."""
        if self._evidence is not None:
            self._evidence_waiting.extend(self._evidence.poll())
        for retired in list(self._retired):
            recorder, thread = retired
            done_closing = not thread.is_alive()  # asked first: what it wrote last is polled below
            self._evidence_waiting.extend(recorder.poll())
            if done_closing:
                self._retired.remove(retired)  # and with it the seconds of frames it kept
        if time.monotonic() < self._note_retry_at:
            return
        while self._evidence_waiting:
            done = self._evidence_waiting[0]
            try:
                self.store.attach_evidence(done.event_id, done.snapshot, done.clip)
            except Exception as exc:
                self._note_tries += 0 if isinstance(exc, OperationalError | OSError) else 1
                if self._note_tries >= MAX_EVENT_TRIES:
                    log.exception("the evidence of event %d cannot be noted", done.event_id)
                    self._evidence_waiting.popleft()
                    self._note_tries = 0
                    continue
                self._note_retry_at = time.monotonic() + EVENT_RETRY_S
                log.exception("could not note the evidence of event %d; will retry", done.event_id)
                return
            self._evidence_waiting.popleft()
            self._note_tries = 0
            if done.snapshot or done.clip:
                self.evidence_written += 1

    def _retire_evidence(self) -> None:
        """Evidence has been switched off: let the recorder write what it has been asked for, which
        may take seconds, on a thread; the loop picks up what it wrote (:meth:`_note_evidence`)."""
        recorder, self._evidence = self._evidence, None
        if recorder is None:
            return
        self._dropped_by_finished += recorder.frames_dropped

        def close() -> None:
            recorder.close()
            self._skipped_by_finished += recorder.skipped_for_space

        thread = threading.Thread(target=close, name="evidence-closing", daemon=True)
        self._retired.append((recorder, thread))
        thread.start()

    def _finish_evidence(self) -> None:
        """Stop the recorder, writing what the frames in hand are enough for, and note it."""
        for _, thread in self._retired:
            thread.join(timeout=evidence_module.CLOSE_WITHIN_S)
        if self._retired:
            self._note_retry_at = 0.0
            self._note_evidence()
        recorder = self._evidence
        if recorder is None:
            return
        recorder.close()
        self._note_retry_at = 0.0  # once more, whatever happened a moment ago
        self._note_evidence()
        self._dropped_by_finished += recorder.frames_dropped
        self._skipped_by_finished += recorder.skipped_for_space
        self._evidence = None

    @property
    def evidence_waiting(self) -> int:
        """Events that wait for the seconds after them, to have their picture and clip made."""
        return self._evidence.waiting if self._evidence is not None else 0

    @property
    def evidence_frames_dropped(self) -> int:
        """Frames the recorder had no room for since start: a gap in a clip, if there were any."""
        live = self._evidence.frames_dropped if self._evidence is not None else 0
        return self._dropped_by_finished + live

    @property
    def evidence_skipped_for_space(self) -> int:
        """Passes since start that got no picture or clip because the disk had less free than the
        floor: 0 when all is well."""
        live = self._evidence.skipped_for_space if self._evidence is not None else 0
        return self._skipped_by_finished + live

    def disk_free_mb(self) -> int | None:
        """How much is free on the disk of the data directory, in megabytes (None if not known)."""
        if self._data_dir is None:
            return None
        try:
            return evidence_module.free_bytes(self._data_dir) // 1_000_000
        except OSError:
            return None

    def _clean_up_evidence(self) -> None:
        """Delete evidence that is too old, and the oldest of it if there is too much.

        This goes on while no more is being made: what was kept is kept for so long, and no longer.
        """
        self._next_evidence_cleanup = time.monotonic() + self.config.evidence_cleanup_every_s
        if self._data_dir is None:
            return
        settings = self._evidence_settings
        try:
            files, freed = evidence_module.clean_up(
                evidence_dir(self._data_dir),
                keep_days=settings.keep_days,
                max_bytes=settings.max_mb * 1_000_000,
                clip_hours={
                    "rolling": settings.rolling_clip_hours,
                    "did_not_stop": settings.did_not_stop_clip_hours,
                },
                outcomes_of=self.store.stop_outcomes,
                min_free_bytes=MIN_FREE_BYTES,
            )
        except Exception:
            log.exception("could not delete old evidence")
            return
        if files:
            log.info("deleted %d old evidence file(s), %.1f MB", files, freed / 1e6)
        free_mb = self.disk_free_mb()
        if free_mb is not None and free_mb * 1_000_000 < MIN_FREE_BYTES:
            log.warning(
                "the disk has %d MB free, under the %d MB that is kept free: the oldest evidence "
                "was deleted and none is written until there is room",
                free_mb,
                MIN_FREE_BYTES // 1_000_000,
            )

    # --- when stop signs are judged ----------------------------------------------------------

    def _load_stop_hours(self) -> None:
        """Read when stop signs are judged and the zone their set hours are on (the owner may
        have changed either). What cannot be used is said in the journal and judges every pass."""
        try:
            hours = self.store.get_stop_hours()
            zone = resolve_timezone(self.store.get_setting("timezone"))
            asked_daylight = self.store.get_setting(DAYLIGHT_KEY) is True
            asked_clock = self.store.get_setting(CLOCK_KEY) is True
        except Exception:
            log.exception("could not read the stop-sign hours; keeping the ones in use")
            return
        if asked_daylight and not hours.daylight:
            log.warning(
                "judging stop signs only in daylight is switched on, but the camera's latitude "
                "and longitude are missing or unusable, so it is ignored"
            )
        if asked_clock and not hours.clock:
            log.warning(
                "judging stop signs only in set hours is switched on, but the hours cannot be "
                "used, so it is ignored"
            )
        seen = self._stop_hours_seen
        self._stop_hours, self._stop_zone = hours, zone
        self._stop_hours_seen = (hours, zone)
        if seen != (hours, zone):
            if hours.limited:
                log.info("stop signs are judged only %s", describe_hours(hours))
            elif seen is not None and seen[0].limited:
                log.info("stop signs are judged at all hours")
        self._stops_paused = hours.limited and not self._judging_stops(self._clock.now_ms())
        if self._stops_paused and seen != (hours, zone):
            self._say_paused(self._clock.now_ms())

    def _judging_stops(self, at_ms: int) -> bool:
        """Whether a stop-sign pass at this time is judged. A check that fails judges the pass: a
        mistake here must never cost the owner a pass or stop the counting."""
        if not self._stop_hours.limited:
            return True
        try:
            judged = judging_at(self._stop_hours, at_ms, self._stop_zone)
        except Exception:
            if not self._stop_check_failing:
                log.exception("could not tell whether stop signs are being judged; judging them")
            self._stop_check_failing = True
            return True
        self._stop_check_failing = False
        return judged

    def _note_stop_hours(self) -> None:
        """Say in the journal when the hours close and when they open again."""
        if not self._stop_hours.limited:
            self._stops_paused = False
            return
        now = self._clock.now_ms()
        paused = not self._judging_stops(now)
        if paused == self._stops_paused:
            return
        self._stops_paused = paused
        if paused:
            self._say_paused(now)
        else:
            log.info("stop-sign judging has resumed")

    def _say_paused(self, now_ms: int) -> None:
        """Say in the journal that judging is paused and, if it can be told, when it resumes."""
        try:
            change = next_change_ms(self._stop_hours, now_ms, self._stop_zone)
            when = (
                datetime.fromtimestamp(change / 1000, self._stop_zone).strftime("%a %H:%M")
                if change is not None
                else None
            )
        except Exception:
            when = None
        log.info(
            "stop-sign judging is paused: outside the hours set for it%s",
            f"; it resumes {when}" if when else "",
        )

    # --- trails -----------------------------------------------------------------------------

    def _load_detection_settings(self) -> None:
        """Read whether people are looked for (the owner may have changed it)."""
        try:
            wanted = people_wanted(self.store.get_setting(DETECT_PEOPLE_KEY, True))
        except Exception:
            log.exception("could not read the detection settings; keeping the ones in use")
            return
        if wanted != self._detect_people:
            log.info("people are looked for" if wanted else "people are not looked for")
        self._detect_people = wanted

    def _load_trail_settings(self) -> None:
        """Read which trails are saved and for how long (the owner may have changed it)."""
        try:
            settings = self.store.get_trail_settings()
        except Exception:
            log.exception("could not read the trail settings; keeping the ones in use")
            return
        self._keep_days = settings.keep_days
        if not settings.enabled:
            self._trails = None  # paths in progress are dropped: switched off means no more
            return
        config = TrailConfig(classes=trail_classes(people=settings.people))
        if self._trails is None:
            self._trails = TrailRecorder(config)
        else:
            self._trails.config = config

    def _follow_trails(self, result: EngineResult, now_ms: int) -> None:
        if self._trails is not None:
            self._pending_trails.extend(self._trails.update(now_ms, result.tracks, result.ended))
        self._write_trails()  # also what was waiting when the trails were switched off

    def _write_trails(self) -> None:
        """Store finished trails; if the database is unavailable, keep them for another try.

        A failed write is not tried again for a few seconds (the loop runs thirty times a second,
        and each failure logs), and the queue is bounded, so a database that stays away costs the
        oldest trails and nothing else.
        """
        if not self._pending_trails or time.monotonic() < self._trail_retry_at:
            return
        batch = list(self._pending_trails)
        try:
            self.store.add_trails(batch)
        except Exception:
            self._trail_retry_at = time.monotonic() + TRAIL_RETRY_S
            log.exception("could not store %d trail(s); will retry", len(batch))
            return
        for _ in batch:
            self._pending_trails.popleft()
        self.trails_recorded += len(batch)

    def _finish_trails(self) -> None:
        """The service is stopping: the paths in progress are finished and stored as they stand."""
        try:
            if self._trails is not None:
                self._pending_trails.extend(self._trails.finish_all())
            self._trail_retry_at = 0.0
            self._write_trails()
        except Exception:
            log.exception("could not store the trails in progress")

    # --- machine health -----------------------------------------------------------------------

    def _write_health(self) -> None:
        """Store finished minutes of health; if the database is away keep them for another try,
        not sooner than a few seconds on (the same care as for trails, and as bounded)."""
        if not self._pending_health or time.monotonic() < self._health_retry_at:
            return
        batch = list(self._pending_health)
        try:
            self.store.add_health(batch)
        except Exception:
            self._health_retry_at = time.monotonic() + HEALTH_RETRY_S
            log.exception("could not store %d minute(s) of health; will retry", len(batch))
            return
        for _ in batch:
            self._pending_health.popleft()

    def _finish_health(self) -> None:
        """The service is stopping: the minute in progress is stored as it stands."""
        try:
            self._pending_health.extend(self._health.flush())
            self._health_retry_at = 0.0
            self._write_health()
        except Exception:
            log.exception("could not store the minute of health in progress")

    def _clean_up_health(self) -> None:
        """Delete the minutes of health older than ``HEALTH_KEEP_DAYS``, a chunk at a time."""
        cutoff_s = self._clock.now_ms() // 1000 - HEALTH_KEEP_DAYS * 86_400
        try:
            while self.store.delete_health_before(cutoff_s, limit=2_000) == 2_000:
                pass
        except Exception:
            log.exception("could not delete old health records")

    def _clean_up_trails(self) -> None:
        """Delete trails older than the owner wants kept, a few chunks at a time."""
        self._next_trail_cleanup = time.monotonic() + self.config.trail_cleanup_every_s
        self._clean_up_health()
        cutoff = self._clock.now_ms() - self._keep_days * 86_400_000
        removed = 0
        try:
            for _ in range(TRAIL_CLEANUP_CHUNKS_PER_PASS):
                gone = self.store.delete_trails_before(cutoff, limit=TRAIL_CLEANUP_CHUNK)
                removed += gone
                if gone < TRAIL_CLEANUP_CHUNK:
                    break
            else:  # more remain: carry on soon, instead of waiting for the next scheduled pass
                self._next_trail_cleanup = time.monotonic() + 30.0
        except Exception:  # a busy database, say: not only in six hours
            self._next_trail_cleanup = time.monotonic() + CLEANUP_RETRY_S
            log.exception("could not delete old trails; will try again")
        if removed:
            log.info("deleted %d trail(s) older than %d days", removed, self._keep_days)
