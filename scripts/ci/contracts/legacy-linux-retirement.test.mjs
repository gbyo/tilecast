import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const installer =
  "apps/server/internal/httpapi/install/install-tilecast-player.sh";

test("Legacy Linux publishing workflows are retired", () => {
  assert.equal(existsSync(".github/workflows/linux-player-release.yml"), false);
  assert.equal(
    existsSync(".github/workflows/bootstrap-player-releases-0.17.0-0.5.0.yml"),
    false,
  );
});

test("Legacy recovery refuses a clean host before downloading or writing anything", () => {
  const dir = mkdtempSync(join(tmpdir(), "tilecast-legacy-retirement-"));
  try {
    const bin = join(dir, "bin");
    const home = join(dir, "home");
    const download = join(dir, "download-attempt");
    mkdirSync(bin);
    mkdirSync(home);
    for (const [name, body] of Object.entries({
      id: 'if [ "$1" = "-u" ]; then echo 0; fi',
      uname: "echo x86_64",
      getent: 'printf "kiosk:x:1000:1000::%s:/bin/bash\\n" "$TEST_HOME"',
      curl: 'touch "$TEST_DOWNLOAD"; exit 1',
    })) {
      writeFileSync(join(bin, name), "#!/bin/bash\n" + body + "\n", {
        mode: 0o755,
      });
    }
    const run = (...args) =>
      spawnSync("bash", [installer, "--user", "kiosk", ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: bin + ":" + process.env.PATH,
          TEST_HOME: home,
          TEST_DOWNLOAD: download,
        },
      });
    const fresh = run();
    assert.equal(fresh.status, 1);
    assert.match(
      fresh.stderr,
      /Legacy Linux is retired; new installations use Tilecast Edge/,
    );
    assert.equal(existsSync(download), false);
    assert.equal(existsSync(join(home, "tilecast")), false);
    assert.equal(run("--create-user").status, 2);
    assert.equal(existsSync(download), false);

    // Existing installations can still retrieve a verified historical release.
    // The fake network request fails before the actual recovery can write.
    mkdirSync(join(home, "tilecast"));
    writeFileSync(
      join(home, "tilecast", "tilecast-player.AppImage"),
      "existing",
    );
    const existing = run();
    assert.equal(existing.status, 1);
    assert.match(existing.stderr, /Recovery only/);
    assert.equal(existsSync(download), true);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
