#!/usr/bin/env python3
"""Tilecast Managed qualification harness on disposable Lima VMs.

Each run creates one fresh VM (Debian 12 or 13, Ubuntu 22.04 or 24.04),
installs Tilecast Managed with the real installer and the exact package and
Server image under test, runs the scenarios of guest.sh, reboots the guest
kernel once, collects sanitized logs, writes one machine-readable result,
and deletes the VM.

    qualify.py run --platform debian-12-arm64 --package DEB \\
        --server-tar TAR --server-image ghcr.io/gbyo/tilecast-server@sha256:... \\
        --out DIR
    qualify.py matrix --platforms debian-12-arm64,ubuntu-24.04-arm64 ... --out DIR
    qualify.py teardown

The result has the format that scripts/release/managed_readiness.py reads.
A run with images that are not part of a verified release records
release.verified false: it is qualification evidence for the branch, never
launch evidence for a release. Scenarios the run cannot cover are reported
as blocked or not-run with the reason, never as passed.

Only VMs whose name starts with "tcq-" are created or deleted.
"""

import argparse
import concurrent.futures
import datetime
import hashlib
import json
import os
import platform as host_platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts", "release"))
import managed_readiness  # noqa: E402

PREFIX = "tcq-"
GUEST_DIR = "/var/tmp/tcq"
POSTGRES_TAG = "postgres:17-alpine"
LIMA_ARCH = {"amd64": "x86_64", "arm64": "aarch64"}

# The steps of guest.sh in order. "reboot" is a real reboot of the guest
# kernel, checked by its boot_id.
STEPS = [
    "unsupported",
    "no_docker_refused",
    "docker",
    "unrelated",
    "port_conflict",
    "signed_flow",
    "install",
    "onboarding",
    "services",
    "network",
    "avahi",
    "backup_restore",
    "reboot",
    "after_reboot",
]

# Why a scenario of the readiness model is not covered by this harness yet.
UNCOVERED = {
    "network.managed-https-public-acme": ("blocked", "needs a public DNS name and inbound ports 80 and 443"),
    "network.cloudflare-tunnel": ("blocked", "needs a Cloudflare account and tunnel token"),
    "network.mixed-local-players-remote-studio": ("blocked", "needs public HTTPS or a tunnel and a Player on the LAN"),
    "network.internet-outage-local-players": ("not-run", "needs a paired Player in the VM network"),
    "network.external-proxy": ("not-run", "the harness does not provision an external reverse proxy"),
    "updates.server-update-verified": ("blocked", "no published Server image with GitHub build provenance and no production trust anchor"),
    "updates.pre-update-backup": ("blocked", "runs only as part of a verified Server update"),
    "updates.failed-migration-rolls-back": ("blocked", "runs only as part of a verified Server update"),
    "updates.supervisor-package-update": ("blocked", "needs a signed inventory that lists a newer Supervisor package"),
    "updates.restic-local-repository": ("not-run", "off-site configuration is driven through Studio; the harness does not drive it yet"),
    "adoption.container-adopted": ("blocked", "adoption resolves its target from the signed release metadata, which needs the production trust anchor"),
    "adoption.player-credentials-kept": ("blocked", "depends on adoption"),
    "adoption.detach-and-attach": ("blocked", "depends on an adopted or verified installation"),
    "adoption.disaster-recovery-fresh-host": ("not-run", "needs a second VM and an off-site repository"),
    "adoption.ordinary-restore-refuses-other-installation": ("not-run", "needs an archive of a second installation"),
}

SECRET_PATTERNS = [
    re.compile(r"(Setup code:\s*)\S+"),
    re.compile(r"(tc_device_)[A-Za-z0-9._-]+"),
    re.compile(r"(Pairing\s+)[A-Za-z0-9._-]{16,}"),
]


def log(message):
    print(f"[{datetime.datetime.now().strftime('%H:%M:%S')}] {message}", flush=True)


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def git(*args):
    return subprocess.run(["git", "-C", ROOT, *args], check=True, capture_output=True, text=True).stdout.strip()


