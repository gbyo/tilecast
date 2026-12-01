import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { renderServerInstaller } from "../src/server-installer/render.mjs";

const template = readFileSync(
  new URL("../../../deploy/docker/install.sh", import.meta.url),
  "utf8",
);
const compose = readFileSync(
  new URL("../../../deploy/docker/compose.yml", import.meta.url),
  "utf8",
);
const installer = renderServerInstaller(template, compose);

test("installer includes the exact canonical Compose file and is syntactically valid", () => {
  assert.ok(installer.includes(compose.trimEnd()));
  assert.doesNotMatch(installer, /# @TILECAST_COMPOSE_YAML@/);
  assert.equal(spawnSync("bash", ["-n"], { input: installer }).status, 0);
  assert.throws(() =>
    renderServerInstaller(
      template.replace("# @TILECAST_COMPOSE_YAML@", ""),
      compose,
    ),
  );
});

function fixture(t, settings = {}) {
  const root = mkdtempSync(join(tmpdir(), "tilecast-install-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "docker");
  const log = join(root, "docker.log");
  const script = join(root, "install.sh");
  const directory = join(root, "Tilecast install");
  writeFileSync(script, installer);
  writeFileSync(
    bin,
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$TEST_LOG"
case "$*" in
  'compose version --short') echo 2.40.0 ;;
  'info') if [[ \${TEST_DAEMON:-ok} == unavailable ]]; then exit 1; fi ;;
  'ps -a --filter label=com.docker.compose.project=tilecast --quiet') printf '%s' "\${TEST_CONTAINERS:-}" ;;
  'volume ls --filter label=com.docker.compose.project=tilecast --quiet') printf '%s' "\${TEST_PROJECT_VOLUMES:-}" ;;
  'volume ls --quiet') printf '%s' "\${TEST_VOLUMES:-}" ;;
  *' up -d --wait --wait-timeout 180 server postgres') if [[ \${TEST_START:-ok} == fail ]]; then exit 1; fi ;;
  *' config --quiet'|*' pull server postgres') ;;
  *) printf 'Unexpected docker arguments: %s\\n' "$*" >&2; exit 2 ;;
