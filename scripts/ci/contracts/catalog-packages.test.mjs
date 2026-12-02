import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { qualificationDefinition } from "../../qualification/catalog/run.mjs";

// The app-platform definitions in deploy/catalog are Tilecast Container
// installations in other platforms' formats. These tests keep them on the
// canonical Container layout and on the one release that release.json names.

const read = (path) => readFileSync(path, "utf8");
const yaml = (path) => parse(read(path), { uniqueKeys: true });
const release = JSON.parse(read("deploy/catalog/release.json"));
const canonical = yaml("deploy/docker/compose.yml");

const serverRef = `${release.server.image}:${release.version}@${release.server.digest}`;
const postgresRef = `${release.postgres.image}:${release.postgres.tag}@${release.postgres.digest}`;

const definitions = {
  casaos: {
    file: "deploy/catalog/casaos/Tilecast/docker-compose.yml",
    server: "server",
    postgres: "postgres",
  },
  runtipi: {
    file: "deploy/catalog/runtipi/apps/tilecast/docker-compose.yml",
    server: "tilecast",
    postgres: "tilecast-db",
  },
  umbrel: {
    file: "deploy/catalog/umbrel/tilecast/docker-compose.yml",
    server: "server",
    postgres: "postgres",
  },
};

// Compose accepts a map or a KEY=value list.
const environment = (service) =>
  Array.isArray(service.environment)
    ? Object.fromEntries(
        service.environment.map((entry) => entry.split(/=(.*)/s).slice(0, 2)),
      )
    : { ...(service.environment ?? {}) };

const mountTargets = (service) =>
  (service.volumes ?? []).map((volume) => String(volume).split(":")[1]);

// The Server settings that every installation must share with the
// canonical Container definition. Everything else keeps its Server default.
const fixedServerSettings = [
  "TILECAST_ENV",
  "TILECAST_MEDIA_ROOT",
  "TILECAST_UPDATE_ROOT",
  "TILECAST_FFMPEG_PATH",
  "TILECAST_FFPROBE_PATH",
];

