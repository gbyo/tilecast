// Normalize published GitHub releases for the static download page.
export const repository = "https://github.com/gbyo/tilecast";
const tagPattern = /^v(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;

function version(tag) {
  const match = tagPattern.exec(tag);
  return match
    ? [
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
        match[4] ? Number(match[4]) : Infinity,
      ]
    : null;
}

function compare(a, b) {
  const left = version(a.tag_name);
  const right = version(b.tag_name);
  for (let i = 0; i < 4; i++) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}

function normalize(release) {
  const tag = release.tag_name;
  const v = tag.slice(1);
  const names = {
    android: "tilecast-player.apk",
    edgeX64: `tilecast-edge-${v}-x86_64.tar.zst`,
    edgeArm64: `tilecast-edge-${v}-aarch64.tar.zst`,
    windowsX64: `tilecast-windows-${v}-x86_64.msix`,
    windowsArm64: `tilecast-windows-${v}-aarch64.msix`,
    managedInstaller: "tilecast-managed-install.sh",
    managedAmd64: `tilecast-supervisor_${v}_amd64.deb`,
    managedArm64: `tilecast-supervisor_${v}_arm64.deb`,
    checksums: "SHA256SUMS",
  };
  const assets = {};
  for (const [key, name] of Object.entries(names)) {
    const asset = release.assets.find(
      (item) =>
        item.name === name &&
        item.state === "uploaded" &&
        Number.isSafeInteger(item.size) &&
        item.size > 0,
    );
    if (!asset) continue;
    const url = `${repository}/releases/download/${tag}/${name}`;
    if (asset.browser_download_url !== url) continue;
    assets[key] = {
      name,
      url,
      size: asset.size,
      sha256: /^sha256:[a-f0-9]{64}$/.test(asset.digest ?? "")
        ? asset.digest.slice(7)
        : null,
    };
  }
  return {
    tag,
    published: release.published_at.slice(0, 10),
    url: `${repository}/releases/tag/${tag}`,
    assets,
  };
}

export function selectDownloads(releases, managedLaunchVersion = null) {
  const published = releases
    .filter(
      (release) =>
        typeof release.tag_name === "string" &&
        tagPattern.test(release.tag_name) &&
        release.draft === false &&
        release.prerelease === release.tag_name.includes("-beta.") &&
        typeof release.published_at === "string" &&
        /^\d{4}-\d{2}-\d{2}T/.test(release.published_at) &&
        Array.isArray(release.assets),
    )
    .sort((a, b) => compare(b, a));
  const stable = published.find((release) => !release.prerelease);
  if (!stable) throw new Error("No published unified Stable release");
  // Do not advertise a superseded beta as the next preview.
  const beta = published.find(
    (release) => release.prerelease && compare(release, stable) > 0,
  );
  const managed = published.find(
    (release) =>
      !release.prerelease && release.tag_name === `v${managedLaunchVersion}`,
  );
  return {
    stable: normalize(stable),
    beta: beta ? normalize(beta) : null,
    managed: managed ? normalize(managed) : null,
  };
}
