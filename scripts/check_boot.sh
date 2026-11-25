#!/usr/bin/env bash
# shellcheck disable=SC2016  # the commands are single-quoted for the shell that runs them
# Checks the accelerator and camera stack, for example right after a reboot (the cold-boot check).
# With the systemd services running it checks them; otherwise it runs a 10 s smoke test of its own.
# Prints PASS or FAIL per check and exits non-zero if anything failed.
set -u
export HAILORT_LOGGER_PATH=NONE  # HailoRT would otherwise write hailort.log into the current directory
here="$(cd "$(dirname "$0")" && pwd)"
passed=0; failed=0

check() {
  local name=$1; shift
  local out
  if out=$("$@" 2>&1); then
    printf 'PASS  %s\n' "$name"; passed=$((passed + 1))
  else
    printf 'FAIL  %s\n' "$name"; printf '        %s\n' "$(printf '%s' "$out" | grep -v -E ' INFO | WARN ' | tail -3)"; failed=$((failed + 1))
  fi
}

check "hailo_pci kernel module is loaded"          bash -c 'lsmod | grep -q "^hailo_pci"'
check "DKMS driver is installed for this kernel"   bash -c 'dkms status | grep -q "hailo_pci.*$(uname -r).*installed"'
check "/dev/hailo0 exists"                         test -c /dev/hailo0
check "accelerator reports HAILO8L (or HAILO8)"    bash -c 'hailortcli fw-control identify | grep -E "Device Architecture: HAILO8L?"'
check "no Hailo errors in the kernel log"          bash -c '! sudo -n dmesg | grep -i hailo | grep -i -E "error|fail|timeout"'
check "bootloader is up to date"                   bash -c 'sudo -n rpi-eeprom-update | grep -q "BOOTLOADER: up to date" || { sudo -n rpi-eeprom-update | grep BOOTLOADER; exit 1; }'
check "camera is detected"                         bash -c 'rpicam-hello --list-cameras 2>&1 | grep -q imx708'
check "PCIe link to the accelerator is Gen 3"      bash -c 'sudo -n lspci -vv -s "$(lspci | awk "/Hailo/ {print \$1; exit}")" | grep -q "LnkSta:.*8GT/s"'
# This board's defective RAM page is reserved at boot by an overlay; only check for it
# where that overlay is configured. Reading the addresses in /proc/iomem needs root.
if grep -q '^dtoverlay=trafficpi-badram' /boot/firmware/config.txt 2>/dev/null; then
  check "the defective RAM page is reserved"   bash -c 'sudo -n grep -q "^1dfbb0000-1dfbb3fff : reserved" /proc/iomem'
fi

# With the systemd services running they own the camera and the accelerator, so a second process
# cannot open them: check the running service instead of starting a smoke test of our own.
if systemctl is-active --quiet trafficpi-vision; then
  check "vision service: camera working, over 10 fps" bash -c 'curl -fsS --max-time 3 http://127.0.0.1:8001/health | python3 -c "import json, sys; d = json.load(sys.stdin); assert d[\"status\"] == \"ok\" and d[\"camera\"][\"ok\"] and d[\"fps\"] > 10, d"'
  check "API answers on port 8000"                   curl -fsS --max-time 3 http://127.0.0.1:8000/api/health
  # A driver that warns for every frame (Hailo 4.23, see docs/dev-setup.md) writes a stack trace 30
  # times a second: gigabytes an hour on the card, and the journal keeps minutes instead of weeks.
  check "the kernel is not warning at every frame"   bash -c 'a=$(cat /sys/kernel/warn_count); sleep 3; b=$(cat /sys/kernel/warn_count); [ $((b - a)) -lt 10 ] || { echo "$((b - a)) kernel warnings in 3 s: journalctl -k"; exit 1; }'
else
  check "smoke test: camera + accelerator for 10 s"  python3 -I "$here/smoke_hailo.py" --seconds 10
fi

printf '\n%d passed, %d failed\n' "$passed" "$failed"
[ "$failed" -eq 0 ]
