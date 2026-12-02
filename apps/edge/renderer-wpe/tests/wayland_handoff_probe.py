#!/usr/bin/env python3
"""Probe WPEPlatform's connected Wayland fd on a headless Weston compositor.

Run in a disposable Linux test container with Weston and the release-mode
renderer installed. The root test driver drops privileges for all participants.
This probes descriptor inheritance and fullscreen, independent of production
session authority, logind, playback settlement, or physical display hardware.
"""

import argparse
import array
import os
from pathlib import Path
import pwd
import socket
import subprocess
import sys
import tempfile
import time


def send_descriptor(channel, compositor):
    with socket.socket(fileno=channel) as courier, socket.socket(socket.AF_UNIX) as display:
        display.connect(compositor)
        rights = array.array("i", [display.fileno()])
        courier.sendmsg([b"W"], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, rights)])


def receive_descriptor(courier):
    rights = array.array("i")
    data, control, flags, _ = courier.recvmsg(1, socket.CMSG_SPACE(rights.itemsize), socket.MSG_CMSG_CLOEXEC)
    for level, kind, payload in control:
        if (level, kind) == (socket.SOL_SOCKET, socket.SCM_RIGHTS):
            rights.frombytes(payload[: len(payload) - len(payload) % rights.itemsize])
    if data != b"W" or flags & (socket.MSG_TRUNC | socket.MSG_CTRUNC) or len(rights) != 1:
        for fd in rights:
            os.close(fd)
        raise RuntimeError("expected one connected Wayland descriptor")
    return rights[0]


def identity(account):
    return {"user": account.pw_uid, "group": account.pw_gid, "extra_groups": []}


def runtime(root, label, account):
    path = root / label
    path.mkdir(mode=0o700)
    os.chown(path, account.pw_uid, account.pw_gid)
    return path


def trace_display(argv, env, account, log, descriptors=(), disconnect=None):
    with log.open("w") as stream:
        process = subprocess.Popen(
            argv, env=dict(env, WAYLAND_DEBUG="client"), pass_fds=descriptors,
            stdout=stream, stderr=stream, **identity(account),
        )
        try:
            until = time.monotonic() + 8
            while process.poll() is None and time.monotonic() < until:
                if "set_fullscreen(" in log.read_text(errors="replace"):
                    if disconnect is not None:
                        time.sleep(0.4)
                        disconnect()
                        status = process.wait(timeout=8)
                        if status != 4:
                            detail = log.read_text(errors="replace")[-6000:]
                            raise RuntimeError(f"renderer exited with {status}, expected the Wayland display error:\n{detail}")
                    break
                time.sleep(0.1)
        finally:
            process.terminate()
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=2)
    return log.read_text(errors="replace")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--renderer", type=Path, required=True)
    parser.add_argument("--runtime-dir", type=Path, required=True)
    parser.add_argument("--gst-plugin-dir", type=Path, required=True)
    parser.add_argument("--require-fullscreen", action="store_true")
    parser.add_argument("--require-compositor-loss", action="store_true")
    args = parser.parse_args()
    if os.geteuid() != 0:
        parser.error("run the test driver as root in a disposable Linux container")
    desktop = pwd.getpwnam("nobody")
    renderer = pwd.getpwnam("daemon")
    env = {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "LIBGL_ALWAYS_SOFTWARE": "1", "GALLIUM_DRIVER": "llvmpipe"}
    with tempfile.TemporaryDirectory(prefix="tilecast-wayland-") as directory, socket.socket(socket.AF_UNIX) as media:
        root = Path(directory)
        root.chmod(0o755)
        desktop_dir = runtime(root, "desktop", desktop)
        renderer_dir = runtime(root, "renderer", renderer)
        display = desktop_dir / "wayland-probe"
        # The release renderer waits for the media socket before creating a
        # view because WebKit cannot sandbox a path that does not exist yet.
        media_path = root / "media.sock"
        media.bind(str(media_path))
        media.listen()
        with (root / "weston.log").open("w+") as log:
            compositor = subprocess.Popen(
                ["weston", "--backend=headless", "--renderer=gl", "--shell=kiosk",
                 "--idle-time=0", f"--socket={display.name}"],
                env=dict(env, XDG_RUNTIME_DIR=str(desktop_dir)), stdout=log, stderr=log, **identity(desktop),
            )
            try:
                until = time.monotonic() + 10
                while not display.exists() and compositor.poll() is None and time.monotonic() < until:
                    time.sleep(0.05)
                if not display.exists():
                    log.seek(0)
                    raise RuntimeError(f"Weston did not create its socket:\n{log.read()}")
                argv = [
                    str(args.renderer), "--platform=wayland", f"--socket={root / 'no-daemon.sock'}",
                    f"--media-socket={media_path}",
                    f"--runtime-dir={args.runtime_dir}", f"--gst-plugin-dir={args.gst_plugin_dir}", "--exit-after=12",
                ]
                child_env = dict(
                    env, HOME=str(renderer_dir), XDG_RUNTIME_DIR=str(renderer_dir), WAYLAND_DISPLAY=str(display),
                )
                direct = subprocess.run(argv, env=child_env, capture_output=True, text=True, timeout=10, **identity(renderer))
                if direct.returncode != 4 or "cannot open wayland display" not in direct.stderr:
                    raise RuntimeError(f"renderer unexpectedly reached the desktop runtime tree:\n{direct.stderr}")

                baseline = trace_display(
                    argv, dict(child_env, HOME=str(desktop_dir), XDG_RUNTIME_DIR=str(desktop_dir)),
                    desktop, root / "same-user.log",
                )
                receiver, sender = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
                with receiver, sender:
                    subprocess.run(
                        [sys.executable, __file__, "--send-descriptor", str(sender.fileno()), str(display)],
                        check=True, pass_fds=(sender.fileno(),), env=env, timeout=10, **identity(desktop),
                    )
                    receiver.settimeout(5)
                    fd = receive_descriptor(receiver)
                try:
                    messages = trace_display(
                        argv, dict(child_env, WAYLAND_SOCKET=str(fd)), renderer, root / "passed-fd.log", (fd,),
                        disconnect=compositor.terminate if args.require_compositor_loss else None,
                    )
                finally:
                    os.close(fd)
                if "wl_registry#" not in messages or '"xdg_wm_base"' not in messages:
                    raise RuntimeError(f"WPE did not connect over the passed descriptor:\n{messages}")
                print("WPEPlatform Wayland reached the compositor registry across separate UIDs")
                if "set_fullscreen(" in messages:
                    print("WPEPlatform requested fullscreen over the passed descriptor")
                else:
                    print("No fullscreen request over the passed descriptor")
                    if "set_fullscreen(" not in baseline:
                        print("The same-user control also did not request fullscreen")
                    if args.require_fullscreen or args.require_compositor_loss:
                        raise RuntimeError(messages)
                if args.require_compositor_loss:
                    if "wayland: compositor disconnected" not in messages:
                        raise RuntimeError("renderer did not report the Wayland session loss")
                    print("Renderer reported compositor loss and exited for supervision")
            finally:
                compositor.terminate()
                compositor.wait(timeout=10)


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--send-descriptor":
        send_descriptor(int(sys.argv[2]), sys.argv[3])
    else:
        main()