def model_platform(platform_id):
    model = managed_readiness.load()
    for platform in model["platforms"]:
        if platform["id"] == platform_id:
            return model, platform
    raise SystemExit(f"{platform_id} is not a platform of deploy/managed/readiness.json")


def host_arch():
    machine = host_platform.machine().lower()
    return {"arm64": "arm64", "aarch64": "arm64", "x86_64": "amd64", "amd64": "amd64"}.get(machine, machine)


def virtualization_problem(arch):
    """Why this host cannot run a VM of arch, or ""."""
    if not shutil.which("limactl"):
        return "Lima (limactl) is not installed on this host"
    if arch == host_arch():
        return ""
    if shutil.which(f"qemu-system-{LIMA_ARCH[arch]}"):
        return ""
    return f"no {arch} virtualization on this {host_arch()} host: Lima runs native guests only, and qemu-system-{LIMA_ARCH[arch]} is not installed"


class VM:
    def __init__(self, platform, logdir):
        self.platform = platform
        self.name = f"{PREFIX}{platform['id'].replace('.', '')}-{uuid.uuid4().hex[:6]}"
        self.logdir = logdir

    def limactl(self, *args, check=True, timeout=1800):
        return subprocess.run(["limactl", *args], check=check, capture_output=True, text=True, timeout=timeout)

    def start(self):
        template = os.path.join(HERE, "lima", f"{self.platform['os']}-{self.platform['version']}.yaml")
        arguments = ["start", "--tty=false", f"--name={self.name}", "--arch", LIMA_ARCH[self.platform["architecture"]]]
        if self.platform["architecture"] != host_arch():
            arguments += ["--vm-type=qemu"]
        result = self.limactl(*arguments, template, check=False)
        with open(os.path.join(self.logdir, "lima-start.log"), "w") as handle:
            handle.write(result.stdout + result.stderr)
        if result.returncode != 0:
            raise RuntimeError(f"limactl start failed (see {self.logdir}/lima-start.log)")

    def shell(self, command, timeout=3600):
        return self.limactl("shell", self.name, "--", "sudo", "bash", "-c", command, check=False, timeout=timeout)

    def copy_in(self, sources):
        # The Lima user copies the files in; guest.sh reads them as root.
        self.shell(f'install -d -m 0755 -o "$SUDO_USER" {GUEST_DIR}')
        result = self.limactl("copy", *sources, f"{self.name}:{GUEST_DIR}/", check=False)
        if result.returncode != 0:
            raise RuntimeError(f"limactl copy failed: {result.stderr.strip()[-300:]}")

    def copy_out(self, source, target):
        self.limactl("copy", f"{self.name}:{source}", target)

    def reboot(self):
        before = self.shell("cat /proc/sys/kernel/random/boot_id").stdout.strip()
        self.shell("systemctl reboot", timeout=60)
        deadline = datetime.datetime.now() + datetime.timedelta(minutes=10)
        while datetime.datetime.now() < deadline:
            try:
                result = self.shell("cat /proc/sys/kernel/random/boot_id", timeout=60)
            except subprocess.TimeoutExpired:
                continue
            after = result.stdout.strip()
            if result.returncode == 0 and after and after != before:
                return before, after
            subprocess.run(["sleep", "5"])
        raise RuntimeError("the guest did not come back with a new boot_id within 10 minutes")

    def delete(self):
        if self.name.startswith(PREFIX):
            self.limactl("delete", "--force", self.name, check=False)


def build_tuf_tool(arch, workdir):
    output = os.path.join(workdir, "tuf-repository")
    env = dict(os.environ, GOOS="linux", GOARCH=arch, CGO_ENABLED="0", GOWORK="off")
    subprocess.run(
        ["go", "build", "-trimpath", "-o", output, "./internal/release/releasetest/qualification"],
        cwd=os.path.join(ROOT, "apps", "supervisor"), env=env, check=True,
    )
    return output


def sanitize(directory):
    for base, _, files in os.walk(directory):
        for name in files:
            path = os.path.join(base, name)
            try:
                with open(path, encoding="utf-8", errors="replace") as handle:
                    text = handle.read()
            except OSError:
                continue
            clean = text
            for pattern in SECRET_PATTERNS:
                clean = pattern.sub(lambda m: m.group(1) + "<redacted>", clean)
            if clean != text:
                with open(path, "w", encoding="utf-8") as handle:
                    handle.write(clean)


