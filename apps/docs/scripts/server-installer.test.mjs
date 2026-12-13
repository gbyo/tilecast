import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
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
  const lock = join(root, "lock");
  const allowStart = join(root, "allow-start");
  writeFileSync(script, installer);
  writeFileSync(
    bin,
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$TEST_LOG"
case "$*" in
  'context show') echo "\${DOCKER_CONTEXT:-default}" ;;
  'context inspect '*" --format {{.Endpoints.docker.Host}}") echo "\${TEST_CONTEXT_ENDPOINT:-unix:///var/run/docker.sock}" ;;
  'compose version --short') echo "\${TEST_COMPOSE_VERSION:-2.40.0}" ;;
  'compose up --help')
    if [[ \${TEST_NO_WAIT:-} != yes ]]; then echo '      --wait            Wait until healthy'; fi
    if [[ \${TEST_NO_WAIT_TIMEOUT:-} != yes ]]; then echo '      --wait-timeout int  Timeout'; fi ;;
  'info')
    if [[ \${TEST_DAEMON:-ok} == unavailable ]]; then exit 1; fi
    printf '%s\\n' "$DOCKER_HOST" > "$TEST_ROOT/endpoint" ;;
  "version --format {{.Server.Version}}") echo "\${TEST_ENGINE_VERSION:-28.0.0}" ;;
  'ps -a --filter label=com.docker.compose.project=tilecast --quiet')
    count=0
    if [[ -f $TEST_ROOT/check-count ]]; then read -r count < "$TEST_ROOT/check-count"; fi
    echo "$((count + 1))" > "$TEST_ROOT/check-count"
    if [[ -f $TEST_ROOT/project || $((count + 1)) == "\${TEST_APPEAR_ON_CHECK:-never}" ]]; then
      echo 'new-project'
    else
      printf '%s' "\${TEST_CONTAINERS:-}"
    fi ;;
  'volume ls --filter label=com.docker.compose.project=tilecast --quiet') printf '%s' "\${TEST_PROJECT_VOLUMES:-}" ;;
  'volume ls --quiet') printf '%s' "\${TEST_VOLUMES:-}" ;;
  'create --name tilecast-install-lock --label org.tilecast.installer-lock=true --network none --tmpfs /data --entrypoint /bin/true ghcr.io/gbyo/tilecast-server:'*)
    mkdir "$TEST_ROOT/lock" || exit 1
    printf '%064d\\n' 1 ;;
  'rm -v 0000000000000000000000000000000000000000000000000000000000000001') rmdir "$TEST_ROOT/lock" ;;
  *' up -d --wait --wait-timeout 180 server postgres')
    [[ -d $TEST_ROOT/lock ]] || exit 3
    if [[ \${TEST_START:-ok} == fail ]]; then exit 1; fi
    if [[ \${TEST_HOLD_START:-} == yes ]]; then
      touch "$TEST_ROOT/starting"
      for ((i=0; i<500; i++)); do
        [[ ! -f $TEST_ROOT/allow-start ]] || break
        sleep 0.02
      done
      [[ -f $TEST_ROOT/allow-start ]] || exit 4
    fi
    touch "$TEST_ROOT/project" ;;
  *' config --quiet'|*' pull server postgres') ;;
  *) printf 'Unexpected docker arguments: %s\\n' "$*" >&2; exit 2 ;;
