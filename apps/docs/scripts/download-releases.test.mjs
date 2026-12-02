import test from "node:test";
import assert from "node:assert/strict";
import { selectDownloads, repository } from "./download-releases.mjs";

function release(tag, names, extra = {}) {
  return {
    tag_name: tag,
    draft: false,
    prerelease: tag.includes("-beta."),
    published_at: "2026-11-18T00:00:00Z",
    assets: names.map((name) => ({
      name,
      state: "uploaded",
      size: 1000,
      digest: "sha256:" + "a".repeat(64),
      browser_download_url: `${repository}/releases/download/${tag}/${name}`,
    })),
    ...extra,
  };
}
test("selects numeric version order and only newer beta", () => {
  const data = selectDownloads([
    release("v1.9.0", []),
    release("v1.10.0", ["tilecast-player.apk"]),
    release("v1.10.0-beta.2", []),
    release("v1.11.0-beta.10", []),
    release("v1.11.0-beta.9", []),
    release("v9.0.0", [], { draft: true }),
    release("edge-v9.0.0", []),
  ]);
  assert.equal(data.stable.tag, "v1.10.0");
  assert.equal(data.beta.tag, "v1.11.0-beta.10");
  assert.equal(data.stable.assets.android.size, 1000);
});
test("omits superseded beta and missing packages", () => {
  const data = selectDownloads([
    release("v2.0.0", ["tilecast-edge-2.0.0-x86_64.tar.zst"]),
    release("v1.9.0-beta.1", ["tilecast-player.apk"]),
  ]);
  assert.equal(data.beta, null);
  assert.equal(data.stable.assets.android, undefined);
  assert.equal(data.stable.assets.edgeArm64, undefined);
  assert.match(
    data.stable.assets.edgeX64.url,
    /v2\.0\.0\/tilecast-edge-2\.0\.0-x86_64\.tar\.zst$/,
  );
});
test("rejects mismatched download URLs and unpublished assets", () => {
  const row = release("v2.0.0", [
    "tilecast-player.apk",
    "tilecast-windows-2.0.0-x86_64.msix",
  ]);
  row.assets[0].browser_download_url = "https://example.org/evil.apk";
  row.assets[1].state = "new";
  assert.deepEqual(selectDownloads([row]).stable.assets, {});
});
test("requires a published stable release", () => {
  assert.throws(
    () => selectDownloads([release("v2.0.0-beta.1", [])]),
    /No published/,
  );
});
test("records the Tilecast Managed installer and packages of a release", () => {
  const data = selectDownloads([
    release("v2.1.0", [
      "tilecast-managed-install.sh",
      "tilecast-supervisor_2.1.0_amd64.deb",
      "tilecast-supervisor_2.1.0_arm64.deb",
      "tilecast-supervisor_2.0.0_arm64.deb",
    ]),
  ]);
  assert.equal(
    data.stable.assets.managedInstaller.name,
    "tilecast-managed-install.sh",
  );
  assert.match(
    data.stable.assets.managedAmd64.url,
    /v2\.1\.0\/tilecast-supervisor_2\.1\.0_amd64\.deb$/,
  );
  assert.equal(
    data.stable.assets.managedArm64.name,
    "tilecast-supervisor_2.1.0_arm64.deb",
  );
});

test("keeps the qualified Managed release when a newer Stable ships", () => {
  const launched = release("v2.1.0", ["tilecast-managed-install.sh"]);
  const newer = release("v2.2.0", ["tilecast-managed-install.sh"]);
  const data = selectDownloads([newer, launched], "2.1.0");
  assert.equal(data.stable.tag, "v2.2.0");
  assert.equal(data.managed.tag, "v2.1.0");
  assert.match(data.managed.assets.managedInstaller.url, /v2\.1\.0\//);
  assert.equal(selectDownloads([newer], "2.1.0").managed, null);
  assert.equal(
    selectDownloads([newer, { ...launched, draft: true }], "2.1.0").managed,
    null,
  );
  assert.equal(selectDownloads([newer, launched]).managed, null);
});
