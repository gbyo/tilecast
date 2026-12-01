#!/usr/bin/env python3
"""Prepare and check a signed desktop profile with real systemd and Weston."""

import base64
from contextlib import ExitStack
import fcntl
import json
import os
from pathlib import Path
import pwd
import subprocess
import sys

import migrate_e2e as m
from update_e2e import stage_tree

sys.path.insert(0, f"{m.EDGE}/renderer-wpe/tests")
from wayland_handoff_probe import identity  # noqa: E402
from wayland_transport_e2e import read_line, start, until  # noqa: E402

USER = "desktop-test"
DISPLAY = "wayland-test"
PROFILE = Path("/etc/tilecast-edge/desktop-session.conf")
SOCKET = Path("/run/tilecast-edge-desktop/probe.sock")
PROBE_RUN = Path("/run/tilecast-edge-migrate")
UNIT_DIR = Path("/etc/systemd/system")
PROBE_UNIT = "tilecast-renderer-wayland-probe.service"
RENDERER_UNIT = "tilecast-renderer.service"
PLAYBACK_SOCKET = "tilecast-renderer.socket"
CONNECTOR = "tilecast-wayland-connector.service"
USER_CTL = ("systemctl", "--user", f"--machine={USER}@.host")


def signed_install():
    work = Path(m.WORK)
    work.mkdir()
    (work / "sbom.cdx.json").write_text('{"bomFormat":"CycloneDX","specVersion":"1.5","components":[]}')
    key = work / "release-key.pem"
    m.run("openssl", "genpkey", "-algorithm", "ed25519", "-out", key)
    public = m.run("openssl", "pkey", "-in", key, "-pubout", "-outform", "DER", capture_output=True).stdout[-32:]
    PROFILE.parent.mkdir()
    (PROFILE.parent / "release-signing-key").write_bytes(base64.b64encode(public))
    stage_tree("0.1.0", f"{m.TARGET}/debug", m.RELEASE)
    m.run(f"{m.RELEASE}/bin/tilecast-edge-migrate", "install", "--from", m.RELEASE)


def refuse(*arguments, reason):
    result = m.run(m.MIGRATE, *arguments, check=False, capture_output=True, text=True, timeout=30)
    assert result.returncode != 0 and reason in result.stderr, (result.stdout, result.stderr)


def check_playback_evidence(address, state):
    drop_in = UNIT_DIR / f"{RENDERER_UNIT}.d"
    drop_in.mkdir()
    (drop_in / "10-logind-fixture.conf").write_text(f"[Service]\nEnvironment=DBUS_SYSTEM_BUS_ADDRESS={address}\n")
    m.run("systemctl", "daemon-reload")
    m.run("systemctl", "start", "tilecast-edge.service", PLAYBACK_SOCKET)

    def status():
        return json.loads(m.output("/opt/tilecast-edge/current/bin/tilecastctl", "--json", "status"))

    def has_evidence():
        sample = status()
        return sample["renderer"].get("platform") == "wayland" and (sample.get("presentation") or {}).get("evidence")

    try:
        assert not (status().get("presentation") or {}).get("evidence")
        m.run(*USER_CTL, "start", CONNECTOR)
        until(has_evidence, 18)
        state.touch()
        until(lambda: not status()["renderer"]["connected"], 8)
        assert not status()["presentation"]["evidence"]
        state.unlink()
        until(has_evidence, 18)
    finally:
        m.run(*USER_CTL, "stop", CONNECTOR, check=False)
        m.run("systemctl", "stop", PLAYBACK_SOCKET, RENDERER_UNIT, "tilecast-web-renderer.service",
              "tilecast-edge.service", check=False)


