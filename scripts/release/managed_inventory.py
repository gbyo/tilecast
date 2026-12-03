#!/usr/bin/env python3
"""Writes the Tilecast Managed TUF targets of a published release.

The Supervisor installs only what the signed Tilecast Managed release
metadata lists (docs/tilecast-managed-release-trust.md). For one published
coordinated release this script writes the two kinds of targets that the
maintainers then sign into the TUF repository:

  releases/<version>.json   the release inventory: the Server image digest,
                            the managed service image digests, and the
                            digest of each tilecast-supervisor package
  channels/<channel>.json   the release a channel offers, for each channel
                            the release moves (release_plan.py decides)

Inputs are the published tilecast-release.json, the downloaded
tilecast-supervisor packages of the release, and deploy/managed/release.json,
which pins the managed service images and the compatibility values. The
script only describes. It does not sign, and nothing is installable until
the TUF targets role signs the result.

  managed_inventory.py --release-json tilecast-release.json --packages DIR \\
      --server-platforms linux/amd64 --channels stable,beta --out DIR
"""

import argparse
import hashlib
import json
import os
import re
import sys

import release_version as rv

HERE = os.path.dirname(os.path.abspath(__file__))
MANAGED = os.path.join(HERE, "..", "..", "deploy", "managed", "release.json")
PLATFORMS = {"linux/amd64": "amd64", "linux/arm64": "arm64"}
DIGEST = re.compile(r"^sha256:[0-9a-f]{64}$")
COMMIT = re.compile(r"^[0-9a-f]{40}$")


class InventoryError(Exception):
    pass


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def build(release, managed, packages_dir, server_platforms, channels):
    """Returns {target name: document} for one published release."""
    if release.get("repository") != "gbyo/tilecast":
        raise InventoryError("release is not from gbyo/tilecast")
    version = release.get("version", "")
    parsed = rv.parse_tag("v" + version)
    channel = release.get("channel")
    if parsed.channel != channel:
        raise InventoryError(f"{version} is not a {channel} release")
    if not COMMIT.fullmatch(release.get("commit", "")):
        raise InventoryError("the release has no full commit")
    server = next((c for c in release.get("components", []) if c.get("id") == "server"), None)
    if server is None or server.get("status") != "available" or not DIGEST.fullmatch(server.get("digest", "")):
        raise InventoryError("the release has no available Server image digest")
    if server.get("origin") == "inherited":
        server_commit = (server.get("source") or {}).get("commit", "")
    else:
        server_commit = release["commit"]
    if not COMMIT.fullmatch(server_commit):
        raise InventoryError("the Server image has no full originating commit")
    for platform in server_platforms:
        if platform not in PLATFORMS:
            raise InventoryError(f"{platform} is not a Managed platform")
    # The release records which platforms its Server image provides. An
    # architecture is never offered because a Supervisor package exists for it.
    recorded = server.get("platforms")
    if recorded is not None and not set(server_platforms) <= set(recorded):
        raise InventoryError(f"the Server image provides {', '.join(recorded)}, not {', '.join(server_platforms)}")
    if managed.get("schemaVersion") != 1:
        raise InventoryError("deploy/managed/release.json has an unknown schemaVersion")

    # The packages are the release's own: each one must be an asset of an
    # available Managed component that this release built and verified
    # (release_assemble.py, managed_release.py), with the same digest.
    released = {}
    for component in release.get("components", []):
        if component.get("group") == "managed" or str(component.get("id", "")).startswith("managed-"):
            if component.get("status") == "available" and component.get("origin") == "built":
                for asset in component.get("assets", []):
                    released[asset.get("name")] = asset.get("sha256")
    if not released:
        raise InventoryError("the release does not carry verified Tilecast Managed packages")
    packages = []
    for platform, arch in PLATFORMS.items():
        name = f"tilecast-supervisor_{version}_{arch}.deb"
        path = os.path.join(packages_dir, name)
        if not os.path.isfile(path):
            continue
        if released.get(name) != sha256_file(path):
            raise InventoryError(f"{name} is not the package that the release verified and published")
        packages.append({
            "platform": platform,
            "format": "deb",
            "url": f"https://github.com/{release['repository']}/releases/download/v{version}/{name}",
            "sha256": sha256_file(path),
            "sizeBytes": os.path.getsize(path),
        })
    if not packages:
        raise InventoryError(f"no tilecast-supervisor package of {version} in {packages_dir}")
    postgres = managed["services"]["postgres"]
    if not set(server_platforms).intersection(postgres["platforms"], (p["platform"] for p in packages)):
        raise InventoryError("the Server, PostgreSQL and Supervisor package must share at least one platform")

    # Caddy and cloudflared are approved third-party images. The signed
    # inventory pins their digests; Tilecast does not attest them.
    services = {"postgres": postgres}
    approved = {"proxy": "docker.io/library/caddy:", "tunnel": "docker.io/cloudflare/cloudflared:"}
    for name, prefix in approved.items():
        image = managed["services"].get(name)
        if image is None:
            continue
        reference = image.get("image", "")
        if not reference.startswith(prefix) or "@sha256:" not in reference or not DIGEST.fullmatch(reference.split("@", 1)[1]):
            raise InventoryError(f"the {name} image must be {prefix}<tag>@sha256:<digest>")
        if not set(image.get("platforms", [])) <= set(PLATFORMS):
            raise InventoryError(f"the {name} image lists a platform Managed does not support")
        services[name] = image
    unknown = set(managed["services"]) - {"postgres", *approved}
    if unknown:
        raise InventoryError(f"deploy/managed/release.json names unknown services {sorted(unknown)}")

    inventory = {
        "schemaVersion": 1,
        "version": version,
        "channel": channel,
        "commit": release["commit"],
        "serverCommit": server_commit,
        "server": {"image": f"{server['image']}@{server['digest']}", "platforms": sorted(server_platforms)},
        "services": services,
        "supervisor": {"packages": packages},
        "compatibility": {
            "deploymentSchema": managed["deploymentSchema"],
            "supervisorProtocol": managed["supervisorProtocol"],
        },
    }
    if managed.get("minimumUpgradeFrom"):
        inventory["compatibility"]["minimumUpgradeFrom"] = managed["minimumUpgradeFrom"]

    targets = {f"releases/{version}.json": inventory}
    for name in channels:
        if name not in ("stable", "beta"):
            raise InventoryError(f"{name} is not a channel")
        if name == "stable" and channel != "stable":
            raise InventoryError("a beta release cannot move the stable channel")
        targets[f"channels/{name}.json"] = {"schemaVersion": 1, "channel": name, "version": version}
    return targets


def write(targets, out):
    for name, document in targets.items():
        path = os.path.join(out, *name.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as handle:
            json.dump(document, handle, indent=2, sort_keys=False)
            handle.write("\n")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--release-json", required=True)
    parser.add_argument("--packages", required=True)
    parser.add_argument("--server-platforms", required=True, help="comma-separated, for example linux/amd64")
    parser.add_argument("--channels", default="", help="comma-separated channels the release moves")
    parser.add_argument("--managed", default=MANAGED)
    parser.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    with open(args.release_json) as handle:
        release = json.load(handle)
    with open(args.managed) as handle:
        managed = json.load(handle)
    try:
        targets = build(release, managed, args.packages,
                        [p for p in args.server_platforms.split(",") if p],
                        [c for c in args.channels.split(",") if c])
    except (InventoryError, ValueError) as error:
        print(f"managed inventory: {error}", file=sys.stderr)
        return 1
    write(targets, args.out)
    for name in targets:
        print(name)
    return 0


if __name__ == "__main__":
    sys.exit(main())
