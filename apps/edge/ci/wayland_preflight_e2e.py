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
    return public


def refuse(*arguments, reason):
    result = m.run(m.MIGRATE, *arguments, check=False, capture_output=True, text=True, timeout=30)
    assert result.returncode != 0 and reason in result.stderr, (result.stdout, result.stderr)


def check_playback_evidence(address, state):
    drop_in = UNIT_DIR / f"{RENDERER_UNIT}.d"
    drop_in.mkdir()
    (drop_in / "10-logind-fixture.conf").write_text(f"[Service]\nEnvironment=DBUS_SYSTEM_BUS_ADDRESS={address}\n")
    m.run("systemctl", "daemon-reload")
    m.run("systemctl", "enable", PLAYBACK_SOCKET)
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
        m.run("systemctl", "disable", PLAYBACK_SOCKET)
        m.run("systemctl", "stop", PLAYBACK_SOCKET, RENDERER_UNIT, "tilecast-web-renderer.service",
              "tilecast-edge.service", check=False)


def assert_desktop_stopped():
    for unit in ("tilecast-edge.service", "tilecast-web-renderer.service", RENDERER_UNIT, PLAYBACK_SOCKET,
                 PROBE_UNIT, "tilecast-edge-update.socket"):
        enabled, active = m.unit_state(unit)
        assert enabled not in ("enabled", "enabled-runtime") and active in ("inactive", "failed"), (unit, enabled, active)
    assert not Path("/run/tilecast-edge-desktop/wayland.sock").exists()
    assert not SOCKET.exists()


def wait_migrator_idle():
    until(lambda: m.unit_state("tilecast-edge-migrate.service")[1] in ("inactive", "failed"), 30)


def check_migration(public, state, display_pid):
    """Exercise real import, rollback after evidence loss, then acceptance."""
    m.setup_server_and_legacy(public, reuse_server=True)
    arguments = (m.MIGRATE, "migrate", "--kiosk", m.KIOSK, "--desktop", USER)
    rollback_arguments = (*arguments, "--settle-seconds", "120")
    before = m.legacy_digests()
    state.touch()
    try:
        result = m.run(*rollback_arguments, check=False, capture_output=True, text=True, timeout=300)
        assert result.returncode != 0 and m.attempt()["phase"] == "refused", result.stdout
        assert "desktop_session_locked" in m.attempt()["reason"], m.attempt()
        assert m.legacy_state() == ("enabled", "active")
        assert_desktop_stopped()
    finally:
        state.unlink()
    wait_migrator_idle()
    process = subprocess.Popen(rollback_arguments, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    def settling_or_exited():
        if process.poll() is not None:
            return True
        try:
            return m.attempt()["phase"] == "settling"
        except FileNotFoundError:
            # A retry clears the previous attempt before publishing its new state.
            return False

    try:
        until(settling_or_exited, 180)
        assert process.poll() is None, process.communicate()[0] if process.poll() is not None else ""
        state.touch()
        output, _ = process.communicate(timeout=300)
        assert process.returncode != 0 and m.attempt()["phase"] == "rolled_back", output
        assert m.attempt()["reason"].startswith("settlement_timeout:"), m.attempt()
        assert_desktop_stopped()
        assert m.legacy_state() == ("enabled", "active")
        assert m.legacy_digests() == before
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        state.unlink(missing_ok=True)
    wait_migrator_idle()
    # Allow the production settlement budget for acceptance, as in migrate_e2e.
    # Renderer startup and Server reconciliation precede the 60 s stable window.
    result = m.run(*arguments, "--settle-seconds", "600", check=False, capture_output=True, text=True, timeout=900)
    assert result.returncode == 0 and m.attempt()["phase"] == "accepted", result.stdout + result.stderr
    attempt = m.attempt()
    assert attempt["backend"] == "wayland" and not attempt["displayUnits"], attempt
    assert attempt["settlement"]["presentation"]["evidence"], attempt
    assert attempt["settlement"]["renderer"]["platform"] == "wayland", attempt
    assert m.legacy_state() == ("disabled", "inactive")
    assert m.legacy_digests() == before
    assert m.unit_state(PLAYBACK_SOCKET) == ("enabled", "active")
    assert m.unit_state(RENDERER_UNIT) == ("static", "active")
    assert m.output("systemctl", "show", "--property=MainPID", "--value", "display-manager.service").strip() == display_pid


def check_clean_install(display_pid):
    result = m.run(m.MIGRATE, "clean-install", "--desktop", USER, "--settle-seconds", "120",
                   check=False, capture_output=True, text=True, timeout=300)
    assert result.returncode == 0 and m.attempt()["phase"] == "accepted", result.stdout + result.stderr
    attempt = m.attempt()
    assert attempt["backend"] == "wayland" and not attempt["displayUnits"], attempt
    assert attempt["settlement"]["presentation"]["evidence"], attempt
    assert attempt["settlement"]["renderer"]["platform"] == "wayland", attempt
    assert m.unit_state(PLAYBACK_SOCKET) == ("enabled", "active")
    assert m.output("systemctl", "show", "--property=MainPID", "--value", "display-manager.service").strip() == display_pid


def main(clean=False):
    public = signed_install()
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

        # A compositor-managed connector can be running before the probe.
        # Use a transient user service so its lifecycle is independent of
        # the signed unit's playback/probe conditions.
        manual = start(stack, ["/opt/tilecast-edge/current/bin/tilecast-wayland-connector"],
                       env=env, **identity(account))
        state.touch()
        refuse("check-desktop", reason="desktop_session_locked")
        assert manual.poll() is None
        assert not SOCKET.exists()
        manual.terminate()
        manual.wait(timeout=10)
        state.unlink()
        check_playback_evidence(address, state)
        direct = m.run(m.MIGRATE, "clean-install", check=False, capture_output=True, text=True, timeout=30)
        assert direct.returncode != 0, direct.stdout
        assert m.attempt()["reason"] == "desktop_profile_requires_wayland_cutover"
        assert_desktop_stopped()
        assert m.output(*USER_CTL, "show", "--property=MainPID", "--value", legacy.name).strip() == legacy_pid
        m.run(*USER_CTL, "stop", legacy.name)
        wait_migrator_idle()
        if clean:
            check_clean_install(display_pid)
        else:
            check_migration(public, state, display_pid)

    print("Wayland preflight and real daemon evidence passed; " +
          ("clean installation accepted" if clean else "Legacy import, session-loss rollback and migration acceptance passed"))


if __name__ == "__main__":
    main(clean="--clean" in sys.argv[1:])
