import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { check } from "../tools/pluginctl/check.ts";
import { generate } from "../tools/pluginctl/generate.ts";
import { collectMigrations } from "../tools/pluginctl/migrations.ts";
import { discover, repoRoot } from "../tools/pluginctl/repo.ts";
import { createMigration } from "../tools/pluginctl/scaffold-migration.ts";
import { scaffold } from "../tools/pluginctl/scaffold.ts";

let root: string;

/** A throwaway repository with the pieces pluginctl reads. */
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "pluginctl-"));
  mkdirSync(join(dir, "plugins"));
  mkdirSync(join(dir, "apps/server/internal/database/migrations"), {
    recursive: true,
  });
  writeFileSync(
    join(dir, "apps/server/internal/database/migrations/00001_foundation.sql"),
    "-- +goose Up\nSELECT 1;\n-- +goose Down\nSELECT 1;\n",
  );
  mkdirSync(join(dir, "docs/openapi"), { recursive: true });
  writeFileSync(
    join(dir, "docs/openapi/core.yaml"),
    "openapi: 3.1.0\ninfo:\n  title: Core\n  version: 1.0.0\npaths:\n  /healthz:\n    get:\n      operationId: health\n      description: The server process is running.\n      responses:\n        '200':\n          description: ok\n          content:\n            application/json:\n              schema:\n                type: object\n                additionalProperties: true\ncomponents:\n  parameters:\n    CSRFToken:\n      name: X-CSRF-Token\n      in: header\n      required: false\n      schema:\n        type: string\n    ResourceID:\n      name: id\n      in: path\n      required: true\n      schema:\n        type: string\n        format: uuid\n  responses:\n    NotFound:\n      description: Missing\n  schemas:\n    Error:\n      type: object\n      additionalProperties: true\n",
  );
  writeFileSync(
    join(dir, "plugins/review-eligibility.json"),
    JSON.stringify({ eligible: ["@gbyo"] }),
  );
  mkdirSync(join(dir, "packages/plugin-sdk/schema"), { recursive: true });
  cpSync(
    join(repoRoot(), "packages/plugin-sdk/schema"),
    join(dir, "packages/plugin-sdk/schema"),
    { recursive: true },
  );
  mkdirSync(join(dir, "packages/widget-sdk/schema"), { recursive: true });
  cpSync(
    join(repoRoot(), "packages/widget-sdk/schema/tilecast-widget.schema.json"),
    join(dir, "packages/widget-sdk/schema/tilecast-widget.schema.json"),
  );
  mkdirSync(join(dir, "packages/data-source-sdk/schema"), {
    recursive: true,
  });
  cpSync(
    join(
      repoRoot(),
      "packages/data-source-sdk/schema/tilecast-datasource.schema.json",
    ),
    join(
      dir,
      "packages/data-source-sdk/schema/tilecast-datasource.schema.json",
    ),
  );
  return dir;
}

