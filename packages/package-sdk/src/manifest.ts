/**
 * The Tilecast package manifest (`tilecast.package.json`).
 *
 * A package is a distribution container, not a fourth extension API: it
 * carries distribution, version, provenance, and contribution metadata for
 * Widgets, declarative Data Sources, and isolated external runtime behavior.
 * The contribution contracts themselves
 * (`tilecast.widget.json`, `tilecast.datasource.json`,
 * `tilecast.plugin.json`) are unchanged.
 *
 * This Zod schema is the source of the portable JSON Schema in
 * `schema/tilecast-package.schema.json` (Draft 2020-12), written by
 * `npm run generate`. The Go SDK parses the same file with its own
 * validator; the fixtures in `testdata/manifests/` keep the two in
 * agreement.
 *
 * A manifest is data. Version 1 declares no capabilities, no source, and
 * no code to download: contribution paths point inside the package, and
 * the host decides what an extension class may do. Version 2 adds an
 * optional server runtime module and the bounded capabilities it
 * requests; version 3 keeps those capabilities and adds bounded Tilecast
 * service grants. Version 4 adds one bounded realtime job. Version 5 adds
 * host-owned organization settings and host-owned outbound connections.
 * Version 6 adds feeds, the datasets a package publishes as Data Sources. The
 * declarations are requests, never grants — the host decides what is
 * supported and permitted, and installation review shows every requested
 * capability before anything is installed.
 */
import { configFieldsSchema } from "@tilecast/config-schema";
import { z } from "zod";
import { feedProblems, feedSchema, MAX_FEEDS } from "./feeds.ts";
import { migrationProblems, migrationsSchema } from "./migrations.ts";

/** The latest Tilecast package manifest version this SDK implements. */
export const PACKAGE_API_VERSION = 6;

/** Package manifest versions this release can load. */
export const SUPPORTED_PACKAGE_API_VERSIONS = [1, 2, 3, 4, 5, 6] as const;

/** The most organization settings fields of one package (version 5). */
export const MAX_SETTINGS_FIELDS = 64;
/** The most connection declarations of one package (version 5). */
export const MAX_CONNECTIONS = 8;
/** The most hosts of one connection declaration. */
export const MAX_CONNECTION_HOSTS = 8;
/** Response bounds of one connection, in bytes. */
export const MIN_CONNECTION_RESPONSE_BYTES = 1024;
export const MAX_CONNECTION_RESPONSE_BYTES = 1048576;
/** The time bound of one connection request, in seconds. */
export const MAX_CONNECTION_TIMEOUT_SECONDS = 10;
/**
 * The methods a connection may declare. A package reads from a provider; a
 * write waits for a consumer and a contract review.
 */
export const CONNECTION_METHODS = ["GET", "HEAD"] as const;

/** Maximum Tilecast service grants one package may request. */
export const MAX_SERVICE_GRANTS = 16;

/** Maximum requested service capability version. */
export const MAX_SERVICE_VERSION = 99;

/**
 * A qualified package identity: at least two dot-separated segments of
 * lowercase ASCII letters, digits, and hyphens. The `tilecast` namespace is
 * reserved for release-owned contributions and is rejected separately.
 */
export const packageIdPattern =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** A publisher handle: one namespace segment. */
export const publisherIdPattern = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Strict SemVer: X.Y.Z with optional prerelease and build metadata. */
export const semverPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/**
 * One Tilecast compatibility clause: a comparator and a 1-to-3-component
 * numeric version, for example `>=1.2.0`. Clauses join with single spaces
 * and all must hold. No OR, ranges, or wildcards: the grammar stays small
 * enough to evaluate identically in every language.
 */
export const tilecastRangePattern =
  /^(?:>=|<=|>|<|=)?\d{1,5}(?:\.\d{1,5}){0,2}(?: (?:>=|<=|>|<|=)?\d{1,5}(?:\.\d{1,5}){0,2})*$/;

/**
 * An OCI distribution reference without tag or digest: the registry and
 * repository the installer resolves to an immutable digest at install time.
 * Lowercase only; a port may appear in the first segment only.
 */
