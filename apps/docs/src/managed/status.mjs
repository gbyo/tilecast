// Tilecast Managed on the public site. deploy/managed/readiness.json is the
// one readiness model (scripts/release/managed_readiness.py owns its rules).
// The site recommends Managed and serves its bootstrap only when the model
// is in the "enabled" stage and carries a launch record. Until then Managed
// is shown as unreleased and /install-managed.sh refuses to install.

const REPOSITORY = "https://github.com/gbyo/tilecast";
const STABLE = /^\d+\.\d+\.\d+$/;
const SHA256 = /^[a-f0-9]{64}$/;
export const INSTALLER = "tilecast-managed-install.sh";
export const CONTAINER_INSTALLER_URL =
  "https://tilecast.org/install-container.sh";

const STAGE_LABELS = {
  development: "In development",
  qualification: "In qualification",
  release: "Built with releases, not released",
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
    problems.push("platforms must list the qualified platforms");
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
 */

/**
 * @param {any} model deploy/managed/readiness.json
 * @returns {{stage: string, label: string, enabled: boolean, launch: any, platforms: ManagedPlatform[]}}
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
  const qualified = new Set(launch?.platforms ?? []);
  return {
    stage: model.stage,
    label: STAGE_LABELS[model.stage],
    enabled,
    launch,
    platforms: model.platforms.map((platform) => ({
      ...platform,
      name: `${platform.os === "debian" ? "Debian" : "Ubuntu"} ${platform.version}`,
      qualified: qualified.has(platform.id),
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
# Tilecast Managed bootstrap. Tilecast Managed is not released yet; this
# script installs nothing. Status: ${status.label}.
cat >&2 <<'MESSAGE'
Tilecast Managed is not released yet (${status.label.toLowerCase()}).
Nothing was installed.

Install Tilecast Container, which runs Tilecast with Docker Compose:

  curl -fsSL ${CONTAINER_INSTALLER_URL} -o tilecast-install.sh
  bash tilecast-install.sh

Installation methods: https://tilecast.org/setup/installation-methods/
MESSAGE
exit 1
`;
  }
  const { version, installer } = status.launch;
  const url = `${REPOSITORY}/releases/download/v${version}/${INSTALLER}`;
  const qualified = status.platforms.filter((platform) => platform.qualified);
  const platformIds = qualified.map((platform) => platform.id).join(" ");
  const platformNames = qualified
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
# Only the platforms that this release was qualified on.
qualified=${shellQuote(platformIds)}
os_id=$( (. /etc/os-release && echo "\${ID:-}-\${VERSION_ID:-}") 2>/dev/null || true)
arch=$(dpkg --print-architecture 2>/dev/null || uname -m)
if [[ " $qualified " != *" $os_id-$arch "* ]]; then
  cat >&2 <<'MESSAGE'
Tilecast Managed ${version} is qualified on: ${platformNames}.
This host is not one of them. Nothing was installed.

Install Tilecast Container, which runs on any host with Docker:

  curl -fsSL ${CONTAINER_INSTALLER_URL} -o tilecast-install.sh
  bash tilecast-install.sh
MESSAGE
  exit 1
fi
command -v curl >/dev/null || { echo "Install curl first: sudo apt-get install curl" >&2; exit 1; }
command -v sha256sum >/dev/null || { echo "sha256sum is missing." >&2; exit 1; }
directory=$(mktemp -d)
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