esac
`,
  );
  chmodSync(bin, 0o700);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(TILECAST_|POSTGRES_|COMPOSE_|CLOUDFLARE_TUNNEL_TOKEN$)/.test(key),
    ),
  );
  return {
    directory,
    script,
    log,
    run: (...args) =>
      spawnSync("bash", [script, "--directory", directory, ...args], {
        encoding: "utf8",
        env: {
          ...env,
          HOME: root,
          PATH: `${root}:${env.PATH}`,
          TEST_LOG: log,
          ...settings,
        },
        stdio: ["ignore", "pipe", "pipe"],
      }),
    config() {
      return Object.fromEntries(
        readFileSync(join(directory, ".env"), "utf8")
          .trim()
          .split("\n")
          .map((line) => line.split(/=(.*)/s, 2)),
      );
    },
  };
}

test("new noninteractive installation is loopback-only with private configuration", (t) => {
  const f = fixture(t);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(f.directory).sort(), [".env", "compose.yml"]);
  const config = f.config();
  assert.equal(config.TILECAST_VERSION, "stable");
  assert.equal(config.TILECAST_BIND_ADDRESS, "127.0.0.1");
  assert.equal(config.TILECAST_PUBLIC_URL, "http://localhost:8080");
  assert.equal(config.TILECAST_COOKIE_SECURE, "false");
  assert.match(config.POSTGRES_PASSWORD, /^[a-f0-9]{64}$/);
  assert.equal(statSync(join(f.directory, ".env")).mode & 0o777, 0o600);
  assert.equal(statSync(f.directory).mode & 0o777, 0o700);
  assert.equal(
    readFileSync(join(f.directory, "compose.yml"), "utf8"),
    compose.trimEnd() + "\n",
  );
  assert.ok(!result.stdout.includes(config.POSTGRES_PASSWORD));
  assert.match(result.stdout, /Tilecast Server is ready/);
  assert.match(
    readFileSync(f.log, "utf8"),
    /up -d --wait --wait-timeout 180 server postgres/,
  );
});

test("private LAN address binds only that interface, with a pinned version", (t) => {
  const f = fixture(t);
  const result = f.run(
    "--url",
    "http://192.168.1.10:9090",
    "--version",
    "0.26.0",
  );
  assert.equal(result.status, 0, result.stderr);
  const config = f.config();
  assert.equal(config.TILECAST_BIND_ADDRESS, "192.168.1.10");
  assert.equal(config.TILECAST_PORT, "9090");
  assert.equal(config.TILECAST_PUBLIC_URL, "http://192.168.1.10:9090");
  assert.equal(config.TILECAST_VERSION, "0.26.0");
});

test("HTTPS uses secure cookies and an operator-managed loopback proxy upstream", (t) => {
  const f = fixture(t);
  const result = f.run(
    "--url",
    "https://signage.example.org/",
    "--port",
    "9090",
  );
  assert.equal(result.status, 0, result.stderr);
  const config = f.config();
  assert.equal(config.TILECAST_PUBLIC_URL, "https://signage.example.org");
  assert.equal(config.TILECAST_COOKIE_SECURE, "true");
  assert.equal(config.TILECAST_BIND_ADDRESS, "127.0.0.1");
  assert.match(result.stdout, /forward to http:\/\/127.0.0.1:9090/);
});

test("invalid inputs never create an installation", (t) => {
  for (const args of [
    ["--url", "http://signage.example.org:8080"],
    ["--url", "http://192.168.001.1:8080"],
    ["--url", "http://192.168.1.256:8080"],
    ["--url", "http://172.32.1.4:8080"],
    ["--url", "http://192.168.1.10:8080", "--port", "9090"],
    ["--url", "https://signage.example.org/extra"],
    ["--url", "https://signage.example.org?bad=1"],
    ["--url", "https://signage.example.org:99999"],
    ["--version", "development"],
    ["--version", "0.27.0-beta.1"],
    ["--port", "0"],
    ["--port", "08"],
    ["--url"],
  ]) {
    const f = fixture(t);
    assert.notEqual(f.run(...args).status, 0, args.join(" "));
    assert.equal(existsSync(f.directory), false);
  }
});

test("existing configuration and named Docker volumes are never overwritten", (t) => {
  for (const settings of [
    { TEST_CONTAINERS: "container-id" },
    { TEST_PROJECT_VOLUMES: "old-data" },
    { TEST_VOLUMES: "tilecast_postgres_data" },
    { TEST_VOLUMES: "tilecast_tilecast_data" },
    { TEST_DAEMON: "unavailable" },
    { POSTGRES_PASSWORD: "must-not-be-used" },
  ]) {
    const f = fixture(t, settings);
    assert.notEqual(f.run().status, 0);
    assert.equal(existsSync(f.directory), false);
  }
  const f = fixture(t);
  assert.equal(f.run().status, 0);
  const initial = f.config();
  assert.notEqual(f.run().status, 0);
  assert.deepEqual(f.config(), initial);
});

test("startup failure keeps configuration for recovery instead of claiming success", (t) => {
  const f = fixture(t, { TEST_START: "fail" });
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(join(f.directory, ".env")), true);
  assert.doesNotMatch(result.stdout, /Tilecast Server is ready/);
  assert.match(result.stderr, /configuration and any data have been preserved/);
  assert.doesNotMatch(readFileSync(f.log, "utf8"), /down|volume rm/);
});

test("help is nonmutating and truncated scripts do not start Docker", (t) => {
  const f = fixture(t);
  assert.equal(f.run("--help").status, 0);
  assert.equal(existsSync(f.log), false);
  assert.equal(existsSync(f.directory), false);
  writeFileSync(
    f.script,
    installer.slice(0, installer.lastIndexOf('main "$@"')),
  );
  assert.equal(f.run().status, 0);
  assert.equal(existsSync(f.log), false);
});
