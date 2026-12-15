import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  managedPlatformEvidence,
  managedStatus,
  renderManagedBootstrap,
  renderManagedPreviewBootstrap,
} from "../src/managed/status.mjs";

const model = JSON.parse(
  readFileSync(
    new URL("../../../deploy/managed/readiness.json", import.meta.url),
  ),
);
const earlyAccess = {
  version: "1.6.0",
  installer: {
    name: "tilecast-managed-install.sh",
    sha256: "bd6c37079970fc50e848aecfd4f2c1d7c57358a57d1de48951ee22e305e0f2d9",
  },
};
const launch = {
  version: "0.30.0",
  installer: { name: "tilecast-managed-install.sh", sha256: "a".repeat(64) },
  platforms: ["debian-12-amd64"],
  approvedBy: "maintainer",
  approvedAt: "2027-01-01T00:00:00Z",
};
const vmDirectory = new URL(
  "../../../docs/qualification/managed-phase7/vm/",
  import.meta.url,
);
const vmReports = readdirSync(vmDirectory)
  .filter((name) => name.endsWith(".json"))
  .map((name) => JSON.parse(readFileSync(new URL(name, vmDirectory), "utf8")));

test("the committed model matches its launch state", () => {
  const status = managedStatus(model);
  assert.equal(status.enabled, model.stage === "enabled");
  assert.deepEqual(
    status.platforms
      .filter((platform) => platform.qualified)
      .map((platform) => platform.id)
      .sort(),
    [
      ...(model.launch?.decision === "maintainer-approved"
        ? []
        : (model.launch?.platforms ?? [])),
    ].sort(),
  );
});

test("public installer availability and host support are separate from qualification", () => {
  const release = { ...model, stage: "release", launch: null, earlyAccess };
  const available = managedStatus(release);
  assert.equal(available.available, true);
  assert.equal(available.enabled, false);
  assert.ok(
    available.platforms.every(
      (platform) => platform.supported && !platform.qualified,
    ),
  );
  const qualified = managedStatus({ ...model, stage: "enabled", launch });
  assert.equal(qualified.available, true);
  assert.deepEqual(
    qualified.platforms
      .filter((platform) => platform.supported)
      .map((platform) => platform.id),
    launch.platforms,
  );
  const unavailable = managedStatus({
    ...model,
    stage: "qualification",
    launch: null,
  });
  assert.equal(unavailable.available, false);
  assert.ok(unavailable.platforms.every((platform) => !platform.supported));
});

test("approved availability does not grant qualification", () => {
  const approved = { ...launch, decision: "maintainer-approved" };
  const status = managedStatus({
    ...model,
    stage: "enabled",
    launch: approved,
  });
  assert.equal(status.enabled, true);
  assert.ok(status.platforms.every((p) => !p.qualified));
  assert.deepEqual(
    status.platforms.filter((p) => p.supported).map((p) => p.id),
    launch.platforms,
  );
  const script = renderManagedBootstrap({
    ...model,
    stage: "enabled",
    launch: approved,
  });
  assert.match(script, /supports: Debian 12 \(amd64\)/);
  assert.match(script, /sha256sum --check --status/);
});

test("VM results show historical testing, not release qualification", () => {
  const status = managedStatus({
    ...model,
    stage: "qualification",
    launch: null,
  });
  assert.equal(status.enabled, false);
  assert.equal(status.platforms.length, 8);
  for (const platform of status.platforms) {
    assert.equal(platform.qualified, false);
    const evidence = managedPlatformEvidence(platform, vmReports);
    assert.deepEqual(
      evidence,
      platform.architecture === "arm64"
        ? {
            label: "VM tested",
            variant: "note",
            detail: "25 passed, 0 failed, 10 blocked, 5 not run",
          }
        : {
            label: "Pending",
            variant: "caution",
            detail: "No scenarios ran",
          },
    );
  }
});

test("only the launch record grants the Qualified label", () => {
  const status = managedStatus({ ...model, stage: "enabled", launch });
  const qualified = status.platforms.find((p) => p.id === "debian-12-amd64");
  const vmTested = status.platforms.find((p) => p.id === "debian-12-arm64");
  assert.deepEqual(managedPlatformEvidence(qualified, vmReports), {
    label: "Qualified",
    variant: "success",
    detail: null,
  });
  assert.equal(managedPlatformEvidence(vmTested, vmReports).label, "VM tested");
  assert.equal(managedPlatformEvidence(vmTested, []).label, "Pending");
  const script = renderManagedBootstrap({ ...model, stage: "enabled", launch });
  assert.match(script, /qualified='debian-12-amd64'/);
  assert.doesNotMatch(script, /debian-12-arm64/);
});

