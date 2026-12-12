// Tilecast Managed on the public site. deploy/managed/readiness.json is the
// one readiness model (scripts/release/managed_readiness.py owns its rules).
// The production bootstrap and recommendation require a launch record.
// A separate, explicitly selected early-access bootstrap is available
// for the pinned signed release while host qualification continues.

const REPOSITORY = "https://github.com/gbyo/tilecast";
const STABLE = /^\d+\.\d+\.\d+$/;
const SHA256 = /^[a-f0-9]{64}$/;
export const INSTALLER = "tilecast-managed-install.sh";
export const CONTAINER_INSTALLER_URL =
  "https://tilecast.org/install-container.sh";

const STAGE_LABELS = {
  development: "In development",
  qualification: "In qualification",
  release: "Early access",
  enabled: "Released",
};

/** The launch record, checked again here so a bad record fails the build. */
function launchRecord(launch) {
  const problems = [];
  if (!STABLE.test(launch?.version ?? ""))
    problems.push("version must be a Stable release");
  if (launch?.installer?.name !== INSTALLER)
    problems.push(`installer.name must be ${INSTALLER}`);
  if (!SHA256.test(launch?.installer?.sha256 ?? ""))
    problems.push("installer.sha256 must be a SHA-256 digest");
  if (!Array.isArray(launch?.platforms) || launch.platforms.length === 0)
    problems.push("platforms must list the supported platforms");
  if (problems.length)
    throw new Error(
      `deploy/managed/readiness.json launch: ${problems.join("; ")}`,
    );
  return launch;
}

/**
 * @typedef {object} ManagedPlatform
 * @property {string} id
 * @property {string} os
 * @property {string} version
 * @property {string} architecture
 * @property {string} name
 * @property {boolean} qualified
 * @property {boolean} supported Whether the currently offered installer accepts this host.
 */

/**
 * @param {any} model deploy/managed/readiness.json
 * @returns {{stage: string, label: string, enabled: boolean, available: boolean, launch: any, earlyAccess: any, platforms: ManagedPlatform[]}}
 */
export function managedStatus(model) {
  if (!model || model.schemaVersion !== 1 || !(model.stage in STAGE_LABELS)) {
    throw new Error("deploy/managed/readiness.json is not a readiness model");
  }
  const enabled = model.stage === "enabled";
  if (enabled && !model.launch) {
    throw new Error(
      "deploy/managed/readiness.json is enabled without a launch record",
    );
  }
  const launch = enabled ? launchRecord(model.launch) : null;
  const earlyAccess =
    model.stage === "release" ? (model.earlyAccess ?? null) : null;
  if (
    earlyAccess &&
    (!STABLE.test(earlyAccess.version ?? "") ||
      earlyAccess.installer?.name !== INSTALLER ||
      !SHA256.test(earlyAccess.installer?.sha256 ?? ""))
  ) {
    throw new Error(
      "deploy/managed/readiness.json early access requires a Stable release and installer SHA-256",
    );
  }
  const supported = new Set(launch?.platforms ?? []);
  const qualified =
    launch?.decision === "maintainer-approved" ? new Set() : supported;
  return {
    stage: model.stage,
    label: STAGE_LABELS[model.stage],
    enabled,
    available: enabled || Boolean(earlyAccess),
    launch,
    earlyAccess,
    platforms: model.platforms.map((platform) => ({
      ...platform,
      name: `${platform.os === "debian" ? "Debian" : "Ubuntu"} ${platform.version}`,
      qualified: qualified.has(platform.id),
      supported: supported.has(platform.id) || Boolean(earlyAccess),
    })),
  };
}

/**
 * Display historical VM evidence separately from the production launch gate.
 * @param {ManagedPlatform | undefined} platform
 * @param {any[]} reports committed Phase 7 VM qualification results
 * @returns {{label: string, variant: "success" | "note" | "caution", detail: string | null}}
 */