async function generateInto(dir: string) {
  const repo = discover(dir);
  const { files, problems } = await generate(repo);
  expect(problems).toEqual([]);
  for (const [path, content] of files) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

async function problems(dir: string) {
  return (await check(discover(dir))).map((problem) => problem.message);
}

/** Replace the fixture core document with one test operation set. */
function writeCore(dir: string, paths: string[]) {
  writeFileSync(
    join(dir, "docs/openapi/core.yaml"),
    [
      "openapi: 3.1.0",
      "info:",
      "  title: Core",
      "  version: 1.0.0",
      "paths:",
      ...paths,
      "components:",
      "  schemas:",
      "    Error: { type: object, additionalProperties: true }",
      "",
    ].join("\n"),
  );
}

function editManifest(
  dir: string,
  name: string,
  edit: (manifest: Record<string, unknown>) => void,
) {
  const path = join(dir, "plugins", name, "tilecast.plugin.json");
  const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<
    string,
    unknown
  >;
  edit(manifest);
  writeFileSync(path, JSON.stringify(manifest, null, 2));
}

beforeEach(() => {
  root = makeRepo();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("pluginctl", () => {
  it("scaffolds a sixth plugin that passes every check without touching core files", async () => {
    const created = scaffold(root, {
      id: "transit_alerts",
      category: "Automation",
      maintainer: "@someone-new",
      api: true,
    });
    expect(
      created.every((path) => path.startsWith("plugins/transit-alerts/")),
    ).toBe(true);
    await generateInto(root);
    expect(await problems(root)).toEqual([]);

    const registry = readFileSync(
      join(root, "plugins/registry_gen.go"),
      "utf8",
    );
    expect(registry).toContain(
      'transitalerts "github.com/tilecast/tilecast/plugins/transit-alerts"',
    );
    expect(registry).toContain("transitalerts.New(),");
    const codeowners = readFileSync(join(root, ".github/CODEOWNERS"), "utf8");
    expect(codeowners).toContain("# Do not edit");
    expect(codeowners).toContain(
      "# transit_alerts: also maintained by @someone-new",
    );
    expect(codeowners).toContain(
      "# /plugins/transit-alerts/ has no maintainer eligible",
    );
  });

  it("validates a plugin's nested Widgets against the Widget schema", async () => {
    scaffold(root, {
      id: "transit_alerts",
      category: "Display",
      maintainer: "@gbyo",
      api: false,
    });
    const widget = join(root, "plugins/transit-alerts/widgets/departures");
    mkdirSync(join(widget, "runtime"), { recursive: true });
    writeFileSync(
      join(widget, "tilecast.widget.json"),
      JSON.stringify({
        apiVersion: 1,
        id: "transit_alerts_departures",
        version: 1,
        name: "Departures",
        description: "Departure times.",
        category: "Essentials",
        icon: "layout",
        runtime: "native",
        configurationSchema: { fields: [] },
        defaultConfiguration: {},
        presentationSchemaVersion: 1,
        requiredCapabilities: {},
        emptyStateBehavior: "text",
        deprecation: {},
        component: {
          type: "transitalerts.departures",
          version: 1,
          tagName: "tc-widget-transitalerts-departures",
          entrypoint: "./runtime/index.ts",
          configTemplate: {},
          empty: "render",
        },
        compatibility: { fallback: "none" },
      }),
    );
    writeFileSync(
      join(widget, "runtime/index.ts"),
      'import { defineWidget } from "@tilecast/widget-sdk";\nexport default defineWidget;\n',
    );
    await generateInto(root);
    expect(await problems(root)).toEqual([]);
  });

  it("reports a nested Widget directory with no manifest as missing, not invalid JSON", async () => {
    scaffold(root, {
      id: "transit_alerts",
      category: "Display",
      maintainer: "@gbyo",
      api: false,
    });
    mkdirSync(join(root, "plugins/transit-alerts/widgets/departures/runtime"), {
      recursive: true,
    });
    const found = await problems(root);
    expect(found).toContainEqual(
      expect.stringContaining("widgets/departures has no tilecast.widget.json"),
    );
    expect(found.join("\n")).not.toContain("is not valid JSON");
  });

  it("rejects a nested Widget that declares its own source", async () => {
    scaffold(root, {
      id: "transit_alerts",
      category: "Display",
      maintainer: "@gbyo",
      api: false,
    });
    const widget = join(root, "plugins/transit-alerts/widgets/departures");
    mkdirSync(join(widget, "runtime"), { recursive: true });
    writeFileSync(
      join(widget, "tilecast.widget.json"),
      JSON.stringify({
        apiVersion: 1,
        id: "transit_alerts_departures",
        version: 1,
        name: "Departures",
        description: "Departure times.",
        category: "Essentials",
        icon: "layout",
        runtime: "native",
        source: { kind: "core" },
        configurationSchema: { fields: [] },
        defaultConfiguration: {},
        presentationSchemaVersion: 1,
        requiredCapabilities: {},
        emptyStateBehavior: "text",
        deprecation: {},
        component: {
          type: "transitalerts.departures",
          version: 1,
          tagName: "tc-widget-transitalerts-departures",
          entrypoint: "./runtime/index.ts",
          configTemplate: {},
          empty: "render",
        },
        compatibility: { fallback: "none" },
      }),
    );
    await generateInto(root);
    const found = await problems(root);
    expect(found.some((message) => message.includes("source"))).toBe(true);
  });

  it("validates a plugin's nested Data Sources against the Data Source schema", async () => {
    scaffold(root, {
      id: "transit_alerts",
      category: "Display",
      maintainer: "@gbyo",
      api: false,
    });
    const source = join(root, "plugins/transit-alerts/data-sources/arrivals");
    mkdirSync(join(source, "fixtures"), { recursive: true });
    writeFileSync(
      join(source, "tilecast.datasource.json"),
      JSON.stringify({
        apiVersion: 1,
        id: "transit_alerts_arrivals",
        version: 1,
        name: "Arrivals",
        description: "Arrival times.",
        category: "Essentials",
        icon: "layout",
        configurationSchema: { fields: [] },
        defaultConfiguration: {},
        outputSchema: {
          kind: "records",
          fields: [{ key: "title", label: "Title", type: "text" }],
        },
        adapterId: "manual_records",
        refreshBehavior: "manual",
      }),
    );
    writeFileSync(join(source, "fixtures/default.json"), "{}\n");
    await generateInto(root);
    expect(await problems(root)).toEqual([]);
  });

  it("rejects a nested Data Source without its fixture or with its own source", async () => {
    scaffold(root, {
      id: "transit_alerts",
      category: "Display",
      maintainer: "@gbyo",
      api: false,
    });
    const bare = join(root, "plugins/transit-alerts/data-sources/bare");
    mkdirSync(bare, { recursive: true });
    writeFileSync(
      join(bare, "tilecast.datasource.json"),
      JSON.stringify({
        apiVersion: 1,
        id: "transit_alerts_bare",
        version: 1,
        name: "Bare",
        description: "Bare.",
        category: "Essentials",
        icon: "layout",
        source: { kind: "core" },
        configurationSchema: { fields: [] },
        defaultConfiguration: {},
        outputSchema: {
          kind: "records",
          fields: [{ key: "title", label: "Title", type: "text" }],
        },
        adapterId: "manual_records",
      }),
    );
    await generateInto(root);
    const found = await problems(root);
    expect(
      found.some((message) => message.includes("fixtures/default.json")),
    ).toBe(true);
    expect(found.some((message) => message.includes("source"))).toBe(true);
  });

  it("detects generated files that are stale", async () => {
    scaffold(root, {
      id: "transit_alerts",
      category: "Display",
      maintainer: "@gbyo",
      api: false,
    });
    await generateInto(root);
    editManifest(root, "transit-alerts", (manifest) => {
      manifest.maintainers = ["@gbyo", "@another"];
    });
    expect(await problems(root)).toContain(
      "generated file is stale; run npm run plugins:generate",
    );
  });

  it("requires the directory to match the id and entry points to exist", async () => {
    scaffold(root, {
      pluginApi: 2,
      id: "transit_alerts",
      category: "Display",
      maintainer: "@gbyo",
      api: false,
    });
    editManifest(root, "transit-alerts", (manifest) => {
      manifest.id = "transit_feeds";
      manifest.studio = {
        route: "/plugins/elsewhere",
        entrypoint: "./studio/index.tsx",
      };
    });
    rmSync(join(root, "plugins/transit-alerts/studio/index.tsx"));
    await generateInto(root);
    const found = await problems(root);
    expect(found).toContain("directory must be named plugins/transit-feeds");
    expect(found).toContain("studio.route must be /plugins/transit-alerts");
    expect(found).toContain(
      "studio.entrypoint ./studio/index.tsx does not exist",
    );
  });

  it("accepts only the conventional entry points, in both directions", async () => {
    scaffold(root, {
      pluginApi: 2,
      id: "transit_alerts",
      category: "Display",
      maintainer: "@gbyo",
      api: false,
    });
    await generateInto(root);
    editManifest(root, "transit-alerts", (manifest) => {
      manifest.studio = {
        route: "/plugins/transit-alerts",
        entrypoint: "./studio/editor.tsx",
      };
    });
    const renamed = (await check(discover(root))).map(
      (problem) => `${problem.file ?? ""} ${problem.message}`,
    );
    expect(renamed.join("\n")).toMatch(/studio\.entrypoint/);

    editManifest(root, "transit-alerts", (manifest) => {
      delete manifest.studio;
    });
    await generateInto(root);
    expect(await problems(root)).toContain(
      "studio/index.tsx exists but the manifest does not declare it",
    );
  });

  it("scopes runtime CSS to the plugin", async () => {
    scaffold(root, {
      id: "transit_alerts",
      category: "Display",
      maintainer: "@gbyo",
      api: false,
      player: { required: ["player.clock@1"] },
    });
    writeFileSync(
      join(root, "plugins/transit-alerts/runtime/transit.css"),
      ".tc-transit-alerts { color: red; }\n#content-stage { bottom: 0; }\n",
    );
    await generateInto(root);
    expect(await problems(root)).toContain(
      'runtime/transit.css: selector "#content-stage" must start with .tc-transit-alerts',
    );
  });

  it("refuses a Plugin API v1 manifest", async () => {
    scaffold(root, {
      id: "transit_alerts",
      category: "Display",
      maintainer: "@gbyo",
      api: false,
    });
    editManifest(root, "transit-alerts", (manifest) => {
      manifest.apiVersion = 1;
    });
    expect(await problems(root)).toContain(
      "Plugin API v1 is retired; use Plugin Manifest API 3 (apiVersion 3).",
    );
  });

  it("keeps plugins to the SDK and their own directory", async () => {
    scaffold(root, {
      pluginApi: 2,
      id: "transit_alerts",
      category: "Display",
      maintainer: "@gbyo",
      api: false,
    });
    const studio = join(root, "plugins/transit-alerts/studio/index.tsx");
    writeFileSync(
      studio,
      `import { api } from "../../../apps/dashboard/src/api/client";\n${readFileSync(studio, "utf8")}`,
    );
    const go = join(root, "plugins/transit-alerts/plugin.go");
    writeFileSync(
      go,
      readFileSync(go, "utf8").replace(
        "import (\n",
        'import (\n\t"github.com/tilecast/tilecast/apps/server/internal/auth"\n',
      ),
    );
    mkdirSync(join(root, "plugins/transit-alerts/runtime"));
    writeFileSync(
      join(root, "plugins/transit-alerts/runtime/index.ts"),
      `import React from "react";\nexport default React;\n`,
    );
    await generateInto(root);
    const found = await problems(root);
    expect(
      found.some((message) => message.includes("outside the plugin directory")),
    ).toBe(true);
    expect(
      found.some((message) =>
        message.includes(
          "imports github.com/tilecast/tilecast/apps/server/internal/auth",
        ),
      ),
    ).toBe(true);
    expect(found.some((message) => message.startsWith("imports react;"))).toBe(
      true,
    );
  });

  it("refuses overlapping API base paths and undescribed routes", async () => {
    scaffold(root, {
      pluginApi: 2,
      id: "transit_alerts",
      category: "Display",
      maintainer: "@gbyo",
      api: true,
    });
    scaffold(root, {
      pluginApi: 2,
      id: "transit_boards",
      category: "Display",
      maintainer: "@gbyo",
      api: true,
    });
    editManifest(root, "transit-boards", (manifest) => {
      manifest.api = { basePaths: ["/plugins/transit-alerts/boards"] };
    });
    await generateInto(root).catch(() => undefined);
    const found = await problems(root);
    expect(found).toContain(
      "api base path /plugins/transit-alerts/boards overlaps /plugins/transit-alerts of transit_alerts",
    );
    expect(found).toContain(
      "a plugin with api.basePaths must describe them in api.openapi",
    );
  });

  it("composes plugin OpenAPI fragments into the canonical document", async () => {
    scaffold(root, {
      id: "transit_alerts",
      category: "Display",
      maintainer: "@gbyo",
      api: true,
    });
    writeFileSync(
      join(root, "plugins/transit-alerts/api/openapi.yaml"),
      [
        "openapi: 3.1.0",
        "info: { title: Transit Alerts, version: '1' }",
        "paths:",
        "  /api/v1/plugins/transit-alerts/feeds:",
        "    get:",
        "      operationId: listTransitFeeds",
        "      description: List configured transit feeds.",
        "      responses:",
        "        '200':",
        "          description: Feeds",
        "          content:",
        "            application/json:",
        "              schema:",
        "                type: object",
        "                additionalProperties: true",
        "        '404': { $ref: '../../../docs/openapi/core.yaml#/components/responses/NotFound' }",
        "components:",
        "  schemas:",
        "    TransitFeed: { type: object, additionalProperties: true }",
        "",
      ].join("\n"),
    );
    await generateInto(root);
    const composed = readFileSync(join(root, "docs/openapi.yaml"), "utf8");
    expect(composed.startsWith("# Generated by pluginctl")).toBe(true);
    expect(composed).toContain("/api/v1/plugins/transit-alerts/feeds:");
    expect(composed).toContain('$ref: "#/components/responses/NotFound"');
    expect(composed).toContain("TransitFeed:");
    expect(await problems(root)).toEqual([]);

    writeFileSync(
      join(root, "plugins/transit-alerts/api/openapi.yaml"),
      "openapi: 3.1.0\ninfo: { title: x, version: '1' }\npaths:\n  /api/v1/screens:\n    get: { responses: { '200': { description: x } } }\n",
    );
    expect(await problems(root)).toContain(
      "path /api/v1/screens is outside the manifest's api.basePaths",
    );
  });

  it("requires content on a 200 JSON response", async () => {
    writeCore(root, [
      "  /api/v1/things:",
      "    get:",
      "      operationId: listThings",
      "      description: List things for an authenticated dashboard user.",
      "      responses:",
      "        '200': { description: Things }",
    ]);
    await generateInto(root);
    expect(await problems(root)).toContain(
      "GET /api/v1/things (listThings) 200 success body needs content",
    );
  });

  it("accepts a described 200 alongside a bodyless 204", async () => {
    writeCore(root, [
      "  /api/v1/things:",
      "    delete:",
      "      operationId: clearThings",
      "      description: Clear things for an authenticated dashboard user.",
      "      responses:",
      "        '200':",
      "          description: Things",
      "          content:",
      "            application/json:",
      "              schema: { type: object, additionalProperties: true }",
      "        '204': { description: Nothing left }",
    ]);
    await generateInto(root);
    expect(await problems(root)).toEqual([]);
  });

  it("accepts bodyless HEAD and 101 protocol-upgrade responses", async () => {
    writeCore(root, [
      "  /api/v1/things/headers:",
      "    head:",
      "      operationId: headThings",
      "      description: Preview headers for an authenticated dashboard user.",
      "      responses:",
      "        '200': { description: Headers }",
      "  /api/v1/player/socket:",
      "    get:",
      "      operationId: playerSocket",
      "      description: Open the authenticated player WebSocket channel.",
      "      responses:",
      "        '101': { description: Switching protocols }",
    ]);
    await generateInto(root);
    expect(await problems(root)).toEqual([]);
  });

  it("requires a schema for every success media type", async () => {
    writeCore(root, [
      "  /api/v1/things:",
      "    get:",
      "      operationId: listThings",
      "      description: List things for an authenticated dashboard user.",
      "      responses:",
      "        '200':",
      "          description: Things",
      "          content:",
      "            application/json: {}",
    ]);
    await generateInto(root);
    expect(await problems(root)).toContain(
      "GET /api/v1/things (listThings) application/json success body needs a schema",
    );
  });

  it("accepts a binary download body with a schema", async () => {
    writeCore(root, [
      "  /api/v1/things/export:",
      "    get:",
      "      operationId: exportThings",
      "      description: Download things for an authenticated dashboard user.",
      "      responses:",
      "        '200':",
      "          description: Things archive",
      "          content:",
      "            application/octet-stream:",
      "              schema: { type: string, format: binary }",
    ]);
    await generateInto(root);
    expect(await problems(root)).toEqual([]);
  });

  it("resolves a new plugin's automation with no central edits", async () => {
    scaffold(root, {
      pluginApi: 2,
      id: "room_comfort",
      category: "Display",
      maintainer: "@gbyo",
      api: true,
    });
    writeFileSync(
      join(root, "plugins/room-comfort/api/openapi.yaml"),
      `openapi: 3.1.0
info:
  title: Room Comfort plugin API
  version: "1"
paths:
  /api/v1/plugins/room-comfort/thermostats:
    get:
      operationId: listThermostats
      description: List configured thermostats.
      responses:
        "200": { description: Thermostats }
    post:
      operationId: setThermostat
      description: Set a thermostat target temperature.
      responses:
        "201": { description: Set }
`,
    );
    writeFileSync(
      join(root, "plugins/room-comfort/automation.yaml"),
      `apiVersion: 1
operations:
  - operationId: listThermostats
    risk: read
    cli:
      path: [room-comfort, thermostat, list]
    mcp:
      action: list_thermostats
  - operationId: setThermostat
    risk: routine
    cli:
      path: [room-comfort, thermostat, set]
    mcp:
      action: set_thermostat
    input: document
`,
    );
    await generateInto(root);
    expect(await problems(root)).toEqual([]);
    const resolved = JSON.parse(
      readFileSync(
        join(root, "plugins/room-comfort/automation.gen.json"),
        "utf8",
      ),
    ) as {
      plugin: string;
      operations: {
        operationId: string;
        method: string;
        path: string;
        cliPath: string[];
        mcpAction: string;
      }[];
    };
    expect(resolved.plugin).toBe("room_comfort");
    expect(resolved.operations).toHaveLength(2);
    const list = resolved.operations.find(
      (operation) => operation.operationId === "listThermostats",
    );
    expect(list?.method).toBe("get");
    expect(list?.path).toBe("/api/v1/plugins/room-comfort/thermostats");
    expect(list?.cliPath).toEqual(["room-comfort", "thermostat", "list"]);
    expect(list?.mcpAction).toBe("list_thermostats");
    const set = resolved.operations.find(
      (operation) => operation.operationId === "setThermostat",
    );
    expect(set?.method).toBe("post");
  });

  it("reserves migrations from the one global sequence", async () => {
    scaffold(root, {
      id: "transit_alerts",
      category: "Display",
      maintainer: "@gbyo",
      api: false,
    });
    expect(() =>
      createMigration(discover(root), "transit_alerts", "feeds"),
    ).toThrow(/does not declare "migrations"/);
    editManifest(root, "transit-alerts", (manifest) => {
      manifest.migrations = "./migrations";
    });
    const go = join(root, "plugins/transit-alerts/plugin.go");
    writeFileSync(
      go,
      readFileSync(go, "utf8").replace(
        "//go:embed tilecast.plugin.json",
        "//go:embed tilecast.plugin.json\n//go:embed migrations/*.sql",
      ),
    );
    const plugin = createMigration(discover(root), "transit_alerts", "feeds");
    const core = createMigration(discover(root), "core", "screens_index");
    expect(plugin).toBe("plugins/transit-alerts/migrations/00002_feeds.sql");
    expect(core).toBe(
      "apps/server/internal/database/migrations/00003_screens_index.sql",
    );

    writeFileSync(
      join(root, "plugins/transit-alerts/migrations/00003_clash.sql"),
      "-- +goose Up\n-- +goose Down\n",
    );
    const { problems: found } = collectMigrations(discover(root));
    expect(found.map((problem) => problem.message).join("\n")).toContain(
      "migration version 3 is also used by",
    );
  });

  describe("Plugin Manifest API 3", () => {
    const manifestOf = (dir: string) =>
      JSON.parse(
        readFileSync(
          join(root, "plugins", dir, "tilecast.plugin.json"),
          "utf8",
        ),
      ) as Record<string, any>;

    it("scaffolds Plugin Manifest API 3 by default", async () => {
      const created = scaffold(root, {
        id: "transit_alerts",
        category: "Automation",
        maintainer: "@gbyo",
        api: false,
      });
      const manifest = manifestOf("transit-alerts");
      expect(manifest.apiVersion).toBe(3);
      expect(manifest.api).toEqual({ basePaths: ["/plugins/transit-alerts"] });
      expect(manifest.services).toEqual([]);
      expect(manifest).not.toHaveProperty("player");
      // The host writes the routes and pages; the scaffold writes Go, the
      // conformance test, and the documentation page only.
      expect(created.sort()).toEqual([
        "plugins/transit-alerts/docs/index.mdx",
        "plugins/transit-alerts/plugin.go",
        "plugins/transit-alerts/plugin_test.go",
        "plugins/transit-alerts/tilecast.plugin.json",
      ]);
      expect(
        readFileSync(
          join(root, "plugins/transit-alerts/plugin_test.go"),
          "utf8",
        ),
      ).toContain("plugintest.Conformance");
      await generateInto(root);
      expect(await problems(root)).toEqual([]);
    });

    it("adds an OpenAPI fragment only for routes of the plugin's own", async () => {
      const created = scaffold(root, {
        id: "transit_alerts",
        category: "Automation",
        maintainer: "@gbyo",
        api: true,
      });
      expect(created).toContain("plugins/transit-alerts/api/openapi.yaml");
      expect(manifestOf("transit-alerts").api).toEqual({
        basePaths: ["/plugins/transit-alerts"],
        openapi: "./api/openapi.yaml",
      });
      await generateInto(root);
      expect(await problems(root)).toEqual([]);
    });

    it("scaffolds a plugin whose routes, API, and pages the host generates", async () => {
      const created = scaffold(root, {
        id: "room_sign",
        category: "Display",
        maintainer: "@gbyo",
        api: false,
        pluginApi: 3,
        player: { required: ["player.clock@1"] },
      });
      // Nothing for the host to generate is written by hand.
      expect(created.some((path) => path.includes("/studio/"))).toBe(false);
      expect(created.some((path) => path.includes("/api/"))).toBe(false);
      const manifest = manifestOf("room-sign");
      expect(manifest.apiVersion).toBe(3);
      expect(manifest.studio).toEqual({ route: "/plugins/room-sign" });
      expect(manifest.instances[0]).toMatchObject({
        kind: "item",
        targeting: "screens",
        operations: { singular: "RoomSignItem", plural: "RoomSignItems" },
      });
      await generateInto(root);
      expect(await problems(root)).toEqual([]);
      // The generated OpenAPI describes the five instance operations.
      const openapi = readFileSync(join(root, "docs/openapi.yaml"), "utf8");
      for (const id of [
        "listRoomSignItems",
        "createRoomSignItem",
        "getRoomSignItem",
        "updateRoomSignItem",
        "deleteRoomSignItem",
      ])
        expect(openapi).toContain(`operationId: ${id}`);
      // The host maps them into operator automation without a file.
      const automation = JSON.parse(
        readFileSync(
          join(root, "plugins/room-sign/automation.gen.json"),
          "utf8",
        ),
      );
      expect(automation.operations).toHaveLength(5);
    });

    it("scaffolds a plugin without instance kinds that still conforms", async () => {
      const created = scaffold(root, {
        id: "usage_report",
        category: "Automation",
        maintainer: "@gbyo",
        api: false,
        pluginApi: 3,
        noInstances: true,
      });
      expect(created.some((path) => path.includes("/studio/"))).toBe(false);
      const manifest = manifestOf("usage-report");
      expect(manifest.apiVersion).toBe(3);
      expect(manifest.instances).toEqual([]);
      // One organization setting gives Studio a generated landing page.
      expect(manifest.settings.organization).toHaveLength(1);
      // A scaffold never grants a read service on its own.
      expect(manifest.services).toEqual([]);
      const source = readFileSync(
        join(root, "plugins/usage-report/plugin.go"),
        "utf8",
      );
      expect(source).not.toContain("ValidateInstance");
      await generateInto(root);
      expect(await problems(root)).toEqual([]);
      // No kinds, so no generated automation operations.
      expect(
        existsSync(join(root, "plugins/usage-report/automation.gen.json")),
      ).toBe(false);
    });

    it("scaffolds a Server-only Plugin Manifest API 3 plugin without a Studio route or setting", async () => {
      scaffold(root, {
        id: "usage_report",
        category: "Automation",
        maintainer: "@gbyo",
        api: false,
        pluginApi: 3,
        noInstances: true,
        studio: false,
      });
      const manifest = manifestOf("usage-report");
      expect(manifest.studio).toBeUndefined();
      expect(manifest.settings).toBeUndefined();
      // Nothing to route, so no API member either.
      expect(manifest.api).toBeUndefined();
      expect(manifest.instances).toEqual([]);
      await generateInto(root);
      expect(await problems(root)).toEqual([]);
    });

    it("refuses --no-studio with instances on Plugin Manifest API 3", () => {
      expect(() =>
        scaffold(root, {
          id: "usage_report",
          category: "Automation",
          maintainer: "@gbyo",
          api: false,
          pluginApi: 3,
          studio: false,
        }),
      ).toThrow(/--no-instances/);
    });

    it("refuses --no-instances outside Plugin Manifest API 3 or with a Player contribution", () => {
      expect(() =>
        scaffold(root, {
          pluginApi: 2,
          id: "usage_report",
          category: "Automation",
          maintainer: "@gbyo",
          api: false,
          noInstances: true,
        }),
      ).toThrow(/--plugin-api 3/);
      expect(() =>
        scaffold(root, {
          id: "usage_report",
          category: "Automation",
          maintainer: "@gbyo",
          api: false,
          pluginApi: 3,
          noInstances: true,
          player: { required: ["player.clock@1"] },
        }),
      ).toThrow(/projects instances/);
    });

    it("refuses a plugin that opens its own network connection", async () => {
      scaffold(root, {
        id: "room_sign",
        category: "Display",
        maintainer: "@gbyo",
        api: false,
        pluginApi: 3,
      });
      await generateInto(root);
      const source = join(root, "plugins/room-sign/plugin.go");
      // Comments and strings that name a client are not uses of one.
      writeFileSync(
        source,
        readFileSync(source, "utf8") +
          '\n// A plugin never calls http.Get here.\nvar note = "net.Dial is not used"\n',
      );
      expect(await problems(root)).toEqual([]);
      writeFileSync(
        source,
        readFileSync(source, "utf8") +
          '\nfunc fetch() { _, _ = http.Get("https://example.com") }\n',
      );
      expect((await problems(root)).join("\n")).toContain(
        "does not open its own network connections",
      );
    });

    it("does not apply the network rule to Plugin API v2 plugins", async () => {
      scaffold(root, {
        pluginApi: 2,
        id: "legacy_poller",
        category: "Automation",
        maintainer: "@gbyo",
        api: false,
        studio: false,
      });
      writeFileSync(
        join(root, "plugins/legacy-poller/extra.go"),
        'package legacypoller\n\nimport "net/http"\n\nfunc fetch() { _, _ = http.Get("https://example.com") }\n',
      );
      await generateInto(root);
      expect((await problems(root)).join("\n")).not.toContain(
        "own network connections",
      );
    });
  });

  describe("Plugin API v2", () => {
    const manifestOf = (dir: string) =>
      JSON.parse(
        readFileSync(
          join(root, "plugins", dir, "tilecast.plugin.json"),
          "utf8",
        ),
      ) as Record<string, unknown>;

    it("scaffolds a Server-only plugin with no Studio or Player files", async () => {
      const created = scaffold(root, {
        pluginApi: 2,
        id: "mqtt_bridge",
        category: "Automation",
        maintainer: "@gbyo",
        api: true,
        studio: false,
      });
      expect(created.some((path) => path.includes("/studio/"))).toBe(false);
      expect(created.some((path) => path.includes("/runtime/"))).toBe(false);
      const manifest = manifestOf("mqtt-bridge");
      expect(manifest.apiVersion).toBe(2);
      expect(manifest).not.toHaveProperty("player");
      expect(manifest).not.toHaveProperty("studio");
      await generateInto(root);
      expect(await problems(root)).toEqual([]);
    });

    it("scaffolds a Player plugin that requests only the services it names", async () => {
      const created = scaffold(root, {
        pluginApi: 2,
        id: "service_notices",
        category: "Display",
        maintainer: "@gbyo",
        api: false,
        player: {
          required: ["player.clock@1", "player.surface@1"],
          optional: ["player.presentation.observe@1"],
          surfaces: [
            {
              id: "ticker",
              slots: ["strip.top", "strip.bottom"],
              tier: "scheduled",
            },
          ],
        },
      });
      expect(created).toContain("plugins/service-notices/runtime/index.ts");
      const runtime = readFileSync(
        join(root, "plugins/service-notices/runtime/index.ts"),
        "utf8",
      );
      expect(runtime).toContain("definePlayerPlugin");
      expect(runtime).toContain(
        'required: ["player.clock@1", "player.surface@1"]',
      );
      expect(runtime).toContain('.open(\n      "ticker"');
      const goSource = readFileSync(
        join(root, "plugins/service-notices/plugin.go"),
        "utf8",
      );
      expect(goSource).toContain("ProjectPlayerState");
      expect(manifestOf("service-notices").player).toMatchObject({
        state: [{ type: "service_notices", version: 1 }],
        runtime: {
          services: {
            required: ["player.clock@1", "player.surface@1"],
            optional: ["player.presentation.observe@1"],
          },
          surfaces: [{ id: "ticker", tier: "scheduled" }],
        },
      });
      await generateInto(root);
      expect(await problems(root)).toEqual([]);

      rmSync(join(root, "plugins/service-notices/runtime/index.ts"));
      expect(await problems(root)).toContain(
        "player.runtime.entrypoint ./runtime/index.ts does not exist",
      );
    });

    it("refuses a scaffold whose surfaces lack the surface service", () => {
      expect(() =>
        scaffold(root, {
          pluginApi: 2,
          id: "bad_notices",
          category: "Display",
          maintainer: "@gbyo",
          api: false,
          player: {
            required: ["player.clock@1"],
            surfaces: [{ id: "bar", slots: ["strip.top"], tier: "ambient" }],
          },
        }),
      ).toThrow(/without requesting player.surface/);
    });

    it("matches native contributions to crates in both directions", async () => {
      scaffold(root, {
        pluginApi: 2,
        id: "cast_receiver",
        category: "Hardware",
        maintainer: "@gbyo",
        api: false,
        player: { required: [] },
      });
      editManifest(root, "cast-receiver", (manifest) => {
        (manifest.player as Record<string, unknown>).native = [
          { id: "receiver", services: {} },
        ];
      });
      await generateInto(root);
      expect((await problems(root)).join("\n")).toMatch(
        /native contribution receiver needs a crate at native\/receiver\/Cargo.toml/,
      );

      const crate = join(root, "plugins/cast-receiver/native/receiver");
      mkdirSync(crate, { recursive: true });
      writeFileSync(
        join(crate, "Cargo.toml"),
        '[package]\nname = "cast-receiver-native"\n\n[dependencies]\nplayer-core.workspace = true\nedge-state.workspace = true\n',
      );
      mkdirSync(join(crate, "src"));
      writeFileSync(join(crate, "src/lib.rs"), "pub fn contribution() {}\n");
      mkdirSync(join(root, "plugins/cast-receiver/native/stray"));
      const found = await problems(root);
      expect(found.join("\n")).toMatch(
        /native contribution receiver must export pub fn contribution\(\) -> Box<dyn NativePluginContribution>/,
      );
      expect(found.join("\n")).toMatch(/depends on edge-state/);
      expect(found).toContain(
        "native/stray exists but player.native does not declare it",
      );
      expect(found.join("\n")).not.toMatch(/depends on player-core/);
    });

    describe("native contribution registry", () => {
      const entry =
        "pub fn contribution() -> Box<dyn NativePluginContribution> {\n    todo!()\n}\n";

      function addNative(plugin: string, dir: string, ids: string[]) {
        editManifest(root, dir, (manifest) => {
          (manifest.player as Record<string, unknown>).native = ids.map(
            (id) => ({ id, services: {} }),
          );
        });
        for (const id of ids) {
          const crate = join(root, "plugins", dir, "native", id);
          mkdirSync(join(crate, "src"), { recursive: true });
          writeFileSync(
            join(crate, "Cargo.toml"),
            `[package]\nname = "${plugin}-${id}"\n\n[dependencies]\nplayer-core.workspace = true\n`,
          );
          writeFileSync(join(crate, "src/lib.rs"), entry);
        }
      }

      function twoPlugins() {
        for (const id of ["zeta_input", "alpha_input"]) {
          scaffold(root, {
            pluginApi: 2,
            id,
            category: "Hardware",
            maintainer: "@gbyo",
            api: false,
            player: { required: [] },
          });
        }
        addNative("zeta-input", "zeta-input", ["sensor"]);
        addNative("alpha-input", "alpha-input", ["pad", "button"]);
      }

      it("is empty when no plugin has a native contribution", async () => {
        await generateInto(root);
        const lib = readFileSync(
          join(root, "packages/plugin-native-registry/src/lib.rs"),
          "utf8",
        );
        expect(lib).toContain("    Vec::new()");
        expect(lib).not.toContain("::contribution()");
      });

      it("links every declared crate in plugin and contribution order", async () => {
        twoPlugins();
        await generateInto(root);
        const cargo = readFileSync(
          join(root, "packages/plugin-native-registry/Cargo.toml"),
          "utf8",
        );
        const lib = readFileSync(
          join(root, "packages/plugin-native-registry/src/lib.rs"),
          "utf8",
        );
        expect(cargo).toContain(
          'alpha-input-button = { path = "../../plugins/alpha-input/native/button" }',
        );
        expect(cargo).toContain(
          'zeta-input-sensor = { path = "../../plugins/zeta-input/native/sensor" }',
        );
        const order = [
          "alpha_input_button::contribution()",
          "alpha_input_pad::contribution()",
          "zeta_input_sensor::contribution()",
        ].map((call) => lib.indexOf(call));
        expect(order.every((index) => index > 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        // The generated list is data: it names crates, never a rule about them.
        expect(lib).not.toMatch(/match |if |cfg\(/);
        expect(await problems(root)).toEqual([]);
      });

      it("is reproducible and reports drift", async () => {
        twoPlugins();
        await generateInto(root);
        const first = (await generate(discover(root))).files;
        await generateInto(root);
        const second = (await generate(discover(root))).files;
        expect([...second]).toEqual([...first]);

        const lib = join(root, "packages/plugin-native-registry/src/lib.rs");
        writeFileSync(lib, readFileSync(lib, "utf8") + "// edited\n");
        const stale = (await check(discover(root))).filter((problem) =>
          problem.file?.includes("plugin-native-registry"),
        );
        expect(stale.map((problem) => problem.message)).toContain(
          "generated file is stale; run npm run plugins:generate",
        );
      });

      it("drops a contribution when its manifest entry is removed", async () => {
        twoPlugins();
        editManifest(root, "alpha-input", (manifest) => {
          (manifest.player as Record<string, unknown>).native = [];
        });
        const { files } = await generate(discover(root));
        const lib = files.get("packages/plugin-native-registry/src/lib.rs")!;
        expect(lib).not.toContain("alpha_input");
        expect(lib).toContain("zeta_input_sensor::contribution()");
      });
    });

    it("shares one Player entry type namespace across plugins", async () => {
      scaffold(root, {
        id: "transit_alerts",
        category: "Display",
        maintainer: "@gbyo",
        api: false,
        player: { required: ["player.clock@1"] },
      });
      editManifest(root, "transit-alerts", (manifest) => {
        (manifest.player as { v1ManifestTypes?: string[] }).v1ManifestTypes = [
          "shared_type",
        ];
      });
      scaffold(root, {
        id: "shared_type",
        category: "Display",
        maintainer: "@gbyo",
        api: false,
        player: { required: ["player.clock@1"] },
      });
      await generateInto(root);
      expect((await problems(root)).join("\n")).toMatch(
        /Player entry type shared_type is also owned by (transit_alerts|shared_type)/,
      );
    });
  });
});