test("failed scenarios are disclosed and dirty records are not used", () => {
  const platform = model.platforms.find((p) => p.id === "debian-12-arm64");
  const report = vmReports.find((r) => r.platform.id === platform.id);
  const failing = {
    ...report,
    scenarios: [{ id: "install.guest-reboot-recovers", status: "failed" }],
  };
  assert.deepEqual(managedPlatformEvidence(platform, [failing]), {
    label: "VM tested",
    variant: "note",
    detail: "0 passed, 1 failed, 0 blocked, 0 not run",
  });
  assert.equal(
    managedPlatformEvidence(platform, [{ ...report, dirty: true }]).label,
    "Pending",
  );
});

test("the bootstrap installs nothing before launch", () => {
  const script = renderManagedBootstrap({
    ...model,
    stage: "qualification",
    launch: null,
  });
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

test("early access pins the immutable installer without granting production qualification", () => {
  const release = { ...model, stage: "release", launch: null, earlyAccess };
  const status = managedStatus(release);
  assert.equal(status.enabled, false);
  assert.equal(
    status.platforms.some((platform) => platform.qualified),
    false,
  );
  assert.equal(status.earlyAccess.version, "1.6.0");
  assert.doesNotMatch(renderManagedBootstrap(release), /releases\/download/);
  const script = renderManagedPreviewBootstrap(release);
  assert.match(
    script,
    /releases\/download\/v1\.6\.0\/tilecast-managed-install\.sh/,
  );
  assert.match(
    script,
    /bd6c37079970fc50e848aecfd4f2c1d7c57358a57d1de48951ee22e305e0f2d9/,
  );
  assert.match(script, /early access: use a test host/);
  assert.match(script, /sha256sum --check --status/);
  execFileSync("bash", ["-n"], { input: script });
  for (const stage of ["development", "qualification"]) {
    const beforeRelease = { ...model, stage, launch: null };
    assert.doesNotMatch(
      renderManagedPreviewBootstrap(beforeRelease),
      /releases\/download/,
    );
  }
  const launched = { ...model, stage: "enabled", launch };
  assert.equal(
    renderManagedPreviewBootstrap(launched),
    renderManagedBootstrap(launched),
  );
  assert.doesNotMatch(
    renderManagedPreviewBootstrap({ ...release, earlyAccess: null }),
    /releases\/download/,
  );
  assert.throws(
    () =>
      renderManagedPreviewBootstrap({
        ...release,
        earlyAccess: { ...release.earlyAccess, version: "1.6.0-beta.1" },
      }),
    /Stable release/,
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
  assert.doesNotMatch(script, /exec sudo/);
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
  // Force an unsupported architecture regardless of the CI host's OS.
  writeFileSync(join(dir, "dpkg"), "#!/bin/sh\necho unsupported-test-arch\n", {
    mode: 0o755,
  });
  // A curl that records any download. The host must be refused before it.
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

test("the installer runs once and the bootstrap cleans its temporary copy", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tcq-bootstrap-cleanup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Control architecture and use the host's actual OS detection so this
  // synthetic qualified platform works even on a non-Debian test host.
  const osId = execFileSync(
    "bash",
    [
      "-c",
      '(. /etc/os-release && echo "${ID:-}-${VERSION_ID:-}") 2>/dev/null || true',
    ],
    { encoding: "utf8" },
  ).trim();
  const platform = {
    id: `${osId}-test-arch`,
    os: "debian",
    version: "12",
    architecture: "test-arch",
  };
  const installer = '#!/bin/bash\nprintf "%s\\n" "$@" >> "$TEST_DIR/calls"\n';
  const script = renderManagedBootstrap({
    ...model,
    platforms: [platform],
    stage: "enabled",
    launch: {
      ...launch,
      platforms: [platform.id],
      installer: {
        ...launch.installer,
        sha256: createHash("sha256").update(installer).digest("hex"),
      },
    },
  });
  writeFileSync(join(dir, "fixture"), installer);
  writeFileSync(join(dir, "dpkg"), "#!/bin/sh\necho test-arch\n", {
    mode: 0o755,
  });
  writeFileSync(join(dir, "sudo"), '#!/bin/sh\nexec "$@"\n', { mode: 0o755 });
  writeFileSync(
    join(dir, "curl"),
    `#!/bin/sh
while [ "$1" != "-o" ]; do shift; done
printf '%s' "$2" > "$TEST_DIR/download-path"
cp "$TEST_DIR/fixture" "$2"
`,
    { mode: 0o755 },
  );
  writeFileSync(join(dir, "bootstrap"), script);
  execFileSync("bash", [join(dir, "bootstrap"), "--test"], {
    env: { ...process.env, TEST_DIR: dir, PATH: `${dir}:${process.env.PATH}` },
  });
  assert.equal(readFileSync(join(dir, "calls"), "utf8"), "--test\n");
  const path = readFileSync(join(dir, "download-path"), "utf8");
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(new URL(".", `file://${path}`)), false);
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
