#!/usr/bin/env python3
"""Exercise the real connector and renderer against Weston and fixture logind."""

import argparse
import array
from contextlib import ExitStack
import json
import os
from pathlib import Path
import pwd
import selectors
import socket
import struct
import subprocess
import sys
import tempfile
import time

from wayland_handoff_probe import identity


ADDRESS = Path("/run/tilecast-edge-desktop/wayland.sock")
PROBE_ADDRESS = ADDRESS.with_name("probe.sock")
FIXTURES = Path(__file__).resolve().parents[4] / "packages/edge-protocol/fixtures"
OFFER = FIXTURES / "wayland/offer-v1.hex"
PRESENTATION = "wayland: compositor presented the renderer surface on an output"


def stop(process):
    if process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=3)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=3)


def start(stack, argv, **kwargs):
    process = subprocess.Popen(argv, **kwargs)
    stack.callback(stop, process)
    return process


def read_line(process):
    with selectors.DefaultSelector() as ready:
        ready.register(process.stdout, selectors.EVENT_READ)
        if not ready.select(5):
            raise RuntimeError("fixture did not report readiness")
        return process.stdout.readline().strip()


def until(predicate, seconds=10):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.05)
    raise RuntimeError("fixture did not become ready")


def launch_renderer():
    saved, purpose, *argv = sys.argv[2:]
    fd = int(saved)
    os.dup2(fd, 3, inheritable=True)
    if fd != 3:
        os.close(fd)
    os.environ.update(LISTEN_PID=str(os.getpid()), LISTEN_FDS="1", LISTEN_FDNAMES=purpose)
    os.execv(argv[0], argv)


def offer_bad_descriptor():
    count = int(sys.argv[2])
    marker = bytes.fromhex(OFFER.read_text())
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as channel, open("/dev/null", "rb") as file:
        channel.connect(str(ADDRESS))
        rights = array.array("i", [file.fileno()] * count)
        channel.sendmsg([marker], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, rights)])


def offer_probe_descriptor():
    # Keep the same lease as the real connector and identify the offered
    # open file description so the test can check WebKit's inherited FDs.
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as channel:
        channel.connect(sys.argv[3])
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as display:
            display.connect(sys.argv[2])
            rights = array.array("i", [display.fileno()])
            channel.sendmsg([bytes.fromhex(OFFER.read_text())], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, rights)])
            print(os.fstat(display.fileno()).st_ino, flush=True)
        channel.recv(1)


def stall_display():
    # The handoff accepts only a display whose listener belongs to the
    # desktop user, so this account must call listen(). Never accept.
    path = Path(sys.argv[2])
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as stalled:
        stalled.bind(str(path))
        stalled.listen()
        print("ready", flush=True)
        sys.stdin.read()


def sandboxed_web_processes(renderer_pid):
    table = {}
    for process in Path("/proc").glob("[0-9]*"):
        try:
            stat = (process / "stat").read_text()
        except FileNotFoundError:
            continue
        _, _, command = stat.partition("(")
        name, _, status = command.rpartition(")")
        table[int(process.name)] = (name, int(status.split()[1]))
    children = []
    for pid, (name, parent) in table.items():
        if name != "WPEWebProcess":
            continue
        sandboxed = False
        while parent in table and parent != renderer_pid:
            name, parent = table[parent]
            sandboxed |= name == "bwrap"
        if parent == renderer_pid:
            assert sandboxed, f"WebKit process {pid} ran outside bubblewrap"
            children.append(Path(f"/proc/{pid}"))
    return children


def descriptor_targets(process):
    targets = []
    for fd in (process / "fd").iterdir():
        try:
            targets.append(os.readlink(fd))
        except FileNotFoundError:
            continue
    return targets


def ipc_fixture(name):
    return json.loads((FIXTURES / "ipc/valid" / f"{name}.json").read_text())["frame"]


def read_frame(stream):
    header = stream.read(4)
    assert len(header) == 4, "renderer closed its test IPC session"
    size = struct.unpack(">I", header)[0]
    assert 0 < size <= 4 * 1024 * 1024, size
    return json.loads(stream.read(size))


def send_frame(channel, frame):
    payload = json.dumps(frame).encode()
    channel.sendall(struct.pack(">I", len(payload)) + payload)


def wait_for_frame(stream, predicate):
    for _ in range(30):
        frame = read_frame(stream)
        if predicate(frame):
            return frame
    raise AssertionError("renderer did not report the expected frame")