def parse(output, scenarios, notes):
    for line in output.splitlines():
        if line.startswith("TCQ-RESULT|"):
            _, scenario, status, detail = (line.split("|", 3) + [""])[:4]
            if scenarios.get(scenario, {}).get("status") == "failed":
                continue
            scenarios[scenario] = {"id": scenario, "status": status, "detail": detail}
        elif line.startswith("TCQ-NOTE|"):
            notes.append(line.split("|", 2)[2] if line.count("|") >= 2 else line)


def run(args, platform_id, out):
    model, platform = model_platform(platform_id)
    started = datetime.datetime.now(datetime.timezone.utc)
    logdir = os.path.join(out, platform_id)
    os.makedirs(logdir, exist_ok=True)
    package = os.path.abspath(args.package_for(platform["architecture"]))
    scenarios, notes = {}, []
    kernel, virtualization = "", ""
    problem = virtualization_problem(platform["architecture"])
    if not os.path.exists(package):
        problem = problem or f"no Supervisor package for {platform['architecture']}: {package}"
    vm = None
    if problem:
        log(f"{platform_id}: blocked: {problem}")
        for group in model["scenarios"].values():
            for scenario in group:
                scenarios[scenario] = {"id": scenario, "status": "blocked", "detail": problem}
    else:
        vm = VM(platform, logdir)
        virtualization = "lima-vz" if platform["architecture"] == host_arch() else "lima-qemu"
        try:
            with tempfile.TemporaryDirectory(prefix="tcq-") as work:
                tool = build_tuf_tool(platform["architecture"], work)
                env = os.path.join(work, "run.env")
                with open(env, "w") as handle:
                    values = {
                        "PACKAGE": os.path.basename(package), "SERVER_IMAGE": args.server_image,
                        "POSTGRES_TAG": POSTGRES_TAG, "RELEASE_VERSION": args.release_version,
                        "COMMIT": args.commit, "ARCH": platform["architecture"],
                    }
                    handle.write("".join(f"{key}={json.dumps(value)}\n" for key, value in values.items()))
                log(f"{platform_id}: starting {vm.name}")
                vm.start()
                kernel = vm.shell("uname -r").stdout.strip()
                vm.copy_in([os.path.join(HERE, "guest.sh"), os.path.join(ROOT, "deploy", "managed", "install.sh"), package, args.server_tar, tool, env])
                vm.shell(f"mv {GUEST_DIR}/{os.path.basename(args.server_tar)} {GUEST_DIR}/server.tar")
            for step in STEPS:
                log(f"{platform_id}: {step}")
                if step == "reboot":
                    before, after = vm.reboot()
                    notes.append(f"reboot: boot_id {before[:8]} -> {after[:8]}")
                    continue
                result = vm.shell(f"bash {GUEST_DIR}/guest.sh {step}")
                with open(os.path.join(logdir, f"step-{step}.log"), "w") as handle:
                    handle.write(result.stdout + result.stderr)
                parse(result.stdout, scenarios, notes)
            vm.shell(f"bash {GUEST_DIR}/guest.sh collect")
            archive = os.path.join(logdir, "collect.tgz")
            vm.copy_out(f"{GUEST_DIR}/collect.tgz", archive)
            with tarfile.open(archive) as handle:
                handle.extractall(os.path.join(logdir, "guest"), filter="data")
            os.remove(archive)
        except Exception as error:  # noqa: BLE001 - recorded in the result
            notes.append(f"harness error: {error}")
            log(f"{platform_id}: harness error: {error}")
        finally:
            if vm and not args.keep:
                vm.delete()
            elif vm:
                notes.append(f"VM kept: {vm.name}")
        sanitize(logdir)
        for scenario, (status, detail) in UNCOVERED.items():
            scenarios.setdefault(scenario, {"id": scenario, "status": status, "detail": detail})
        for group in model["scenarios"].values():
            for scenario in group:
                scenarios.setdefault(scenario, {"id": scenario, "status": "failed", "detail": "the run did not reach this scenario"})

    dirty = bool(git("status", "--porcelain"))
    result = {
        "schemaVersion": 1,
        "kind": "tilecast-managed-qualification",
        "harness": "scripts/qualification/managed/qualify.py",
        "commit": git("rev-parse", "HEAD"),
        "dirty": dirty,
        "startedAt": started.isoformat(timespec="seconds"),
        "finishedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "platform": {
            "id": platform_id, "os": platform["os"], "version": platform["version"],
            "architecture": platform["architecture"], "kernel": kernel, "virtualization": virtualization,
        },
        "host": {"system": host_platform.system(), "architecture": host_arch(), "lima": lima_version()},
        "artifacts": {
            "release": {"version": args.release_version, "verified": False,
                        "reason": "development installation: the package and Server image under test are not part of a published, verified release"},
            "supervisorPackage": {"name": os.path.basename(package), "sha256": sha256(package) if os.path.exists(package) else ""},
            "serverImage": {"digest": args.server_image.split("@", 1)[-1], "reference": args.server_image},
            "installer": {"name": "deploy/managed/install.sh", "sha256": sha256(os.path.join(ROOT, "deploy", "managed", "install.sh"))},
        },
        "scenarios": sorted(scenarios.values(), key=lambda s: s["id"]),
        "notes": notes,
    }
    path = os.path.join(out, f"{platform_id}.json")
    with open(path, "w") as handle:
        json.dump(result, handle, indent=2)
        handle.write("\n")
    counts = {}
    for scenario in result["scenarios"]:
        counts[scenario["status"]] = counts.get(scenario["status"], 0) + 1
    log(f"{platform_id}: {counts} -> {path}")
    return result


