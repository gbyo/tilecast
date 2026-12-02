#!/usr/bin/env node
// Runs each app-platform definition in deploy/catalog with the local Docker
// engine, as that platform would, and writes one JSON result per platform.
//
//   node scripts/qualification/catalog/run.mjs --out DIR [--platforms casaos,runtipi,umbrel]
//
// The run checks the generated database credential, the data directory
// owner, health, and that a stop and start keeps the installation. It does
// not run CasaOS, Runtipi or umbrelOS themselves: it gives the definition
// the variables and directories that the platform documents. Every run owns
// a unique Compose project and directory under /var/tmp/tcq-catalog, without
// publishing a host port or allowing a platform proxy to expose the Server.

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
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
const helper = `${release.postgres.image}:${release.postgres.tag}@${release.postgres.digest}`;

const platforms = {
  casaos: {
    file: "casaos/Tilecast/docker-compose.yml",
    server: "server",
    postgres: "postgres",
    env: () => ({}),
    rewrite: (doc, data) =>
      YAML.parse(
        YAML.stringify(doc).replaceAll("/DATA/AppData/tilecast", data),
      ),
  },
  runtipi: {
    file: "runtipi/apps/tilecast/docker-compose.yml",
    server: "tilecast",
    postgres: "tilecast-db",
    env: (data) => ({
      APP_DATA_DIR: data,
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
    prepare:
      "mkdir -p /d/data/tilecast /d/data/postgres && chown 1000:1000 /d/data/tilecast /d/data/postgres",
    env: (data) => ({
      APP_DATA_DIR: data,
      APP_PROXY_PORT: "8618",
      DEVICE_DOMAIN_NAME: "umbrel.local",
      APP_TILECAST_DB_PASSWORD: hex(32),
      COMPOSE_COMPATIBILITY: "true",
    }),
    // umbrelOS supplies app_proxy; it has no image of its own here.
    rewrite: (doc, _data, project) => {
      delete doc.services.app_proxy;
      doc.services.server.environment.TILECAST_DATABASE_URL =
        doc.services.server.environment.TILECAST_DATABASE_URL.replace(
          "tilecast_postgres_1",
          `${project}_postgres_1`,
        );
      return doc;
    },
  },
};

function hex(bytes) {
  return randomBytes(bytes).toString("hex");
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

// Construct the disposable definition without touching Docker, so the CI
// contract can verify the actual project, host paths and network isolation.
export function qualificationDefinition(id) {
  const spec = platforms[id];
  if (!spec) throw new Error(`unknown platform ${id}`);
  const project = `tcq-catalog-${id}-${randomUUID()}`;
  const data = join(base, project);
  const doc = spec.rewrite(
    YAML.parse(readFileSync(join(catalog, spec.file), "utf8")),
    data,
    project,
  );
  doc.name = project;
  // Tests use compose exec, never a published host port. Do not expose
  // first-run setup to another host, even if the definition has a port.
  for (const service of Object.values(doc.services)) {
    delete service.ports;
  }
  return { project, data, doc, env: spec.env(data) };
}

function qualify(id, hostArch) {
  const spec = platforms[id];
  const { project, data, doc, env: platformEnv } = qualificationDefinition(id);
  const work = mkdtempSync(join(tmpdir(), `tcq-catalog-${id}-`));
  const file = join(work, "compose.yml");
  // The release image may lack this host's architecture; run it emulated.
  const platform = release.server.platforms.includes(hostArch)
    ? hostArch
    : release.server.platforms[0];
  doc.services[spec.server].platform = `linux/${platform}`;
  writeFileSync(file, YAML.stringify(doc));
  const env = { ...process.env, ...platformEnv };
  const compose = (...args) =>
    docker(["compose", "-p", project, "-f", file, ...args], { env });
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
  let allocated = false;
  try {
    // A newly created directory is the ownership boundary. If it already
    // exists, do not start or clean up anything belonging to that run.
    const allocate = inHost(`mkdir /d/${project}`, base);
    if (allocate.code !== 0)
      throw new Error("could not allocate isolated catalog data directory");
    allocated = true;
    if (spec.prepare && inHost(spec.prepare, data).code !== 0) {
      throw new Error("could not prepare isolated catalog data directory");
    }
    const config = compose("config", "--format", "json");
    const rendered = JSON.parse(config.stdout);
    const text = JSON.stringify(rendered);
    record("definition.renders", config.code === 0);
    record("definition.no-docker-socket", !text.includes("docker.sock"));
    record(
      "definition.no-published-database",
      !(rendered.services[spec.postgres].ports ?? []).length,
    );
    record(
      "definition.no-published-ports",
      Object.values(rendered.services).every(
        (service) => !service.ports?.length,
      ),
    );
    const up = compose("up", "--detach", "--wait", "--wait-timeout", "300");
    record(
      "install.starts-healthy",
      up.code === 0,
      up.code === 0 ? "" : up.out.slice(-2000),
    );
    const api = identity();
    record("install.server-answers", api !== "", `apiVersion ${api}`);
    if (!release.server.protectedSetup) {
      // The pinned Server lacks a setup code: a healthy local listener must
      // not answer even another container on the Compose network.
      const isolated = compose(
        "exec",
        "-T",
        spec.postgres,
        "sh",
        "-ec",
        `command -v wget >/dev/null; if wget -T 3 -qO /dev/null http://${spec.server}:8080/readyz; then exit 1; fi`,
      );
      record(
        "install.unprotected-setup-is-container-local",
        api !== "" && isolated.code === 0,
      );
    }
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
        data,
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
    if (allocated) {
      const down = compose("down", "--volumes");
      if (down.code === 0) {
        const cleanup = inHost(`rm -rf /d/${project}`, base);
        record("cleanup", cleanup.code === 0, cleanup.out.slice(-300));
      } else {
        // Keep the uniquely scoped data rather than delete files under
        // containers that failed to stop.
        record("cleanup", false, down.out.slice(-300));
      }
    }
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

function main() {
  const host = docker(["version", "--format", "{{.Server.Arch}}"]);
  if (host.code !== 0 || !host.stdout.trim()) {
    throw new Error("could not determine Docker Engine architecture");
  }
  const hostArch = host.stdout.trim();
  const args = process.argv.slice(2);
  const value = (name, fallback) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : fallback;
  };
  const out = value("--out");
  if (!out) {
    console.error(
      "usage: run.mjs --out DIR [--platforms casaos,runtipi,umbrel]",
    );
    process.exit(2);
  }
  mkdirSync(out, { recursive: true });
  let failed = false;
  for (const id of value("--platforms", Object.keys(platforms).join(",")).split(
    ",",
  )) {
    if (!platforms[id]) throw new Error(`unknown platform ${id}`);
    const result = qualify(id, hostArch);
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
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