def check_activation_output(channel):
    with channel, channel.makefile("rb") as stream:
        channel.settimeout(5)
        hello = read_frame(stream)
        assert hello["type"] == "hello" and "wayland-output-v1" in hello["features"], hello
        welcome = ipc_fixture("welcome")
        welcome["features"] = ["wayland-output-v1"]
        send_frame(channel, welcome)
        wait_for_frame(stream, lambda frame: frame.get("event") == "renderer.ready")
        fixture = ipc_fixture("event-renderer-output")
        activate = ipc_fixture("event-activate-idle")
        for sequence in (1, 2):
            generation = sequence + 1
            activate["seq"] = sequence
            activate["data"]["generation"] = generation
            activate["data"]["presentation"]["message"] = f"Proof for generation {generation}"
            send_frame(channel, activate)
            events = []

            def presented(frame):
                events.append(frame)
                return frame.get("event") == "renderer.output" and frame["data"]["state"] == "presented"

            result = wait_for_frame(stream, presented)
            expected = fixture["data"]
            expected["activation"]["generation"] = generation
            assert result["data"] == expected, result
            assert any(frame.get("event") == "renderer.progress" and frame["data"]["kind"] == "surface_shown"
                       and frame["data"]["activation"] == expected["activation"] for frame in events), events

        # Replay the identical activation just as a late website helper does.
        # The Runtime acknowledges it without a second paint report.
        activate["seq"] = 3
        send_frame(channel, activate)
        wait_for_frame(stream, lambda frame: frame.get("event") == "presentation.accepted")
        channel.settimeout(14)
        assert wait_for_frame(stream, presented)["data"] == expected
        send_frame(channel, {"type": "event", "seq": 4, "event": "presentation.clear", "data": {"reason": "test"}})
        withdrawn = wait_for_frame(stream, lambda frame: frame.get("event") == "renderer.output")
        assert withdrawn["data"] == {**expected, "state": "unavailable"}, withdrawn


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("renderer", "connector", "logind", "runtime", "gst"):
        parser.add_argument(f"--{arg}", required=True)
    args = parser.parse_args()
    if os.geteuid() != 0:
        parser.error("use a disposable root test container")
    desktop = pwd.getpwnam("nobody")
    renderer = pwd.getpwnam("daemon")
    with ExitStack() as stack:
        # A sandbox subprocess can finish its cache write after the renderer
        # exits. The harness runs in a disposable container with a private /tmp.
        root = Path(stack.enter_context(tempfile.TemporaryDirectory(
            prefix="tilecast-transport-", ignore_cleanup_errors=True,
        )))
        root.chmod(0o755)
        state = root / "session-state"
        runtime = Path(f"/run/user/{desktop.pw_uid}")
        # Refuse to run on a machine using either endpoint.
        runtime.mkdir(mode=0o700)
        stack.callback(runtime.rmdir)
        os.chown(runtime, desktop.pw_uid, desktop.pw_gid)
        ADDRESS.parent.mkdir(mode=0o755)
        stack.callback(ADDRESS.parent.rmdir)
        def listen(address):
            endpoint = stack.enter_context(socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET))
            endpoint.bind(str(address))
            stack.callback(address.unlink)
            address.chmod(0o666)
            endpoint.listen(4)
            return endpoint

        listener = listen(ADDRESS)
        probe_listener = listen(PROBE_ADDRESS)
        media = stack.enter_context(socket.socket(socket.AF_UNIX))
        media.bind(str(root / "media.sock"))
        media.listen()
        env = dict(os.environ, PATH="/usr/bin:/bin", LC_ALL="C", LIBGL_ALWAYS_SOFTWARE="1")
        config = root / "bus.conf"
        config.write_text(
            f'<busconfig><type>system</type><listen>unix:path={root / "bus"}</listen>'
            '<auth>EXTERNAL</auth><policy context="default"><allow user="*"/>'
            '<allow own="*"/><allow send_destination="*"/><allow receive_sender="*"/></policy></busconfig>'
        )
        bus = start(stack, ["dbus-daemon", f"--config-file={config}", "--nofork", "--print-address"],
                    stdout=subprocess.PIPE, text=True)
        env["DBUS_SYSTEM_BUS_ADDRESS"] = read_line(bus)
        logind = start(stack, [args.logind, str(desktop.pw_uid), str(state)], env=env,
                       stdout=subprocess.PIPE, text=True)
        if read_line(logind) != "ready":
            raise RuntimeError("logind fixture failed")

        with (root / "weston.log").open("w") as log:
            compositor = start(
                stack, ["weston", "--backend=headless", "--renderer=gl", "--shell=kiosk",
                        "--idle-time=0", "--socket=wayland-test"],
                env=dict(env, XDG_RUNTIME_DIR=str(runtime)), stdout=log, stderr=log, **identity(desktop),
            )
        until(lambda: (runtime / "wayland-test").exists() or compositor.poll() is not None)
        assert compositor.poll() is None, (root / "weston.log").read_text()

        def launch(label, *renderer_options, endpoint=None, daemon_socket=None):
            home = root / "renderer"
            if not home.exists():
                home.mkdir(mode=0o700)
                os.chown(home, renderer.pw_uid, renderer.pw_gid)
            temp = home / "tmp"
            temp.mkdir(mode=0o700, exist_ok=True)
            os.chown(temp, renderer.pw_uid, renderer.pw_gid)
            trace = root / f"{label}.log"
            probe = "--probe-wayland" in renderer_options
            if endpoint is None:
                endpoint = probe_listener if probe else listener
            descriptor_name = "wayland-probe" if probe else "wayland-session"
            with trace.open("w") as stream:
                process = start(
                    stack, [sys.executable, __file__, "--launch", str(endpoint.fileno()), descriptor_name, args.renderer,
                            "--platform=wayland", f"--desktop-uid={desktop.pw_uid}",
                            f"--socket={daemon_socket or root / 'no-daemon.sock'}", f"--media-socket={root / 'media.sock'}",
                            f"--runtime-dir={args.runtime}", f"--gst-plugin-dir={args.gst}", "--exit-after=15",
                            *renderer_options],
                    env=dict(env, HOME=str(home), XDG_RUNTIME_DIR=str(home), TMPDIR=str(temp), WAYLAND_DEBUG="client"),
                    pass_fds=(endpoint.fileno(),), stdout=stream, stderr=stream, **identity(renderer),
                )
            return process, trace

        def rejected(process, trace, reason):
            assert process.wait(timeout=8) == 4, trace.read_text()
            assert reason in trace.read_text(), trace.read_text()

        def fullscreen(process, trace):
            until(lambda: "set_fullscreen(" in trace.read_text() or process.poll() is not None)
            assert process.poll() is None, trace.read_text()

        def presented(process, trace):
            until(lambda: PRESENTATION in trace.read_text() or process.poll() is not None)
            output = trace.read_text()
            assert process.poll() is None and PRESENTATION in output, output
            feedback = [line for line in output.splitlines() if "wp_presentation_feedback" in line]
            assert any(".sync_output(" in line for line in feedback), output
            assert any(".presented(" in line for line in feedback), output

        def offer_probe(address=ADDRESS):
            return start(stack, [sys.executable, __file__, "--probe-rights", str(runtime / "wayland-test"), str(address)],
                         stdout=subprocess.PIPE, text=True, **identity(desktop))

        state.mkdir()
        receiver, trace = launch("ambiguous")
        probe = offer_probe()
        rejected(receiver, trace, "desktop_session_ambiguous")
        assert probe.wait(timeout=5) == 0, "a rejected session left its connector queued"
        state.rmdir()
        receiver, trace = launch("wrong-uid")
        with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as wrong:
            wrong.connect(str(ADDRESS))
            rejected(receiver, trace, "desktop_handoff_unavailable")
        for count in (1, 8):
            receiver, trace = launch(f"bad-rights-{count}")
            subprocess.run([sys.executable, __file__, "--bad-rights", str(count)], check=True, timeout=5,
                           **identity(desktop))
            rejected(receiver, trace, "desktop_handoff_unavailable")

        rejected(*launch("wrong-probe-socket", "--probe-wayland", endpoint=listener), "desktop_listener_unavailable")
        rejected(*launch("wrong-playback-socket", endpoint=probe_listener), "desktop_listener_unavailable")
        receiver, trace = launch("display-probe", "--probe-wayland")
        probe = offer_probe(PROBE_ADDRESS)
        assert receiver.wait(timeout=8) == 0, trace.read_text()
        assert probe.wait(timeout=5) == 0
        trace_content = trace.read_text()
        assert "get_xdg_surface(" not in trace_content, trace_content
        assert PRESENTATION not in trace_content, trace_content
        assert ".feedback(" not in trace_content, trace_content
        reports = [json.loads(line) for line in trace_content.splitlines() if line.startswith("{")]
        assert reports == [{"usable": True, "outputs": 1, "presentationFeedback": True}], trace_content
        # The compositor can accept a socket while never answering a registry
        # request. A socket with no reader simulates that without timing races.
        frozen = runtime / "wayland-frozen"
        stack.callback(frozen.unlink, missing_ok=True)
        stalled = start(stack, [sys.executable, __file__, "--stall-display", str(frozen)],
                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, **identity(desktop))
        if read_line(stalled) != "ready":
            raise RuntimeError("stalled display fixture failed")
        receiver, trace = launch("display-probe-frozen", "--probe-wayland")
        probe = start(stack, [sys.executable, __file__, "--probe-rights", str(frozen), str(PROBE_ADDRESS)],
                      stdout=subprocess.PIPE, text=True, **identity(desktop))
        rejected(receiver, trace, "desktop_probe_timeout")
        assert probe.wait(timeout=5) == 0
        stop(stalled)
        frozen.unlink()
        state.touch()
        receiver, trace = launch("display-probe-locked", "--probe-wayland")
        probe = offer_probe(PROBE_ADDRESS)
        rejected(receiver, trace, "desktop_session_locked")
        assert probe.wait(timeout=5) == 0
        state.unlink()

        receiver, trace = launch("descriptor-lifetime")
        probe = offer_probe()
        inode = int(read_line(probe))
        fullscreen(receiver, trace)
        until(lambda: sandboxed_web_processes(receiver.pid) or receiver.poll() is not None)
        children = sandboxed_web_processes(receiver.pid)
        assert children, trace.read_text()
        descriptor = f"socket:[{inode}]"
        assert descriptor in descriptor_targets(Path(f"/proc/{receiver.pid}"))
        for child in children:
            assert descriptor not in descriptor_targets(child)
            assert not any(entry.startswith(b"WAYLAND_SOCKET=")
                           for entry in (child / "environ").read_bytes().split(b"\0"))
        stop(probe)
        rejected(receiver, trace, "desktop_handoff_closed")

        connector = start(stack, [args.connector], env=dict(env, WAYLAND_DISPLAY="wayland-test"), **identity(desktop))
        receiver, trace = launch("active")
        fullscreen(receiver, trace)
        presented(receiver, trace)
        state.touch()
        rejected(receiver, trace, "desktop_session_locked")
        rejected(*launch("already-locked"), "desktop_session_locked")
        assert not list((root / "renderer" / "tmp").glob("tilecast-present-*")), "rejected handoff leaked relay directories"
        state.unlink()
        receiver, trace = launch("resumed")
        fullscreen(receiver, trace)
        presented(receiver, trace)
        state.symlink_to(root / "no-session")
        rejected(receiver, trace, "desktop_session_unavailable")
        state.unlink()
        receiver, trace = launch("new-session")
        fullscreen(receiver, trace)
        stop(connector)
        rejected(receiver, trace, "desktop_handoff_closed")

        proof_socket = root / "proof.sock"
        daemon = stack.enter_context(socket.socket(socket.AF_UNIX, socket.SOCK_STREAM))
        daemon.bind(str(proof_socket))
        proof_socket.chmod(0o666)
        daemon.listen(1)
        daemon.settimeout(8)
        receiver, trace = launch("activation-output", "--exit-after=35", daemon_socket=proof_socket)
        probe = offer_probe()
        read_line(probe)
        try:
            check_activation_output(daemon.accept()[0])
        except (AssertionError, OSError) as error:
            raise AssertionError(trace.read_text()) from error
        stop(probe)
        rejected(receiver, trace, "desktop_handoff_closed")

        receiver, trace = launch("compositor-loss")
        probe = offer_probe()
        read_line(probe)
        presented(receiver, trace)
        stop(compositor)
        rejected(receiver, trace, "compositor disconnected")
        assert probe.wait(timeout=5) == 0
        print("Wayland desktop transport passed UID, descriptor, WebKit inheritance, preflight, activation output, lock, logout, reconnect, lease and compositor-loss checks")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--launch":
        launch_renderer()
    elif len(sys.argv) > 1 and sys.argv[1] == "--bad-rights":
        offer_bad_descriptor()
    elif len(sys.argv) > 1 and sys.argv[1] == "--probe-rights":
        offer_probe_descriptor()
    elif len(sys.argv) > 1 and sys.argv[1] == "--stall-display":
        stall_display()
    else:
        main()