def lima_version():
    try:
        return subprocess.run(["limactl", "--version"], capture_output=True, text=True).stdout.strip().split()[-1]
    except (OSError, IndexError):
        return ""


def teardown(_args):
    result = subprocess.run(["limactl", "list", "--format", "{{.Name}}"], capture_output=True, text=True)
    for name in result.stdout.split():
        if name.startswith(PREFIX):
            log(f"deleting {name}")
            subprocess.run(["limactl", "delete", "--force", name])


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("run", "matrix"):
        command = commands.add_parser(name)
        if name == "run":
            command.add_argument("--platform", required=True)
        else:
            command.add_argument("--platforms", required=True, help="comma-separated platform ids")
            command.add_argument("--parallel", type=int, default=2)
        command.add_argument("--package", action="append", required=True,
                             help="tilecast-supervisor .deb; repeat for each architecture")
        command.add_argument("--server-tar", required=True, help="docker save of the Server image under test")
        command.add_argument("--server-image", required=True, help="ghcr.io/gbyo/tilecast-server@sha256:... of that image")
        command.add_argument("--release-version", default="0.28.0")
        command.add_argument("--out", required=True)
        command.add_argument("--keep", action="store_true", help="keep the VM for inspection")
    commands.add_parser("teardown")
    args = parser.parse_args()
    if args.command == "teardown":
        return teardown(args)
    if not re.fullmatch(r"ghcr\.io/gbyo/tilecast-server@sha256:[0-9a-f]{64}", args.server_image):
        raise SystemExit("--server-image must be ghcr.io/gbyo/tilecast-server@sha256:<digest>")
    packages = {}
    for path in args.package:
        match = re.search(r"_(amd64|arm64)\.deb$", path)
        if not match:
            raise SystemExit(f"{path} is not a tilecast-supervisor_VERSION_ARCH.deb")
        packages[match.group(1)] = path
    args.package_for = lambda arch: packages.get(arch, f"<no {arch} package>")
    args.commit = git("rev-parse", "HEAD")
    args.server_tar = os.path.abspath(args.server_tar)
    os.makedirs(args.out, exist_ok=True)
    platforms = [args.platform] if args.command == "run" else args.platforms.split(",")
    with concurrent.futures.ThreadPoolExecutor(max_workers=getattr(args, "parallel", 1)) as pool:
        results = list(pool.map(lambda p: run(args, p, args.out), platforms))
    failed = [r["platform"]["id"] for r in results if any(s["status"] == "failed" for s in r["scenarios"])]
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
