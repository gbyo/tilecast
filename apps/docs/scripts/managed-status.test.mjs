import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  managedStatus,
  renderManagedBootstrap,
} from "../src/managed/status.mjs";

const model = JSON.parse(
  readFileSync(
    new URL("../../../deploy/managed/readiness.json", import.meta.url),
  ),
);
const launch = {
  version: "0.30.0",
  installer: { name: "tilecast-managed-install.sh", sha256: "a".repeat(64) },
  platforms: ["debian-12-amd64"],
  approvedBy: "maintainer",
  approvedAt: "2027-01-01T00:00:00Z",
};

test("the committed model keeps Managed unreleased", () => {
  const status = managedStatus(model);
  assert.equal(status.enabled, false);
  assert.equal(status.launch, null);
  assert.ok(status.platforms.every((platform) => !platform.qualified));
});

test("the bootstrap installs nothing before launch", () => {
  const script = renderManagedBootstrap(model);
  assert.match(script, /not released yet/);
  assert.match(script, /install-container\.sh/);
  assert.doesNotMatch(script, /releases\/download/);
  const dir = mkdtempSync(join(tmpdir(), "tcq-bootstrap-"));
  writeFileSync(join(dir, "install-managed.sh"), script);
  assert.throws(
    () =>
      execFileSync("bash", [join(dir, "install-managed.sh")], {
        stdio: "pipe",
      }),
    (error) => error.status === 1,
  );
});

test("the enabled bootstrap pins the launched installer digest", () => {
  const script = renderManagedBootstrap({ ...model, stage: "enabled", launch });
  assert.match(
    script,
    /releases\/download\/v0\.30\.0\/tilecast-managed-install\.sh/,
  );
  assert.match(script, new RegExp(`sha256='${"a".repeat(64)}'`));
  assert.match(script, /sha256sum --check --status/);
  execFileSync("bash", ["-n"], { input: script });
  const status = managedStatus({ ...model, stage: "enabled", launch });
  assert.deepEqual(
    status.platforms.filter((p) => p.qualified).map((p) => p.id),
    ["debian-12-amd64"],
  );
});

test("the enabled bootstrap refuses a host the release was not qualified on", () => {
  const script = renderManagedBootstrap({ ...model, stage: "enabled", launch });
  assert.match(script, /qualified on: Debian 12 \(amd64\)\./);
  const dir = mkdtempSync(join(tmpdir(), "tcq-bootstrap-"));
  writeFileSync(join(dir, "install-managed.sh"), script);
  // A curl that records any download. The test host (no Debian 12 amd64
  // os-release) must be refused before it.
  writeFileSync(join(dir, "curl"), `#!/bin/sh\ntouch "${dir}/downloaded"\n`, {
    mode: 0o755,
  });
  let output = "";
  assert.throws(
    () =>
      execFileSync("bash", [join(dir, "install-managed.sh")], {
        stdio: "pipe",
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      }),
    (error) => {
      output = String(error.stderr);
      return error.status === 1;
    },
  );
  assert.match(output, /This host is not one of them/);
  assert.throws(() => readFileSync(join(dir, "downloaded")));
});

test("an enabled model needs a complete launch record", () => {
  assert.throws(
    () => managedStatus({ ...model, stage: "enabled", launch: null }),
    /launch record/,
  );
  for (const bad of [
    { ...launch, version: "0.30.0-beta.1" },
    { ...launch, installer: { ...launch.installer, sha256: "x" } },
    { ...launch, installer: { ...launch.installer, name: "install.sh" } },
    { ...launch, platforms: [] },
  ]) {
    assert.throws(() =>
      renderManagedBootstrap({ ...model, stage: "enabled", launch: bad }),
    );
  }
});
