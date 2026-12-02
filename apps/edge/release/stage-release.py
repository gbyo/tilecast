#!/usr/bin/env python3
"""Assembles an unpacked Tilecast Edge release tree and its unsigned manifest.

The tree is what `tilecast-edge-migrate install --from DIR` installs under
/opt/tilecast-edge/<version>/. The manifest (tilecast-edge-release.json) lists
every file with its size, SHA-256 and mode; build-edge-release.sh signs it
with the Tilecast update key, and the migration integration test signs it
with a throwaway key.

Usage:
  stage-release.py --out DIR --version X.Y.Z --bin-dir DIR --renderer PATH
                   --web-renderer PATH --session-bridge PATH --gst-plugin-dir DIR --runtime-dir DIR --sbom PATH
                   --wpe-version V --base-distribution NAME
                   [--wpe-lib-dir DIR]

With --wpe-lib-dir the staged tree is also made dependency closed: every shared
library its binaries need that the operating system baseline
(system-baseline.txt) does not provide is carried under lib/wpe/lib. See
runtime_closure.py.
"""
import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../scripts/release"))
import release_version  # noqa: E402

import runtime_closure

EDGE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SYSTEM_BASELINE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "system-baseline.txt")
SYSTEM_FILES = [
    ("sysusers.d/tilecast-edge.conf", "packaging/sysusers.d/tilecast-edge.conf"),
    ("tmpfiles.d/tilecast-edge.conf", "packaging/tmpfiles.d/tilecast-edge.conf"),
    ("udev/70-tilecast-display.rules", "packaging/udev/70-tilecast-display.rules"),
    ("modules-load.d/tilecast-edge.conf", "packaging/modules-load.d/tilecast-edge.conf"),
]
DESKTOP_UNITS = (
    "tilecast-renderer.service", "tilecast-renderer.socket", "tilecast-wayland-connector.service",
    "tilecast-renderer-wayland-probe.service", "tilecast-renderer-wayland-probe.socket",
)


def version_code(version):
    """The update version code: the one ordering the server, Edge, Windows and
    Android share (scripts/release/release_version.py). A name from 0.26.0 on
    must be X.Y.Z or X.Y.Z-beta.N; anything else fails the release build."""
    code = release_version.version_code(version)
    if code is None:
        sys.exit(f"stage-release: {version} is not a valid release version")
    return code


# The one source of the Presentation Network helper. Edge carries these exact
# bytes as bin/tilecast-networkd; the legacy installer serves the same file
# (docs/tilecast-edge-airplay.md section 8).
NETWORKD = os.path.join(EDGE, "..", "server", "internal", "httpapi", "install", "tilecast-networkd")


def copy(source, out, relative, mode):
    target = os.path.join(out, relative)
    os.makedirs(os.path.dirname(target), exist_ok=True)
    shutil.copyfile(source, target)
    os.chmod(target, mode)


def stage_uxplay(uxplay_dir, out):
    """UxPlay (GPL-3.0) as a separate program: the binary that the AirPlay
    supervisor starts, the exact source archive it was built from, and its
    license (docs/tilecast-edge-airplay.md §11)."""
    with open(os.path.join(uxplay_dir, "pin")) as handle:
        version = handle.read().split()[0]
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        sys.exit(f"stage-release: UxPlay version {version!r} is malformed")
    copy(os.path.join(uxplay_dir, "uxplay"), out, "bin/uxplay", 0o755)
    copy(os.path.join(uxplay_dir, f"UxPlay-{version}.tar.gz"), out, f"share/tilecast/source/UxPlay-{version}.tar.gz", 0o644)
    copy(os.path.join(uxplay_dir, "LICENSE"), out, "share/doc/tilecast-edge/licenses/uxplay/LICENSE", 0o644)
    notice = os.path.join(out, "share/doc/tilecast-edge/licenses/uxplay/NOTICE")
    with open(notice, "w") as handle:
        handle.write(
            f"bin/uxplay is UxPlay {version} (https://github.com/FDH2/UxPlay), free software under the GNU\n"
            "General Public License version 3 (LICENSE in this directory). It is a separate program that\n"
            "tilecast-airplay starts; no Tilecast code links it. The exact source it was built from is\n"
            f"share/tilecast/source/UxPlay-{version}.tar.gz, and the build steps are\n"
            "apps/edge/release/build-uxplay.sh in the Tilecast source of this release.\n")
    os.chmod(notice, 0o644)