esac
`,
  );
  chmodSync(bin, 0o700);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(TILECAST_|POSTGRES_|COMPOSE_|DOCKER_|CLOUDFLARE_TUNNEL_TOKEN$)/.test(
          key,
        ),
    ),
  );
  const options = {
    env: {
      ...env,
      HOME: root,
      PATH: `${root}:${env.PATH}`,
      TEST_LOG: log,
      TEST_ROOT: root,
      ...settings,
    },
    stdio: ["ignore", "pipe", "pipe"],
  };
  return {
    root,
    directory,
    script,
    log,
    lock,
    allowStart,
    start: (...args) =>
      spawn("bash", [script, "--directory", directory, ...args], options),
    run: (...args) =>
      spawnSync("bash", [script, "--directory", directory, ...args], {
        encoding: "utf8",
        ...options,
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
  assert.match(result.stdout, /separate display cannot reach localhost/);
  assert.match(result.stdout, /Keep access restricted/);
  assert.equal(existsSync(f.lock), false);
  assert.match(
    readFileSync(f.log, "utf8"),
    /up -d --wait --wait-timeout 180 server postgres/,
  );
});

test("a verified image digest pins the selected release and the installer lock", (t) => {
  const f = fixture(t);
  const digest = `sha256:${"a".repeat(64)}`;
  assert.notEqual(
    f.run("--version", "1.2.3", "--digest", "sha256:123").status,
    0,
  );
  assert.notEqual(
    f.run("--digest", digest).status,
    0,
    "stable is not a verified release",
  );
  const result = f.run("--version", "1.2.3", "--digest", digest);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.config().TILECAST_VERSION, `1.2.3@${digest}`);
  assert.equal(f.config().TILECAST_SERVER_IMAGE, undefined);
  assert.ok(
    readFileSync(f.log, "utf8").includes(
      `--entrypoint /bin/true ghcr.io/gbyo/tilecast-server:1.2.3@${digest}\n`,
    ),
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
  assert.match(
    result.stderr,
    /docker compose -p tilecast up -d --wait --wait-timeout 180 server postgres/,
  );
  assert.ok(!result.stderr.includes(f.config().POSTGRES_PASSWORD));
  assert.equal(existsSync(f.lock), false);
  assert.doesNotMatch(readFileSync(f.log, "utf8"), /down|volume rm/);
});

test("unsupported Compose startup options fail before writing files or acquiring a lock", (t) => {
  for (const settings of [
    { TEST_COMPOSE_VERSION: "2.16.0", TEST_NO_WAIT_TIMEOUT: "yes" },
    { TEST_NO_WAIT: "yes" },
  ]) {
    const f = fixture(t, settings);
    const result = f.run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /must support --wait and --wait-timeout/);
    assert.equal(existsSync(f.directory), false);
    assert.doesNotMatch(
      readFileSync(f.log, "utf8"),
      /create --name| pull | up -d /,
    );
  }
});

test("remote Docker endpoints are rejected even for an explicit URL", (t) => {
  for (const settings of [
    { TEST_CONTEXT_ENDPOINT: "ssh://remote.example.org" },
    { DOCKER_HOST: "tcp://127.0.0.1:2375" },
    { DOCKER_HOST: "npipe:////remote/pipe/docker_engine" },
    {
      DOCKER_CONTEXT: "remote",
      DOCKER_HOST: "unix:///var/run/docker.sock",
      TEST_CONTEXT_ENDPOINT: "tcp://remote.example.org:2376",
    },
  ]) {
    const f = fixture(t, settings);
    const result = f.run("--url", "https://signage.example.org");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /requires a local Docker socket/);
    assert.equal(existsSync(f.directory), false);
    assert.doesNotMatch(
      existsSync(f.log) ? readFileSync(f.log, "utf8") : "",
      /create --name| pull | up -d /,
    );
  }
  for (const settings of [
    {
      DOCKER_CONTEXT: "desktop-linux",
      DOCKER_HOST: "ssh://remote.example.org",
      TEST_CONTEXT_ENDPOINT: "unix:///home/user/.docker/docker.sock",
    },
    { DOCKER_HOST: "unix:///home/user/.docker/docker.sock" },
  ]) {
    const local = fixture(t, settings);
    assert.equal(local.run().status, 0);
    assert.equal(
      readFileSync(join(local.root, "endpoint"), "utf8").trim(),
      "unix:///home/user/.docker/docker.sock",
    );
  }
});

test("loopback installation rejects vulnerable and unknown Engine versions", (t) => {
  for (const version of ["27.5.1", "28.0.0-rc.1", "unknown"]) {
    for (const url of [
      "http://localhost:8080",
      "http://127.0.0.1:8080",
      "https://signage.example.org",
    ]) {
      const f = fixture(t, { TEST_ENGINE_VERSION: version });
      const result = f.run("--url", url);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /require Docker Engine 28.0.0 or later/);
      assert.equal(existsSync(f.directory), false);
      assert.doesNotMatch(
        readFileSync(f.log, "utf8"),
        /create --name| pull | up -d /,
      );
    }
  }
  const lan = fixture(t, { TEST_ENGINE_VERSION: "27.5.1" });
  assert.equal(lan.run("--url", "http://192.168.1.10:8080").status, 0);
});

test("a project that appears during lock acquisition or image pull is not replaced", (t) => {
  for (const check of ["2", "3"]) {
    const f = fixture(t, { TEST_APPEAR_ON_CHECK: check });
    const result = f.run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /existing Tilecast Docker project/);
    assert.equal(existsSync(f.directory), check === "3");
    assert.equal(existsSync(f.lock), false);
    assert.doesNotMatch(readFileSync(f.log, "utf8"), / up -d /);
  }
});

test("concurrent installers using different directories cannot both start the project", async (t) => {
  const f = fixture(t, { TEST_HOLD_START: "yes" });
  const first = f.start();
  const completed = new Promise((resolve, reject) => {
    first.on("error", reject);
    first.on("close", resolve);
  });
  first.stdout.resume();
  first.stderr.resume();
  try {
    for (let i = 0; i < 500 && !existsSync(join(f.root, "starting")); i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(existsSync(join(f.root, "starting")), true);
    const otherDirectory = join(f.root, "Another install");
    const result = f.run("--directory", otherDirectory);
    assert.notEqual(result.status, 0);
    assert.match(
      result.stderr,
      /Could not acquire the Tilecast installer lock/,
    );
    assert.equal(existsSync(otherDirectory), false);
    assert.equal(existsSync(f.lock), true);
  } finally {
    writeFileSync(f.allowStart, "");
    assert.equal(await completed, 0);
  }
  assert.equal(existsSync(f.lock), false);
  assert.equal(readFileSync(f.log, "utf8").match(/ up -d /g).length, 1);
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