test("release.json names one Stable release and pinned images", () => {
  assert.match(
    release.version,
    /^\d+\.\d+\.\d+$/,
    "a catalog follows Stable releases only",
  );
  assert.match(release.server.digest, /^sha256:[0-9a-f]{64}$/);
  assert.match(release.postgres.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(`ghcr.io/gbyo/tilecast-server`, release.server.image);
  assert.equal(
    canonical.services.server.image.split(":")[0],
    release.server.image,
  );
  assert.equal(
    canonical.services.postgres.image,
    `${release.postgres.image}:${release.postgres.tag}`,
    "same PostgreSQL major as Container",
  );
  assert.ok(release.server.platforms.length > 0);
  for (const platform of release.server.platforms)
    assert.ok(["amd64", "arm64"].includes(platform));
});

test("catalogs cannot be available until the pinned Server supports protected setup", () => {
  assert.equal(typeof release.server.protectedSetup, "boolean");
  if (!release.server.protectedSetup) {
    assert.deepEqual(release.catalogs, {
      casaos: "blocked",
      runtipi: "blocked",
      umbrel: "blocked",
    });
  }
  if (release.catalogs.umbrel === "ready") {
    assert.ok(release.server.protectedSetup);
    assert.ok(
      ["amd64", "arm64"].every((arch) =>
        release.server.platforms.includes(arch),
      ),
    );
  }
});

test("qualification creates a distinct project and data directory for every run", () => {
  const projects = new Set();
  for (const [id, definition] of Object.entries(definitions)) {
    for (let run = 0; run < 2; run++) {
      const { project, data, doc, env } = qualificationDefinition(id);
      assert.match(project, /^tcq-catalog-[a-z]+-[a-f0-9-]{36}$/);
      assert.ok(!projects.has(project));
      projects.add(project);
      assert.equal(doc.name, project);
      assert.equal(data, `/var/tmp/tcq-catalog/${project}`);
      for (const service of Object.values(doc.services)) {
        assert.ok(!service.ports?.length);
        for (const mount of service.volumes ?? []) {
          const source = mount
            .split(":")[0]
            .replace("${APP_DATA_DIR}", env.APP_DATA_DIR ?? "");
          assert.ok(source.startsWith(data + "/"), source);
        }
      }
      assert.ok(!doc.services.app_proxy);
      if (id === "umbrel") {
        const url = environment(
          doc.services[definition.server],
        ).TILECAST_DATABASE_URL;
        assert.ok(url.includes(`@${project}_postgres_1:5432/`), url);
        assert.equal(env.COMPOSE_COMPATIBILITY, "true");
      }
    }
  }
});

for (const [id, definition] of Object.entries(definitions)) {
  test(`${id} keeps the Container layout and the release images`, () => {
    const compose = yaml(definition.file);
    const server = compose.services[definition.server];
    const postgres = compose.services[definition.postgres];
    assert.ok(server && postgres, "a Server and a PostgreSQL service");

    for (const [name, service] of Object.entries(compose.services)) {
      if (!service.image) continue;
      assert.ok(
        [serverRef, postgresRef].includes(service.image),
        `${name} uses ${service.image}, not a release.json image`,
      );
    }
    assert.equal(server.image, serverRef);
    assert.equal(postgres.image, postgresRef);

    const env = environment(server);
    const reference = canonical.services.server.environment;
    for (const key of fixedServerSettings)
      assert.equal(
        String(env[key]),
        String(reference[key]),
        `${key} matches deploy/docker/compose.yml`,
      );
    if (!release.server.protectedSetup) {
      assert.equal(
        env.TILECAST_HTTP_ADDR,
        "127.0.0.1:8080",
        "unprotected setup must stay inside the container",
      );
      assert.ok(!server.ports?.length, "unprotected setup is never published");
    } else {
      assert.equal(env.TILECAST_HTTP_ADDR, reference.TILECAST_HTTP_ADDR);
      assert.ok(
        env.TILECAST_SETUP_CODE_FILE,
        "the released catalog must require its own setup code",
      );
    }
    assert.deepEqual(
      mountTargets(server).filter((target) => target === "/data"),
      ["/data"],
    );
    assert.ok(mountTargets(postgres).includes("/var/lib/postgresql/data"));
    assert.deepEqual(
      server.healthcheck.test,
      canonical.services.server.healthcheck.test,
    );
    assert.equal(postgres.healthcheck.test[0], "CMD-SHELL");
    assert.match(postgres.healthcheck.test[1], /^pg_isready /);
    assert.equal(
      server.depends_on[definition.postgres].condition,
      "service_healthy",
    );
  });

  test(`${id} keeps the database private and the host closed`, () => {
    const text = read(definition.file);
    const compose = yaml(definition.file);
    assert.ok(!text.includes("docker.sock"), "never mount the Docker socket");
    assert.ok(
      !/privileged|network_mode:\s*host|pid:\s*host|cap_add/.test(text),
    );
    assert.ok(
      !compose.services[definition.postgres].ports,
      "PostgreSQL is never published",
    );
    for (const [name, service] of Object.entries(compose.services)) {
      for (const volume of service.volumes ?? [])
        assert.ok(
          !String(volume).startsWith("/var/run") &&
            !String(volume).startsWith("/:"),
          `${name} mounts ${volume}`,
        );
    }
    const db = environment(compose.services[definition.postgres]);
    // Each installation generates its own password: a variable that the
    // platform fills per installation, or a file that the init service
    // writes. A literal value would be shared by every installation.
    if (db.POSTGRES_PASSWORD_FILE)
      assert.equal(db.POSTGRES_PASSWORD, undefined);
    else assert.match(String(db.POSTGRES_PASSWORD), /^\$\{[A-Z_]+\}$/);
    assert.ok(
      !/TILECAST_DATABASE_URL[=:]\s*postgres:\/\/[^$]*:[^$]+@/.test(text),
      "no literal database password",
    );
  });
}

test("CasaOS metadata matches the release", () => {
  const compose = yaml(definitions.casaos.file);
  const meta = compose["x-casaos"];
  assert.equal(compose.name, "tilecast");
  assert.equal(meta.version, release.version);
  assert.deepEqual(meta.architectures, release.server.platforms);
  assert.equal(meta.main, definitions.casaos.server);
  assert.equal(meta.port_map, "8080");
  if (release.server.protectedSetup) {
    assert.equal(
      meta.port_map,
      compose.services.server.ports[0].split(":").at(-1),
    );
  }
  assert.ok(
    meta.title.en_US &&
      meta.tagline.en_US &&
      meta.description.en_US &&
      meta.tips.before_install.en_US,
  );
  assert.ok(existsSync("deploy/catalog/casaos/Tilecast/icon.png"));
  // The init service writes the password once, for the PostgreSQL user (70)
  // and the Server group (101) only.
  const init = compose.services.init.command.join("\n");
  assert.match(init, /if \[ ! -s \/secrets\/postgres_password \]/);
  assert.match(init, /head -c 32 \/dev\/urandom/);
  assert.match(init, /chown 70:101 \/secrets\/postgres_password/);
  assert.match(init, /chmod 0440 \/secrets\/postgres_password/);
  assert.equal(compose.services.init.network_mode, "none");
});

test("Runtipi metadata matches the release and generates the password", () => {
  const config = JSON.parse(
    read("deploy/catalog/runtipi/apps/tilecast/config.json"),
  );
  const compose = yaml(definitions.runtipi.file);
  assert.equal(config.id, "tilecast");
  assert.equal(config.version, release.version);
  assert.deepEqual(config.supported_architectures, release.server.platforms);
  assert.equal(config.dynamic_config, true);
  if (!release.server.protectedSetup) {
    assert.equal(config.available, false);
    assert.equal(config.exposable, false);
  }
  assert.equal(compose["x-runtipi"].schema_version, 2);
  assert.deepEqual(compose.services.tilecast["x-runtipi"], {
    is_main: true,
    internal_port: 8080,
  });
  const password = config.form_fields.find(
    (field) => field.env_variable === "TILECAST_DB_PASSWORD",
  );
  assert.equal(password.type, "random");
  assert.ok(password.min >= 32);
  assert.equal(password.encoding, "hex", "the password goes into a URL");
  for (const field of [
    "id",
    "available",
    "name",
    "tipi_version",
    "short_desc",
    "author",
    "source",
  ])
    assert.ok(field in config, field);
  assert.ok(
    existsSync("deploy/catalog/runtipi/apps/tilecast/metadata/logo.jpg"),
  );
  assert.ok(
    existsSync("deploy/catalog/runtipi/apps/tilecast/metadata/description.md"),
  );
});

test("Umbrel metadata matches the release and derives the password", () => {
  const manifest = yaml("deploy/catalog/umbrel/tilecast/umbrel-app.yml");
  const compose = yaml(definitions.umbrel.file);
  assert.equal(manifest.id, "tilecast");
  assert.equal(manifest.version, release.version);
  assert.deepEqual(manifest.storage, { dataRoot: "data" });
  assert.equal(
    compose.services.app_proxy.environment.APP_HOST,
    "tilecast_server_1",
  );
  assert.equal(compose.services.app_proxy.environment.APP_PORT, 8080);
  assert.match(
    read("deploy/catalog/umbrel/tilecast/exports.sh"),
    /^export APP_TILECAST_DB_PASSWORD="\$\(derive_entropy "\$\{app_entropy_identifier\}-postgres-password"\)"$/m,
  );
  for (const dir of ["tilecast", "postgres"])
    assert.ok(
      existsSync(`deploy/catalog/umbrel/tilecast/data/${dir}/.gitkeep`),
    );
  for (const service of Object.values(compose.services)) {
    for (const volume of service.volumes ?? [])
      assert.match(String(volume), /^\$\{APP_DATA_DIR\}\/data\//);
  }
});
