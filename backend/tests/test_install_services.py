"""scripts/install_services.sh, as far as it can be tried without changing the machine: its
checks of what it is given, and what a dry run says it would do."""

import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest

from trafficpi.vision.evidence import CLOSE_WITHIN_S
from trafficpi.vision.service import ServiceConfig
from trafficpi.vision.sources import READ_TIMEOUT_S

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "install_services.sh"
VENV = Path(__file__).resolve().parents[1] / ".venv" / "bin" / "trafficpi-vision"


def systemd_can_check_units() -> bool:
    """Whether `systemd-analyze verify` works here at all (a container may have the program and
    not the means), tried on a unit that is certainly fine."""
    if shutil.which("systemd-analyze") is None:
        return False
    with tempfile.TemporaryDirectory() as folder:
        unit = Path(folder) / "probe.service"
        unit.write_text("[Service]\nExecStart=/bin/true\n")
        done = subprocess.run(
            ["systemd-analyze", "verify", str(unit)], capture_output=True, check=False
        )
    return done.returncode == 0


pytestmark = pytest.mark.skipif(
    not VENV.exists() or not systemd_can_check_units(),
    reason="needs the project's virtualenv and a systemd-analyze that can check units",
)


def run(*args: str, expect: int = 0) -> str:
    done = subprocess.run(
        [str(SCRIPT), *args], capture_output=True, text=True, timeout=120, check=False
    )
    assert done.returncode == expect, done.stdout + done.stderr
    return done.stdout + done.stderr


def test_help_prints_the_header_of_the_script_and_nothing_is_run() -> None:
    said = run("--help")
    assert "--backup-at" in said and "--dry-run" in said and "--persistent-journal" in said
    assert "set -euo" not in said  # only the comment block, not the code


def test_a_dry_run_says_what_it_would_do_and_does_not_do_it() -> None:
    said = run("--dry-run", "--enable", "--restart", "--backup-at", "03:30")
    assert "would install trafficpi-vision.service trafficpi-api.service" in said
    assert "would install trafficpi-backup.service trafficpi-backup.timer" in said
    assert "would enable and start" in said
    # Every command that changes the system is shown with a "+" and not run.
    commands = [line for line in said.splitlines() if "sudo " in line]
    assert commands and all(line.startswith("+ sudo ") for line in commands), commands
    assert "+ sudo systemctl enable --now trafficpi-vision.service trafficpi-api.service" in said
    assert "+ sudo systemctl restart trafficpi-vision.service trafficpi-api.service" in said
    assert "+ sudo systemctl enable trafficpi-backup.timer" in said
    assert "installed trafficpi" not in said.replace("would install", "")


def test_a_dry_run_shows_a_new_unit_in_full_with_this_checkouts_paths_filled_in() -> None:
    said = run("--dry-run", "--backup-at", "03:30")
    if "trafficpi-backup.service: new:" not in said:  # already installed on this machine
        assert "trafficpi-backup.service:" in said
        return
    assert "ExecStart=" in said and "trafficpi-admin backup --keep 7" in said
    assert "@" not in said.split("trafficpi-backup.service: new:")[1].split("+ sudo")[0]


def test_the_backup_folder_goes_into_the_command_and_the_sandbox(tmp_path: Path) -> None:
    said = run(
        "--dry-run", "--backup-at", "04:15", "--backup-keep", "3", "--backup-to", str(tmp_path)
    )
    if "trafficpi-backup.service: new:" in said:
        assert f"backup --keep 3 --to {tmp_path}" in said
        unit = said.split("trafficpi-backup.service: new:")[1].split("+ sudo")[0]
        assert str(tmp_path) in unit.split("ReadWritePaths=")[1].split("\n")[0]
    assert "every day at 04:15" in said and "the newest 3 kept" in said


@pytest.mark.parametrize(
    ("args", "complaint"),
    [
        (["--backup-at", "25:00"], "--backup-at wants a time of day"),
        (["--backup-at", "3:30"], "--backup-at wants a time of day"),
        (["--reboot-at", "noon"], "--reboot-at wants a time of day"),
        (["--backup-keep", "0"], "--backup-keep wants a whole number"),
        (["--backup-keep", "many"], "--backup-keep wants a whole number"),
        (["--backup-to", "/no/such/folder"], "--backup-to wants an existing folder"),
        (["--no-such-option"], "unknown option"),
    ],
)
def test_what_it_is_given_is_checked_before_anything_happens(
    args: list[str], complaint: str
) -> None:
    said = run("--dry-run", *args, expect=2)
    assert complaint in said and "+ sudo" not in said