export const ociReferencePattern =
  /^[a-z0-9][a-z0-9._-]*(:[0-9]{1,5})?(\/[a-z0-9_][a-z0-9._-]{0,63})+$/;

/** An https URL with a host and path, such as a repository address. */
const httpsUrl = (description: string) =>
  z
    .string()
    .max(200)
    .regex(/^https:\/\/[^/\s]+\/[^/\s].{0,180}$/, description);

const text = (max: number) => z.string().min(1).max(max);

/**
 * A path inside the package directory, written `./relative/path`. Every
 * segment starts with a letter, digit, underscore, or hyphen, so `..`, `.`,
 * and empty segments cannot appear and the path cannot leave the package.
 */
const packagePath = z
  .string()
  .regex(
    /^\.(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/,
    "must be a ./relative path inside the package directory",
  );

export const contributionTypes = ["plugin", "widget", "dataSource"] as const;

const contributionSchema = z.strictObject({
  type: z
    .enum(contributionTypes)
    .describe("Which existing extension contract the nested manifest uses."),
  path: packagePath.describe(
    "Directory inside the package holding the contribution manifest.",
  ),
});

/**
 * A `./relative/file.wasm` module inside the package directory. The
 * extension is part of the contract: only WebAssembly modules load.
 */
const wasmModulePath = packagePath
  .refine((path) => path.endsWith(".wasm"), "must name a .wasm module file")
  .describe("Package-relative WebAssembly module for server behavior.");

/**
 * A `./relative/page.html` entry inside the package directory. The frame
 * serves the entry plus its directory's web assets, nothing else.
 */
const studioEntryPath = packagePath
  .refine((path) => path.endsWith(".html"), "must name an .html entry page")
  .describe("Package-relative entry page for the sandboxed Studio UI.");

/**
 * A lowercase DNS hostname without port or scheme. No wildcards, no IP
 * literals: every approved origin is explicit. The Go validator enforces
 * the same pattern plus the numeric-address rejection below.
 */
export const capabilityHostPattern =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

const capabilityHost = z
  .string()
  .regex(capabilityHostPattern, "must be a lowercase DNS hostname")
  .refine((host) => !/^[0-9.]+$/.test(host), "must not be an IP literal")
  .describe("Approved outbound HTTPS origin.");

/** A background job identity: one dotless segment, like a nested ID. */
const capabilityJobId = z
  .string()
  .regex(
    /^[a-z][a-z0-9_-]{0,79}$/,
    "must be a lowercase job identity such as refresh",
  );

const backgroundJobSchema = z.strictObject({
  id: capabilityJobId.describe("Stable job identity within the package."),
  intervalMinutes: z
    .number()
    .int()
    .min(5)
    .max(1440)
    .describe("How often the host runs the job, in minutes."),
});

/**
 * A Tilecast service capability identity: dotted lowercase segments such as
 * `screens.read` or `managed-presentations.manage`. The manifest checks
 * only the shape and bounds; the server registry decides which identities
 * and versions exist at install/review time.
 */
export const serviceCapabilityIdPattern =
  /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

const serviceGrantSchema = z
  .strictObject({
    id: z
      .string()
      .max(64)
      .regex(
        serviceCapabilityIdPattern,
        "must be a dotted service identity such as screens.read",
      )
      .describe("Stable Tilecast service capability identity."),
    version: z
      .number()
      .int()
      .min(1)
      .max(MAX_SERVICE_VERSION)
      .describe("Requested service capability version."),
  })
  .describe("One requested Tilecast service grant.");

const networkCapabilitySchema = z
  .strictObject({
    hosts: z
      .array(capabilityHost)
      .min(1)
      .max(8)
      .describe("Approved outbound HTTPS origins."),
  })
  .describe("Approved outbound network access.");

const backgroundCapabilitySchema = z
  .strictObject({
    jobs: z
      .array(backgroundJobSchema)
      .min(1)
      .max(4)
      .describe("Package-owned background jobs the host runs."),
  })
  .describe("Package-owned background behavior.");

const studioUICapabilitySchema = z
  .strictObject({
    entry: studioEntryPath,
  })
  .describe("Sandboxed Studio UI entry.");

/** A connection identity, the same pattern as a Plugin Manifest API 3 one. */
export const connectionIdPattern = /^[a-z][a-z0-9_]{0,39}$/;

const connectionSchema = z
  .strictObject({
    id: z
      .string()
      .regex(connectionIdPattern, "must be a lowercase identity such as github")
      .describe("Stable connection identity within the package."),
    title: text(80).describe("What the connection reaches, for operators."),
    description: text(280).optional(),
    hosts: z
      .array(
        capabilityHost.refine(
          (host) => host !== "localhost" && !host.endsWith(".localhost"),
          "must be a public lowercase DNS hostname",
        ),
      )
      .min(1)
      .max(MAX_CONNECTION_HOSTS)
      .describe("HTTPS hosts on the default port that the connection reaches."),
    methods: z
      .array(z.enum(CONNECTION_METHODS))
      .min(1)
      .max(CONNECTION_METHODS.length)
      .describe("HTTP methods the connection sends."),
    maxResponseBytes: z
      .number()
      .int()
      .min(MIN_CONNECTION_RESPONSE_BYTES)
      .max(MAX_CONNECTION_RESPONSE_BYTES)
      .optional()
      .describe("Response body bound. The default is 1 MiB."),
    timeoutSeconds: z
      .number()
      .int()
      .min(1)
      .max(MAX_CONNECTION_TIMEOUT_SECONDS)
      .optional()
      .describe("Time bound of one request. The default is 10 seconds."),
  })
  .describe(
    "One host-owned outbound connection. The host sends each request and adds secret headers; the guest never reads a secret.",
  );

const settingsSchema = z
  .strictObject({
    organization: configFieldsSchema("package")
      .min(1)
      .max(MAX_SETTINGS_FIELDS)
      .describe(
        "Organization settings fields in the package profile of the configuration schema.",
      ),
  })
  .describe("Host-owned organization settings (version 5).");

const capabilitiesSchema = z
  .strictObject({
    network: networkCapabilitySchema.optional(),
    background: backgroundCapabilitySchema.optional(),
    realtime: z
      .strictObject({
        jobs: z
          .array(
            z.strictObject({
              id: capabilityJobId,
              intervalSeconds: z.number().int().min(5).max(60),
            }),
          )
          .length(1),
      })
      .optional()
      .describe("One high-frequency background job (version 4 only)."),
    storage: z
      .literal(true)
      .optional()
      .describe("Request plugin-owned key/value storage."),
    studioUI: studioUICapabilitySchema.optional(),
    services: z
      .array(serviceGrantSchema)
      .min(1)
      .max(MAX_SERVICE_GRANTS)
      .optional()
      .describe(
        "Requested versioned Tilecast service grants (version 3 and later).",
      ),
    connections: z
      .array(connectionSchema)
      .max(MAX_CONNECTIONS)
      .optional()
      .describe("Host-owned outbound connections (version 5)."),
  })
  .describe("Bounded capabilities the package requests.");

const runtimeSchema = z
  .strictObject({
    module: wasmModulePath,
  })
  .describe("External server behavior module.");

export const packageManifestSchema = z
  .strictObject({
    apiVersion: z
      .union([
        z.literal(1),
        z.literal(2),
        z.literal(3),
        z.literal(4),
        z.literal(5),
        z.literal(6),
      ])
      .describe(
        "Package manifest version. Version 2 and later declare runtime and capabilities; version 3 adds service grants, version 4 a realtime job, version 5 settings and connections, and version 6 feeds.",
      ),
    packageId: z
      .string()
      .max(128)
      .regex(
        packageIdPattern,
        "must be a qualified identity such as acme.athletics",
      )
      .describe(
        "Stable qualified package identity. Registry location is not identity.",
      ),
    packageVersion: z
      .string()
      .max(64)
      .regex(semverPattern, "must be SemVer such as 2.4.1")
      .describe(
        "Release version of this package. Independent of contribution versions.",
      ),
    name: text(80).describe("Human-readable package name."),
    description: text(500).describe("What the package adds."),
    publisher: z
      .strictObject({
        id: z
          .string()
          .regex(publisherIdPattern, "must be one namespace segment")
          .describe("Publisher namespace. The package ID starts with it."),
        name: text(80).describe("Human-readable publisher name."),
      })
      .describe("Who publishes this package."),
    repository: httpsUrl("must be an https URL with a host and path").describe(
      "Public source repository of the package.",
    ),
    license: text(32).describe("SPDX license identifier such as MIT."),
    tilecast: z
      .strictObject({
        version: z
          .string()
          .max(128)
          .regex(
            tilecastRangePattern,
            "must be space-separated clauses such as >=1.2.0 <2.0.0",
          )
          .describe("Tilecast versions this package supports."),
      })
      .describe("Compatibility of this package."),
    distribution: z
      .strictObject({
        oci: z
          .string()
          .max(255)
          .regex(
            ociReferencePattern,
            "must be an OCI registry/repository without tag or digest",
          )
          .describe("OCI artifact the installer resolves to a digest."),
      })
      .describe("Where the installer fetches package bytes."),
    contributions: z
      .array(contributionSchema)
      .max(64)
      .describe(
        "Extension contributions bundled in this package: 1 to 64, or none in a version 6 package that declares feeds.",
      ),
    documentation: httpsUrl("must be an https URL with a host and path")
      .optional()
      .describe("Documentation page for the package."),
    issues: httpsUrl("must be an https URL with a host and path")
      .optional()
      .describe("Issue tracker for the package."),
    runtime: runtimeSchema
      .optional()
      .describe("External server behavior module (versions 2 and 3)."),
    capabilities: capabilitiesSchema
      .optional()
      .describe(
        "Bounded capabilities the package requests (version 2 and later; services require version 3, realtime version 4, and connections version 5).",
      ),
    settings: settingsSchema.optional(),
    feeds: z
      .array(feedSchema)
      .min(1)
      .max(MAX_FEEDS)
      .optional()
      .describe(
        "Datasets the package publishes with feeds.publish@1 (version 6).",
      ),
    migrations: migrationsSchema(tilecastRangePattern).optional(),
  })
  .describe("Tilecast package manifest (tilecast.package.json).")
  .superRefine((manifest, context) => {
    if (
      manifest.contributions.length === 0 &&
      !(manifest.apiVersion >= 6 && (manifest.feeds?.length ?? 0) > 0)
    ) {
      context.addIssue({
        code: "custom",
        path: ["contributions"],
        message:
          "contributions must hold 1 to 64 entries, or none in a version 6 package that declares feeds",
      });
    }
    if (
      manifest.apiVersion === 1 &&
      (manifest.runtime ?? manifest.capabilities)
    ) {
      context.addIssue({
        code: "custom",
        path: ["apiVersion"],
        message: "runtime and capabilities require apiVersion 2",
      });
    }
    if (
      manifest.capabilities?.services !== undefined &&
      manifest.apiVersion < 3
    ) {
      context.addIssue({
        code: "custom",
        path: ["capabilities", "services"],
        message: "service grants require apiVersion 3 or later",
      });
    }
    if (manifest.settings !== undefined) {
      if (manifest.apiVersion < 5) {
        context.addIssue({
          code: "custom",
          path: ["settings"],
          message: "settings require apiVersion 5",
        });
      }
      if (!manifest.runtime) {
        context.addIssue({
          code: "custom",
          path: ["settings"],
          message: "settings require a runtime module",
        });
      }
      const declared = new Set(
        (manifest.capabilities?.connections ?? []).map(
          (connection) => connection.id,
        ),
      );
      manifest.settings.organization.forEach((field, index) => {
        for (const id of field.connections ?? []) {
          if (!declared.has(id)) {
            context.addIssue({
              code: "custom",
              path: ["settings", "organization", index, "connections"],
              message: `settings field "${field.key}" names connection "${id}", which the package does not declare`,
            });
          }
        }
      });
    }
    for (const problem of feedProblems(manifest)) {
      context.addIssue({ code: "custom", ...problem });
    }
    for (const problem of migrationProblems(manifest)) {
      context.addIssue({ code: "custom", ...problem });
    }
    const connections = manifest.capabilities?.connections;
    if (connections !== undefined) {
      if (manifest.apiVersion < 5) {
        context.addIssue({
          code: "custom",
          path: ["capabilities", "connections"],
          message: "connections require apiVersion 5",
        });
      }
      const fetch = (manifest.capabilities?.services ?? []).some(
        (grant) => grant.id === "http.fetch",
      );
      if (connections.length > 0 && !fetch) {
        context.addIssue({
          code: "custom",
          path: ["capabilities", "connections"],
          message: "connections require the http.fetch service grant",
        });
      }
      const ids = new Set<string>();
      connections.forEach((connection, index) => {
        if (ids.has(connection.id)) {
          context.addIssue({
            code: "custom",
            path: ["capabilities", "connections", index, "id"],
            message: "connection ids must be unique",
          });
        }
        ids.add(connection.id);
        const unique = (values: readonly string[], what: string) => {
          if (new Set(values).size !== values.length) {
            context.addIssue({
              code: "custom",
              path: ["capabilities", "connections", index, what],
              message: `connection "${connection.id}" ${what} must be unique`,
            });
          }
        };
        unique(connection.hosts, "hosts");
        unique(connection.methods, "methods");
      });
    }
    if (
      (manifest.capabilities?.services ?? []).some(
        (grant) => grant.id === "http.fetch",
      ) &&
      (connections ?? []).length === 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["capabilities", "services"],
        message:
          "the http.fetch service grant requires at least one connection",
      });
    }
    const executable = manifest.capabilities
      ? (manifest.capabilities.network ??
        manifest.capabilities.background ??
        manifest.capabilities.realtime ??
        manifest.capabilities.storage ??
        manifest.capabilities.services ??
        manifest.capabilities.connections)
      : undefined;
    if (executable !== undefined && !manifest.runtime) {
      context.addIssue({
        code: "custom",
        path: ["capabilities"],
        message:
          "network, background, storage, service, and connection capabilities require a runtime module",
      });
    }
    const capabilities = manifest.capabilities;
    if (
      capabilities &&
      capabilities.network === undefined &&
      capabilities.background === undefined &&
      capabilities.realtime === undefined &&
      capabilities.storage === undefined &&
      capabilities.studioUI === undefined &&
      capabilities.services === undefined &&
      capabilities.connections === undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["capabilities"],
        message: "capabilities must declare at least one capability",
      });
    }
    if (manifest.packageId.split(".")[0] === "tilecast") {
      context.addIssue({
        code: "custom",
        path: ["packageId"],
        message: "the tilecast namespace is reserved for the release",
      });
    }
    if (
      manifest.packageId !== manifest.publisher.id &&
      !manifest.packageId.startsWith(`${manifest.publisher.id}.`)
    ) {
      context.addIssue({
        code: "custom",
        path: ["packageId"],
        message: "must start with the publisher namespace",
      });
    }
    const seen = new Set<string>();
    manifest.contributions.forEach((contribution, index) => {
      const key = contribution.path;
      if (seen.has(key)) {
        context.addIssue({
          code: "custom",
          path: ["contributions", index, "path"],
          message: "contribution paths must be unique",
        });
      }
      seen.add(key);
    });
    const hosts = manifest.capabilities?.network?.hosts ?? [];
    const seenHosts = new Set<string>();
    hosts.forEach((host, index) => {
      if (seenHosts.has(host)) {
        context.addIssue({
          code: "custom",
          path: ["capabilities", "network", "hosts", index],
          message: "capability hosts must be unique",
        });
      }
      seenHosts.add(host);
    });
    const jobs = manifest.capabilities?.background?.jobs ?? [];
    const seenJobs = new Set<string>();
    jobs.forEach((job, index) => {
      if (seenJobs.has(job.id)) {
        context.addIssue({
          code: "custom",
          path: ["capabilities", "background", "jobs", index, "id"],
          message: "background job ids must be unique",
        });
      }
      seenJobs.add(job.id);
    });
    const services = manifest.capabilities?.services ?? [];
    const realtime = manifest.capabilities?.realtime;
    if (realtime && manifest.apiVersion < 4) {
      context.addIssue({
        code: "custom",
        path: ["capabilities", "realtime"],
        message: "realtime jobs require apiVersion 4 or later",
      });
    }
    for (const [index, job] of (realtime?.jobs ?? []).entries()) {
      if (seenJobs.has(job.id)) {
        context.addIssue({
          code: "custom",
          path: ["capabilities", "realtime", "jobs", index, "id"],
          message: "job ids must be unique across job classes",
        });
      }
    }
    const seenServices = new Set<string>();
    services.forEach((service, index) => {
      const key = `${service.id}@${service.version}`;
      if (seenServices.has(key)) {
        context.addIssue({
          code: "custom",
          path: ["capabilities", "services", index],
          message: "service grants must be unique",
        });
      }
      seenServices.add(key);
    });
  });