def copy_wpe(prefix, out):
    """Carries the runtime part of the private WPE build under lib/wpe.

    A release holds no symbolic links. A shared library is stored once,
    under the name the loader asks for (its SONAME link, for example
    libWPEWebKit-2.0.so.1); development links, headers and pkg-config files
    are left out.
    """
    soname_targets = set()
    for root, _, names in os.walk(prefix):
        for name in names:
            path = os.path.join(root, name)
            if os.path.islink(path) and re.search(r"\.so\.\d+$", name):
                soname_targets.add(os.path.realpath(path))
    for root, dirs, names in os.walk(prefix):
        relative_root = os.path.relpath(root, prefix)
        if relative_root.split(os.sep)[0] == "include" or relative_root.endswith("pkgconfig"):
            dirs[:] = []
            continue
        for name in names:
            path = os.path.join(root, name)
            relative = os.path.relpath(path, prefix)
            if os.path.islink(path):
                if not re.search(r"\.so\.\d+$", name):
                    continue
                source = os.path.realpath(path)
            elif os.path.realpath(path) in soname_targets:
                continue
            else:
                source = path
            mode = 0o755 if os.access(source, os.X_OK) and not name.endswith((".so",)) and ".so." not in name else 0o644
            copy(source, out, f"lib/wpe/{relative}", mode)


def self_test_fixture(out):
    """The release self-test: the headless e2e playlist (image, H.264 video,
    render tree, layout) with media generated deterministically."""
    base = os.path.join(out, "share", "tilecast", "selftest")
    media = os.path.join(base, "media")
    os.makedirs(media, exist_ok=True)
    shutil.copyfile(os.path.join(EDGE, "renderer-wpe", "tests", "fixtures", "playlist.json"),
                    os.path.join(base, "fixture.json"))
    ffmpeg = ["ffmpeg", "-loglevel", "error", "-y", "-fflags", "+bitexact", "-flags:v", "+bitexact"]
    subprocess.run(ffmpeg + ["-f", "lavfi", "-i", "testsrc=size=1280x720:rate=1", "-frames:v", "1",
                             os.path.join(media, "still.png")], check=True)
    subprocess.run(ffmpeg + ["-f", "lavfi", "-i", "testsrc=size=1280x720:rate=30", "-t", "4",
                             "-c:v", "libx264", "-profile:v", "baseline", "-pix_fmt", "yuv420p",
                             "-x264-params", "threads=1", "-map_metadata", "-1", "-movflags", "+faststart",
                             os.path.join(media, "clip.mp4")], check=True)


def require_plugin_bridge(tree):
    """The heartbeat reports plugin.external-runtime@1, so the packaged WPE
    bridge must enable the Runtime path that serves it. A tree whose bridge
    lacks the flag would make the Server send surfaces the Runtime ignores."""
    path = os.path.join(tree, "share/tilecast/renderer-web/tilecast-bridge.js")
    with open(path, encoding="utf-8") as handle:
        bridge = handle.read()
    if not re.search(r"^\s*externalPluginFrames: true,$", bridge, re.MULTILINE):
        sys.exit("stage-release: the packaged WPE bridge does not enable external plugin frames")


def configured_updater_floor(path, version):
    # The legacy version-code bridge must remain readable by the old helper.
    if path is None or release_version.version_channel(version) is None:
        return None
    with open(path, encoding="utf-8") as handle:
        floor = handle.read().strip()
    if floor == "bootstrap":
        return None
    code = release_version.version_code(floor)
    if code is None or not 0 < code < version_code(version):
        sys.exit("stage-release: the minimum updater version must be an older Edge version")
    return floor


