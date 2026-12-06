import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const json = (path) => JSON.parse(read(path));
const apache = "Apache-2.0";
const agpl = "AGPL-3.0-only";
const sdkPackages = [
  "api-schema",
  "config-schema",
  "data-source-sdk",
  "layout-schema",
  "manifest-schema",
  "package-sdk",
  "plugin-sdk",
  "settings-schema",
  "widget-kit",
  "widget-sdk",
];

test("public SDKs have Apache licenses and compatible workspace dependencies", () => {
  const license = read("docs/openapi/LICENSE");
  assert.match(license, /Apache License\s+Version 2\.0, January 2004/);
  const lock = json("package-lock.json").packages;
  const allowed = new Set(sdkPackages);
  for (const name of sdkPackages) {
    const path = `packages/${name}`;
    const pkg = json(`${path}/package.json`);
    assert.equal(pkg.license, apache, path);
    assert.equal(lock[path].license, apache, path);
    assert.equal(read(`${path}/LICENSE`), license, path);
    for (const dependency of Object.keys(pkg.dependencies ?? {})) {
      if (dependency.startsWith("@tilecast/")) {
        assert.ok(
          allowed.has(dependency.slice("@tilecast/".length)),
          `${pkg.name} depends on ${dependency}, outside the Apache SDK boundary`,
        );
      }
    }
  }
  for (const path of [
    "packages/api-client",
    "packages/config-schema/go",
    "packages/plugin-sdk/go",
    "packages/package-sdk/go",
    "packages/package-guest-sdk",
    "packages/package-samples/hello-services",
    "packages/package-samples/shared-storage",
    "packages/package-samples/repository-status",
    "packages/package-template",
  ]) {
    assert.equal(read(`${path}/LICENSE`), license, path);
  }
  for (const path of [
    "packages/package-guest-sdk/Cargo.toml",
    "packages/package-samples/hello-services/guest/Cargo.toml",
    "packages/package-samples/shared-storage/guest/Cargo.toml",
    "packages/package-samples/repository-status/guest/Cargo.toml",
    "packages/package-template/guest/Cargo.toml",
  ]) {
    assert.match(read(path), /^license = "Apache-2\.0"$/m, path);
  }
  for (const sample of ["hello-services", "shared-storage"]) {
    assert.equal(
      json(`packages/package-samples/${sample}/tilecast.package.json`).license,
      apache,
    );
  }
});

test("core stays AGPL while public HTTP descriptions declare Apache-2.0", () => {
  assert.match(read("LICENSE"), /GNU AFFERO GENERAL PUBLIC LICENSE/);
  for (const path of [
    "package.json",
    "apps/dashboard/package.json",
    "apps/player-linux/package.json",
    "apps/player-web/package.json",
    "packages/player-runtime/package.json",
    "packages/presentation-model/package.json",
  ]) {
    assert.equal(json(path).license, agpl, path);
  }
  assert.match(read("Cargo.toml"), /^license = "AGPL-3\.0-only"$/m);
  const fragments = readdirSync(new URL("plugins/", root), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `plugins/${entry.name}/api/openapi.yaml`)
    .filter((path) => {
      try {
        read(path);
        return true;
      } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
      }
    });
  for (const path of [
    "docs/openapi/core.yaml",
    "docs/openapi.yaml",
    ...fragments,
  ]) {
    assert.match(
      read(path),
      /license:\n    name: Apache-2\.0\n    identifier: Apache-2\.0/,
      path,
    );
  }
});
