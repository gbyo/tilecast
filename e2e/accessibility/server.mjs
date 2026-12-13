// Starts a real Tilecast Server for the accessibility suite: a fresh
// PostgreSQL database, temporary data directories, and a setup code, as a
// Tilecast Managed installer leaves them. The database is dropped on exit.
//
// TILECAST_A11Y_DATABASE_URL names a PostgreSQL role that may create and
// drop databases (default: the local server, database postgres). It needs
// psql, Go, FFmpeg, and FFprobe. Production Server startup validates the
// media tools even when the suite does not upload media.

import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serverPort, setupCode, studioOrigin } from "./environment.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const admin =
  process.env.TILECAST_A11Y_DATABASE_URL ??
  "postgres://localhost:5432/postgres?sslmode=disable";
const database = `tilecast_a11y_${randomBytes(4).toString("hex")}`;
const work = mkdtempSync(join(tmpdir(), "tilecast-a11y-"));

const tool = (name) => {
  try {
    return execFileSync("sh", ["-c", `command -v ${name}`], {
      encoding: "utf8",
    }).trim();
  } catch {
    return `/usr/bin/${name}`;
  }
};

async function sql(statement) {
  execFileSync("psql", [admin, "-v", "ON_ERROR_STOP=1", "-qc", statement], {
    stdio: "inherit",
  });
}

execFileSync(
  "go",
  ["build", "-o", join(work, "tilecast-server"), "./cmd/tilecast-server"],
  {
    cwd: join(root, "apps/server"),
    stdio: "inherit",
  },
);
await sql(`CREATE DATABASE ${database}`);

const now = new Date();
writeFileSync(
  join(work, "setup-code.json"),
  JSON.stringify({
    version: 1,
    sha256: createHash("sha256")
      .update(`tilecast-setup-code-v1:${setupCode.replaceAll("-", "")}`)
      .digest("hex"),
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 3600_000).toISOString(),
  }),
);

const url = new URL(admin);
url.pathname = `/${database}`;
const server = spawn(join(work, "tilecast-server"), [], {
  stdio: "inherit",
  env: {
    ...process.env,
    TILECAST_ENV: "production",
    TILECAST_DATABASE_URL: url.toString(),
    TILECAST_HTTP_ADDR: `127.0.0.1:${serverPort}`,
    TILECAST_PUBLIC_URL: studioOrigin,
    TILECAST_MEDIA_ROOT: join(work, "data/media"),
    TILECAST_UPDATE_ROOT: join(work, "data/updates"),
    TILECAST_BACKUP_ROOT: join(work, "data/backups"),
    TILECAST_SECRETS_KEY_FILE: join(work, "data/secrets/kek.json"),
    TILECAST_SETUP_CODE_FILE:
      process.env.TILECAST_A11Y_CONTAINER === "1"
        ? ""
        : join(work, "setup-code.json"),
    TILECAST_MOSAIC_DISABLED: "true",
    TILECAST_FONT_CATALOG_ENABLED: "false",
    TILECAST_FFMPEG_PATH: tool("ffmpeg"),
    TILECAST_FFPROBE_PATH: tool("ffprobe"),
  },
});

let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  server.kill("SIGTERM");
  await new Promise((done) =>
    server.exitCode === null ? server.once("exit", done) : done(),
  );
  await sql(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`).catch((error) =>
    console.error(error),
  );
  rmSync(work, { recursive: true, force: true });
  process.exit(code);
}
server.on("exit", (code) => stop(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stop(0));