export type PackageManifestInput = z.input<typeof packageManifestSchema>;
export type PackageManifest = z.output<typeof packageManifestSchema>;

export function parsePackageManifest(value: unknown): PackageManifest {
  return packageManifestSchema.parse(value);
}

/** The portable Draft 2020-12 JSON Schema generated from the Zod schema. */
export function packageManifestJSONSchema(): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://github.com/gbyo/tilecast/packages/package-sdk/schema/tilecast-package.schema.json",
    ...z.toJSONSchema(packageManifestSchema, {
      target: "draft-2020-12",
      io: "input",
    }),
  };
}

/** True when the contribution ID equals the package ID or lives beneath it. */
export function isPackageNamespace(
  contributionId: string,
  packageId: string,
): boolean {
  return (
    contributionId === packageId || contributionId.startsWith(`${packageId}.`)
  );
}

type TilecastVersion = readonly [number, number, number];

function parseTilecastVersion(value: string): TilecastVersion | null {
  const match = /^(\d{1,5})(?:\.(\d{1,5}))?(?:\.(\d{1,5}))?$/.exec(
    value.trim(),
  );
  if (!match) return null;
  return [
    Number(match[1]),
    Number(match[2] ?? 0),
    Number(match[3] ?? 0),
  ] as const;
}

function compareVersions(
  left: TilecastVersion,
  right: TilecastVersion,
): number {
  for (let index = 0; index < 3; index++) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (a !== b) return a < b ? -1 : 1;
  }
  return 0;
}

/**
 * Whether a Tilecast version satisfies a manifest compatibility range. Every
 * space-separated clause must hold. Unknown input fails closed.
 */
export function satisfiesTilecastRange(
  range: string,
  version: string,
): boolean {
  // A Beta release satisfies the ranges its core satisfies; any other
  // suffix, such as a development build's "-dev", stays unparseable.
  const current = parseTilecastVersion(
    version.trim().replace(/-beta\.[1-9][0-9]?$/, ""),
  );
  if (!current) return false;
  const clauses = range.trim().split(/\s+/);
  if (clauses.length === 0 || clauses.some((clause) => clause === "")) {
    return false;
  }
  return clauses.every((clause) => {
    const match = /^(>=|<=|>|<|=)?(\d{1,5}(?:\.\d{1,5}){0,2})$/.exec(clause);
    if (!match?.[2]) return false;
    const wanted = parseTilecastVersion(match[2]);
    if (!wanted) return false;
    const order = compareVersions(current, wanted);
    switch (match[1] ?? "=") {
      case ">":
        return order > 0;
      case ">=":
        return order >= 0;
      case "<":
        return order < 0;
      case "<=":
        return order <= 0;
      default:
        return order === 0;
    }
  });
}