export function managedPlatformEvidence(platform, reports) {
  if (platform?.qualified) {
    return { label: "Qualified", variant: "success", detail: null };
  }

  const report = reports.find(
    (entry) =>
      platform &&
      entry?.schemaVersion === 1 &&
      entry.kind === "tilecast-managed-qualification" &&
      entry.platform?.id === platform?.id &&
      entry.dirty === false &&
      Array.isArray(entry.scenarios),
  );
  if (!report) {
    return { label: "Pending", variant: "caution", detail: null };
  }
  const counts = { passed: 0, failed: 0, blocked: 0, "not-run": 0 };
  for (const scenario of report.scenarios) {
    if (Object.hasOwn(counts, scenario.status)) counts[scenario.status]++;
  }
  const tested = Boolean(
    report.platform.kernel &&
    report.platform.virtualization &&
    (counts.passed || counts.failed),
  );
  return {
    label: tested ? "VM tested" : "Pending",
    variant: tested ? "note" : "caution",
    detail: tested
      ? `${counts.passed} passed, ${counts.failed} failed, ${counts.blocked} blocked, ${counts["not-run"]} not run`
      : "No scenarios ran",
  };
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

/**
 * The script served at /install-managed.sh. Before launch it installs
 * nothing. After launch it downloads the installer of the exact launched
 * release, checks its SHA-256, and runs it with the given arguments.
 */
export function renderManagedBootstrap(model) {
  const status = managedStatus(model);
  if (!status.enabled) {
    return `#!/usr/bin/env bash
# Tilecast Managed production bootstrap. This script installs nothing
# before launch. Status: ${status.label}.
cat >&2 <<'MESSAGE'
${status.earlyAccess ? "The Managed production installer is not enabled yet. See https://tilecast.org/administration/managed/ for early access." : `Tilecast Managed is not released yet (${status.label.toLowerCase()}).`}
Nothing was installed.

Install Tilecast Container, which runs Tilecast with Docker Compose:

  curl -fsSL ${CONTAINER_INSTALLER_URL} -o tilecast-install.sh
  bash tilecast-install.sh

Installation methods: https://tilecast.org/setup/installation-methods/
MESSAGE
exit 1
`;
  }
  return renderPinnedBootstrap(
    status.launch,
    status.platforms.filter((platform) => platform.supported),
  );
}

/** An explicitly selected test installation, separate from the launch gate. */
export function renderManagedPreviewBootstrap(model) {
  const status = managedStatus(model);
  if (!status.earlyAccess) return renderManagedBootstrap(model);
  return renderPinnedBootstrap(status.earlyAccess, status.platforms, true);
}

function renderPinnedBootstrap(record, platforms, preview = false) {
  const { version, installer } = record;
  const approved = record.decision === "maintainer-approved";
  const url = `${REPOSITORY}/releases/download/v${version}/${INSTALLER}`;
  const platformIds = platforms.map((platform) => platform.id).join(" ");
  const platformNames = platforms
    .map((platform) => `${platform.name} (${platform.architecture})`)
    .join(", ");
  return `#!/usr/bin/env bash
# Tilecast Managed bootstrap for Tilecast ${version}.
#
# It downloads the Tilecast Managed installer of that release, checks the
# SHA-256 below, and runs it. To inspect the installer first, download it
# from the release and verify its provenance:
#   ${url}
#   gh attestation verify ${INSTALLER} --repo gbyo/tilecast
set -euo pipefail
version=${shellQuote(version)}
url=${shellQuote(url)}
sha256=${shellQuote(installer.sha256)}
# ${preview ? "Only the target platforms for early access." : approved ? "Only the platforms approved for this release." : "Only the platforms that this release was qualified on."}
qualified=${shellQuote(platformIds)}
os_id=$( (. /etc/os-release && echo "\${ID:-}-\${VERSION_ID:-}") 2>/dev/null || true)
arch=$(dpkg --print-architecture 2>/dev/null || uname -m)
if [[ " $qualified " != *" $os_id-$arch "* ]]; then
  cat >&2 <<'MESSAGE'
Tilecast Managed ${version} ${preview ? "early access targets" : approved ? "supports" : "is qualified on"}: ${platformNames}.
This host is not one of them. Nothing was installed.

Install Tilecast Container, which runs on any host with Docker:

  curl -fsSL ${CONTAINER_INSTALLER_URL} -o tilecast-install.sh
  bash tilecast-install.sh
MESSAGE
  exit 1
fi
command -v curl >/dev/null || { echo "Install curl first: sudo apt-get install curl" >&2; exit 1; }
command -v sha256sum >/dev/null || { echo "sha256sum is missing." >&2; exit 1; }
${preview ? 'echo "Tilecast Managed early access: use a test host. Use Tilecast Container for production." >&2\n' : ""}directory=$(mktemp -d)
trap 'rm -rf "$directory"' EXIT
curl -fsSL --proto '=https' --tlsv1.2 -o "$directory/${INSTALLER}" "$url"
if ! echo "$sha256  $directory/${INSTALLER}" | sha256sum --check --status; then
  echo "The downloaded installer of Tilecast $version does not have the published SHA-256. Nothing was installed." >&2
  exit 1
fi
if [[ \${EUID:-$(id -u)} -ne 0 ]]; then
  sudo bash "$directory/${INSTALLER}" "$@"
else
  bash "$directory/${INSTALLER}" "$@"
fi
`;
}