def main():
    parser = argparse.ArgumentParser()
    for name in ("--out", "--version", "--bin-dir", "--renderer", "--web-renderer", "--session-bridge",
                 "--gst-plugin-dir", "--runtime-dir", "--sbom", "--uxplay-dir",
                 "--wpe-version", "--base-distribution"):
        parser.add_argument(name, required=True)
    parser.add_argument("--wpe-lib-dir", help="a private WPE WebKit build to carry under lib/wpe")
    parser.add_argument("--wayland-connector", help="the desktop session connector binary")
    parser.add_argument("--updater-compatibility-file", help="the production Edge updater prerequisite")
    args = parser.parse_args()
    minimum_updater_version = configured_updater_floor(args.updater_compatibility_file, args.version)
    out = os.path.abspath(args.out)
    if os.path.exists(out):
        shutil.rmtree(out)
    os.makedirs(out)

    for name in ("tilecastd", "tilecastctl", "tilecast-edge-migrate", "tilecast-edge-update", "tilecast-airplay"):
        copy(os.path.join(args.bin_dir, name), out, f"bin/{name}", 0o755)
    copy(args.renderer, out, "bin/tilecast-renderer-wpe", 0o755)
    copy(args.web_renderer, out, "bin/tilecast-web-renderer-wpe", 0o755)
    copy(args.session_bridge, out, "bin/tilecast-session-bridge", 0o755)
    if args.wayland_connector:
        copy(args.wayland_connector, out, "bin/tilecast-wayland-connector", 0o755)
        # Older installers only accept the existing packaging directories.
        # Carry the opt-in units outside those directories so they stay inert.
        for name in DESKTOP_UNITS:
            # Older signed helpers accept the original three desktop paths.
            # New probe units are inert release data to those helpers.
            directory = "desktop-probe" if "wayland-probe" in name else "desktop"
            copy(os.path.join(EDGE, "packaging", "desktop", name), out, f"share/tilecast/{directory}/{name}", 0o644)
    copy(NETWORKD, out, "bin/tilecast-networkd", 0o755)
    stage_uxplay(args.uxplay_dir, out)
    copy(os.path.join(args.gst_plugin_dir, "libgsttcmedia.so"), out, "lib/gstreamer-1.0/libgsttcmedia.so", 0o644)
    for root, _, names in os.walk(args.runtime_dir):
        for name in names:
            source = os.path.join(root, name)
            relative = os.path.relpath(source, args.runtime_dir)
            copy(source, out, f"share/tilecast/renderer-web/{relative}", 0o644)
    require_plugin_bridge(out)
    if args.wpe_lib_dir:
        copy_wpe(args.wpe_lib_dir, out)
        # The renderer binaries are already staged: their NEEDED libraries
        # and those of the private WebKit decide what else must travel.
        runtime_closure.carry(out, SYSTEM_BASELINE)
    for directory in ("packaging/systemd", "packaging/systemd-user"):
        with os.scandir(os.path.join(EDGE, directory)) as units:
            for unit in sorted(units, key=lambda entry: entry.name):
                if not unit.is_file(follow_symlinks=False):
                    sys.exit(f"stage-release: unexpected entry {unit.path}")
                copy(unit.path, out, f"{directory}/{unit.name}", 0o644)
    for source, target in SYSTEM_FILES:
        copy(os.path.join(EDGE, "packaging", source), out, target, 0o644)
    copy(args.sbom, out, "share/doc/tilecast-edge/sbom.cdx.json", 0o644)
    self_test_fixture(out)

    files = []
    for root, dirs, names in os.walk(out):
        dirs.sort()
        for name in sorted(names):
            path = os.path.join(root, name)
            relative = os.path.relpath(path, out)
            with open(path, "rb") as handle:
                digest = hashlib.sha256(handle.read()).hexdigest()
            mode = "0755" if os.stat(path).st_mode & 0o111 else "0644"
            files.append({"path": relative, "sha256": digest, "size": os.path.getsize(path), "mode": mode})
    manifest = {
        "schemaVersion": 1,
        "product": "tilecast-edge",
        "platform": "linux",
        "arch": platform.machine(),
        "versionName": args.version,
        "versionCode": version_code(args.version),
        "wpeWebkitVersion": args.wpe_version,
        "baseDistribution": args.base_distribution,
        "files": files,
    }
    if minimum_updater_version is not None:
        manifest["minimumUpdaterVersion"] = minimum_updater_version
    with open(os.path.join(out, "tilecast-edge-release.json"), "w") as handle:
        json.dump(manifest, handle, indent=2, sort_keys=True)
        handle.write("\n")
    print(f"stage-release: {len(files)} files for Tilecast Edge {args.version} in {out}")


if __name__ == "__main__":
    sys.exit(main())
