#!/usr/bin/env node
// Runs each app-platform definition in deploy/catalog with the local Docker
// engine, as that platform would, and writes one JSON result per platform.
//
//   node scripts/qualification/catalog/run.mjs --out DIR [--platforms casaos,runtipi,umbrel]
//
// The run checks the generated database credential, the data directory
// owner, health, and that a stop and start keeps the installation. It does
// not run CasaOS, Runtipi or umbrelOS themselves: it gives the definition
// the variables and directories that the platform documents. Only Compose
// projects named "tilecast" and data under /var/tmp/tcq-catalog in the
// Docker host are created or deleted.

import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const catalog = join(root, "deploy/catalog");
const release = JSON.parse(readFileSync(join(catalog, "release.json"), "utf8"));
const base = "/var/tmp/tcq-catalog";
const hostArch = docker([
  "version",
  "--format",
  "{{.Server.Arch}}",
]).stdout.trim();
const helper = `${release.postgres.image}:${release.postgres.tag}@${release.postgres.digest}`;

const platforms = {
  casaos: {
    file: "casaos/Tilecast/docker-compose.yml",
    data: "/DATA/AppData/tilecast",
    server: "server",
    postgres: "postgres",
    env: () => ({}),
    rewrite: (doc) =>
      YAML.parse(
        YAML.stringify(doc).replaceAll(
          "/DATA/AppData/tilecast",
          `${base}/casaos`,
        ),
      ),
  },
  runtipi: {
    file: "runtipi/apps/tilecast/docker-compose.yml",
    server: "tilecast",
    postgres: "tilecast-db",
    env: () => ({
      APP_DATA_DIR: `${base}/runtipi`,
      APP_PROTOCOL: "http",
      APP_DOMAIN: "tilecast.tipi.local",
      TILECAST_DB_PASSWORD: hex(32),
      TILECAST_COOKIE_SECURE: "false",
    }),
    rewrite: (doc) => doc,
  },
  umbrel: {
    file: "umbrel/tilecast/docker-compose.yml",
    server: "server",
    postgres: "postgres",
    // umbrelOS creates each data directory for its user 1000.
    prepare: [
      "mkdir -p /d/data/tilecast /d/data/postgres && chown 1000:1000 /d/data/tilecast /d/data/postgres",
      `${base}/umbrel`,
    ],
    env: () => ({
      APP_DATA_DIR: `${base}/umbrel`,
      APP_PROXY_PORT: "8618",
      DEVICE_DOMAIN_NAME: "umbrel.local",
      APP_TILECAST_DB_PASSWORD: hex(32),
      COMPOSE_COMPATIBILITY: "true",
    }),
    // umbrelOS supplies app_proxy; it has no image of its own here.
    rewrite: (doc) => {
      delete doc.services.app_proxy;
      return doc;
    },
  },
};

function hex(bytes) {
  return execFileSync("openssl", ["rand", "-hex", String(bytes)], {
    encoding: "utf8",
  }).trim();
}

function docker(args, options = {}) {
  const result = spawnSync("docker", args, { encoding: "utf8", ...options });
  return {
    code: result.status,
    stdout: result.stdout ?? "",
    out: (result.stdout ?? "") + (result.stderr ?? ""),
  };
}

function inHost(script, dir) {
  return docker([
    "run",
    "--rm",
    "--network",
    "none",
    "-v",
    `${dir}:/d`,
    "--entrypoint",
    "/bin/sh",
    helper,
    "-ec",
    script,
  ]);
}