def test_removing_is_also_only_said_in_a_dry_run() -> None:
    said = run("--dry-run", "--remove")
    assert "would remove" in said and "trafficpi-link-watch.timer" in said
    commands = [line for line in said.splitlines() if "sudo " in line]
    assert all(line.startswith("+ sudo ") for line in commands), commands


def test_the_extras_can_be_taken_out_one_by_one_in_a_dry_run() -> None:
    assert "would remove trafficpi-backup.service" in run("--dry-run", "--backup-off")
    assert "would remove trafficpi-reboot.service" in run("--dry-run", "--reboot-off")
    said = run("--dry-run", "--link-watch-off")
    assert "would remove trafficpi-link-watch.service" in said
    assert "+ sudo rm -f /usr/local/sbin/trafficpi-link-watch" in said


def test_the_link_watch_runs_from_a_copy_the_services_user_cannot_change() -> None:
    said = run("--dry-run", "--enable", "--link-watch")
    assert "would install trafficpi-link-watch.service trafficpi-link-watch.timer" in said
    assert "scripts/link_watch.sh /usr/local/sbin/trafficpi-link-watch" in said
    assert "+ sudo systemctl enable trafficpi-link-watch.timer" in said
    unit = (
        SCRIPT.parent.parent / "deploy" / "systemd" / "trafficpi-link-watch.service"
    ).read_text()
    assert "ExecStart=/usr/bin/bash /usr/local/sbin/trafficpi-link-watch" in unit


def test_a_journal_setting_that_is_in_place_is_not_installed_again() -> None:
    """Restarting journald for a file that has not changed would make a second run change things."""
    said = run("--dry-run", "--persistent-journal")
    if Path("/etc/systemd/journald.conf.d/50-trafficpi.conf").exists():
        installed = Path("/etc/systemd/journald.conf.d/50-trafficpi.conf").read_bytes()
        ours = (SCRIPT.parent.parent / "deploy" / "journald" / "50-trafficpi.conf").read_bytes()
        if installed == ours:
            assert "is in place already" in said and "systemd-journald" not in said
            return
    assert "+ sudo systemctl restart systemd-journald" in said


UNITS = Path(__file__).parents[2] / "deploy" / "systemd"


@pytest.mark.parametrize("unit", ["trafficpi-api.service", "trafficpi-vision.service"])
def test_a_service_sees_the_checkout_and_its_data_and_nothing_else_in_the_home_folders(
    unit: str,
) -> None:
    """With the home folders only read-only, /run/user was there too: the login user's own systemd
    answered on its D-Bus, and started programs outside the sandbox for whoever asked."""
    lines = (UNITS / unit).read_text().splitlines()
    for option in (
        "NoNewPrivileges=yes",
        "ProtectSystem=strict",
        "ProtectHome=tmpfs",
        "BindReadOnlyPaths=@INSTALL_DIR@",
        "BindPaths=@DATA_DIR@",
        "ReadWritePaths=@DATA_DIR@",
        "PrivateUsers=yes",  # or /proc/<another process of the same user>/root is a way out
    ):
        assert option in lines, option


def test_the_web_service_has_room_for_connections_that_only_wait() -> None:
    lines = (UNITS / "trafficpi-api.service").read_text().splitlines()
    assert {"MemoryDenyWriteExecute=yes", "LimitNOFILE=65536"} <= set(lines)


def test_systemd_waits_longer_than_everything_the_vision_service_may_wait_for() -> None:
    """Or it is killed with events, trails or a clip still to be written."""
    unit = (UNITS / "trafficpi-vision.service").read_text()
    allowed = int(unit.split("TimeoutStopSec=")[1].split()[0])
    config = ServiceConfig()
    longest = (
        READ_TIMEOUT_S  # a read that is going on
        + config.camera_stop_timeout_s
        + 1.0  # a clean-up in progress
        + 5.0  # the evidence's frames, and then its clips
        + CLOSE_WITHIN_S
        + 2.0  # a look at the drift
        + 2.0  # the heartbeat
        + 5.0  # the web server
    )
    assert longest < allowed
