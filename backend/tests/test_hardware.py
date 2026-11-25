"""Tests that need the real camera and accelerator. Run with ``uv run pytest --hardware``."""

import time
from pathlib import Path

import numpy as np
import pytest

from trafficpi.vision import pipeline
from trafficpi.vision.detector import HailoDetector, driver_maps_safely, find_hef
from trafficpi.vision.sources import PiCameraSource

pytestmark = pytest.mark.hardware


def test_detector_runs_on_a_blank_frame() -> None:
    with HailoDetector(find_hef()) as detector:
        assert detector.input_size == (640, 640)
        assert detector.detect(np.zeros((360, 640, 3), np.uint8)) == []
        assert detector.timings.infer_ms > 0


WARN_COUNT = Path("/sys/kernel/warn_count")


@pytest.mark.skipif(not WARN_COUNT.exists(), reason="this kernel does not count its warnings")
def test_frames_do_not_make_the_kernel_warn() -> None:
    """Driver 4.23 warns at every buffer it maps, so a frame must map none (SAFE_MAP_DRIVER)."""
    with HailoDetector(find_hef()) as detector:
        frame = np.zeros((360, 640, 3), np.uint8)
        for _ in range(20):  # what is mapped once, at the start, is mapped by then
            detector.detect(frame)
        before = int(WARN_COUNT.read_text())
        for _ in range(100):
            detector.detect(frame)
        assert int(WARN_COUNT.read_text()) - before < 20


def test_groups_and_the_input_order_change_how_frames_travel_and_not_what_is_found() -> None:
    with PiCameraSource() as camera:
        frames = [camera.read() for _ in range(11)]  # the last group is a short one
    with HailoDetector(find_hef()) as single, HailoDetector(find_hef(), batch_size=4) as grouped:
        assert single._row_planar is driver_maps_safely()
        expected = [single.detect(frame.image) for frame in frames]
        found = [detections for _, detections in grouped.detect_stream(frames)]
    assert found == expected


def test_camera_frames_and_clock() -> None:
    with PiCameraSource() as camera:
        frames = [camera.read() for _ in range(10)]
    assert frames[0].image.shape == (360, 640, 3) and frames[0].image.dtype == np.uint8
    stamps = [f.timestamp_ns for f in frames]
    assert stamps == sorted(stamps) and len(set(stamps)) == len(stamps)
    # Sensor timestamps are on the monotonic clock: a recent frame is a few frame periods old.
    age_ms = (time.monotonic_ns() - frames[-1].timestamp_ns) / 1e6
    assert 0 < age_ms < 1000, age_ms
    assert frames[-1].exposure_us is not None and frames[-1].lens_position is not None


def test_end_to_end_run_keeps_up_with_the_camera() -> None:
    with HailoDetector(find_hef()) as detector, PiCameraSource() as camera:
        report = pipeline.run(camera, detector, seconds=4, report_every=2)
    assert report.fps > 20
    assert report.stats.summary(pipeline.LATENCY).p95 < 250