function qualify(id) {
  const spec = platforms[id];
  const work = mkdtempSync(join(tmpdir(), `tcq-catalog-${id}-`));
  const file = join(work, "compose.yml");
  const doc = spec.rewrite(
    YAML.parse(readFileSync(join(catalog, spec.file), "utf8")),
  );
  // The release image may lack this host's architecture; run it emulated.
  const platform = release.server.platforms.includes(hostArch)
    ? hostArch
    : release.server.platforms[0];
  doc.services[spec.server].platform = `linux/${platform}`;
  writeFileSync(file, YAML.stringify(doc));
  const env = { ...process.env, ...spec.env() };
  const compose = (...args) =>
    docker(["compose", "-p", "tilecast", "-f", file, ...args], { env });
  const scenarios = [];
  const record = (name, ok, detail = "") =>
    scenarios.push({ id: name, result: ok ? "passed" : "failed", detail });
  const identity = () => {
    const r = compose(
      "exec",
      "-T",
      spec.server,
      "wget",
      "-qO-",
      "http://127.0.0.1:8080/api/v1/system/identity",
    );
    try {
      return JSON.parse(r.stdout).data.apiVersion ?? "";
    } catch {
      return "";
    }
  };
  // Before first-run setup the installation has no identity row yet, so a
  // marker in the database and one in the data directory stand for it.
  const psql = (sql) =>
    compose(
      "exec",
      "-T",
      spec.postgres,
      "psql",
      "-U",
      "tilecast",
      "-d",
      "tilecast",
      "-tAc",
      sql,
    );
  const markers = () =>
    psql("SELECT note FROM catalog_qualification").stdout.trim() +
    "|" +
    compose(
      "exec",
      "-T",
      spec.server,
      "cat",
      "/data/catalog-qualification",
    ).stdout.trim();
  try {
    inHost(`rm -rf /d/${id}`, base);
    if (spec.prepare) inHost(spec.prepare[0], spec.prepare[1]);
    const config = compose("config", "--format", "json");
    const rendered = JSON.parse(config.stdout);
    const text = JSON.stringify(rendered);
    record("definition.renders", config.code === 0);
    record("definition.no-docker-socket", !text.includes("docker.sock"));
    record(
      "definition.no-published-database",
      !(rendered.services[spec.postgres].ports ?? []).length,
    );
    const up = compose("up", "--detach", "--wait", "--wait-timeout", "300");
    record(
      "install.starts-healthy",
      up.code === 0,
      up.code === 0 ? "" : up.out.slice(-2000),
    );
    const api = identity();
    record("install.server-answers", api !== "", `apiVersion ${api}`);
    const marker = hex(8);
    psql(
      `CREATE TABLE catalog_qualification (note text); INSERT INTO catalog_qualification VALUES ('${marker}')`,
    );
    compose(
      "exec",
      "-T",
      spec.server,
      "sh",
      "-c",
      `printf ${marker} > /data/catalog-qualification`,
    );
    const first = markers();
    const owner = compose(
      "exec",
      "-T",
      spec.server,
      "stat",
      "-c",
      "%u",
      "/data/media",
    );
    record("install.data-owned-by-server", owner.code === 0, owner.out.trim());
    if (id === "casaos") {
      const secret = inHost(
        "stat -c '%a %u:%g %s' /d/secrets/postgres_password",
        `${base}/casaos`,
      );
      record(
        "install.generated-credential",
        secret.out.trim() === "440 70:101 64",
        secret.out.trim(),
      );
    }
    const down = compose("down");
    const again = compose("up", "--detach", "--wait", "--wait-timeout", "300");
    const second = markers();
    record(
      "install.restart-keeps-installation",
      down.code === 0 &&
        again.code === 0 &&
        second === first &&
        first === `${marker}|${marker}`,
      `${first} -> ${second}`,
    );
  } catch (error) {
    record("harness", false, String(error));
  } finally {
    compose("down", "--volumes");
    inHost(`rm -rf /d/${id}`, base);
    rmSync(work, { recursive: true, force: true });
  }
  return {
    platform: id,
    definition: spec.file,
    version: release.version,
    serverImage: `${release.server.image}@${release.server.digest}`,
    architecture: release.server.platforms.includes(hostArch)
      ? hostArch
      : `${release.server.platforms[0]} (emulated on ${hostArch})`,
    commit: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
    dirty:
      execFileSync("git", ["status", "--porcelain", "deploy/catalog"], {
        cwd: root,
        encoding: "utf8",
      }).trim() !== "",
    finishedAt: new Date().toISOString(),
    scenarios,
    passed: scenarios.every((s) => s.result === "passed"),
  };
}

const args = process.argv.slice(2);
const value = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const out = value("--out");
if (!out) {
  console.error("usage: run.mjs --out DIR [--platforms casaos,runtipi,umbrel]");
  process.exit(2);
}
mkdirSync(out, { recursive: true });
let failed = false;
for (const id of value("--platforms", Object.keys(platforms).join(",")).split(
  ",",
)) {
  if (!platforms[id]) throw new Error(`unknown platform ${id}`);
  const result = qualify(id);
  writeFileSync(
    join(out, `${id}.json`),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(`${id}: ${result.passed ? "passed" : "failed"}`);
  for (const s of result.scenarios)
    console.log(
      `  ${s.result.padEnd(7)} ${s.id}${s.result === "failed" && s.detail ? ` (${s.detail.slice(0, 300)})` : ""}`,
    );
  failed ||= !result.passed;
}
process.exit(failed ? 1 : 0);