def main():
    signed_install()
    m.run("useradd", "--create-home", "--uid", "1001", USER)
    account = pwd.getpwnam(USER)
    runtime = Path(f"/run/user/{account.pw_uid}")
    m.run("loginctl", "enable-linger", USER)
    m.run("systemctl", "start", f"user@{account.pw_uid}.service")

    work = Path(m.WORK)
    legacy = work / "tilecast-player.service"
    legacy.write_text("[Service]\nExecStart=/usr/bin/sleep infinity\n")
    m.run(*USER_CTL, "link", legacy)
    m.run(*USER_CTL, "start", legacy.name)
    m.run("systemd-run", "--unit=display-manager.service", "/usr/bin/sleep", "infinity")
    legacy_pid = m.output(*USER_CTL, "show", "--property=MainPID", "--value", legacy.name).strip()
    display_pid = m.output("systemctl", "show", "--property=MainPID", "--value", "display-manager.service").strip()
    assert int(legacy_pid) and int(display_pid)

    refuse("prepare-desktop", "--user", "root", reason="local desktop login account")
    with (PROBE_RUN / "lock").open("rb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        refuse("prepare-desktop", "--user", USER, reason="another migration is running")
        refuse("install", "--from", m.RELEASE, reason="another migration is running")
    conflict = UNIT_DIR / PROBE_UNIT
    conflict.symlink_to("/dev/null")
    refuse("prepare-desktop", "--user", USER, reason="conflicts with an installed file")
    assert conflict.is_symlink() and not PROFILE.exists()
    conflict.unlink()
    for _ in range(2):
        m.run(m.MIGRATE, "prepare-desktop", "--user", USER)
    assert PROFILE.stat().st_mode & 0o777 == 0o600
    refuse("prepare-desktop", "--user", USER, "--seat", "seat1", reason="already selected")
    conflict.chmod(0o666)
    refuse("check-desktop", reason="differs from the signed release")
    conflict.chmod(0o644)
    refuse("check-desktop", reason="desktop_handoff_unavailable")
    assert not SOCKET.exists()

    state = work / "wayland-state"
    config = work / "logind-bus.conf"
    config.write_text(
        f'<busconfig><type>system</type><listen>unix:path={work / "logind-bus"}</listen>'
        '<auth>EXTERNAL</auth><policy context="default"><allow user="*"/>'
        '<allow own="*"/><allow send_destination="*"/><allow receive_sender="*"/></policy></busconfig>'
    )
    with ExitStack() as stack, (work / "weston.log").open("w") as weston_log:
        env = dict(os.environ, LIBGL_ALWAYS_SOFTWARE="1", XDG_RUNTIME_DIR=str(runtime), WAYLAND_DISPLAY=DISPLAY)
        bus = start(stack, ["dbus-daemon", f"--config-file={config}", "--nofork", "--print-address"],
                    stdout=subprocess.PIPE, text=True)
        address = read_line(bus)
        logind = start(stack, [f"{m.RENDERER_BUILD}/wayland-logind-fixture", str(account.pw_uid), str(state)],
                       env=dict(env, DBUS_SYSTEM_BUS_ADDRESS=address), stdout=subprocess.PIPE, text=True)
        assert read_line(logind) == "ready"
        compositor = start(stack, ["weston", "--backend=headless", "--renderer=gl", "--shell=kiosk", "--idle-time=0",
                                   f"--socket={DISPLAY}"], env=env, stdout=weston_log, stderr=weston_log, **identity(account))
        until(lambda: (runtime / DISPLAY).exists() or compositor.poll() is not None)
        assert compositor.poll() is None, (work / "weston.log").read_text()

        drop_in = UNIT_DIR / f"{PROBE_UNIT}.d"
        drop_in.mkdir()
        (drop_in / "10-logind-fixture.conf").write_text(
            f"[Service]\nEnvironment=DBUS_SYSTEM_BUS_ADDRESS={address}\nEnvironment=WAYLAND_DEBUG=client\n"
        )
        m.run("systemctl", "daemon-reload")
        m.run(*USER_CTL, "daemon-reload")
        m.run(*USER_CTL, "set-environment", f"WAYLAND_DISPLAY={DISPLAY}")
        report = json.loads(m.output(m.MIGRATE, "check-desktop"))
        assert report == {"outputs": 1, "usable": True, "presentationFeedback": True}, report
        trace = (PROBE_RUN / "wayland-probe.err").read_text()
        assert "get_registry(" in trace and "wp_presentation" in trace, trace
        assert "get_xdg_surface(" not in trace and ".feedback(" not in trace, trace
        assert not SOCKET.exists()
        assert m.run(*USER_CTL, "is-active", CONNECTOR, check=False, capture_output=True).stdout.strip() == b"inactive"

        m.run(*USER_CTL, "start", CONNECTOR)
        connector_pid = m.output(*USER_CTL, "show", "--property=MainPID", "--value", CONNECTOR).strip()
        state.touch()
        refuse("check-desktop", reason="desktop_session_locked")
        assert m.output(*USER_CTL, "show", "--property=MainPID", "--value", CONNECTOR).strip() == connector_pid
        assert not SOCKET.exists()
        m.run(*USER_CTL, "stop", CONNECTOR)
        state.unlink()
        check_playback_evidence(address, state)

    direct = m.run(m.MIGRATE, "clean-install", check=False, capture_output=True, text=True, timeout=20)
    assert direct.returncode != 0, direct.stdout
    assert m.attempt()["reason"] == "desktop_profile_requires_wayland_cutover"
    for unit in ("tilecast-edge.service", "tilecast-renderer.service", "tilecast-renderer.socket", PROBE_UNIT):
        assert m.run("systemctl", "is-active", unit, check=False, capture_output=True).stdout.strip() == b"inactive"
    assert m.output(*USER_CTL, "show", "--property=MainPID", "--value", legacy.name).strip() == legacy_pid
    assert m.output("systemctl", "show", "--property=MainPID", "--value", "display-manager.service").strip() == display_pid
    print("Wayland preflight passed signed preparation, repeat and conflict handling, no-window check, lock refusal, and signed playback evidence")


if __name__ == "__main__":
    main()
