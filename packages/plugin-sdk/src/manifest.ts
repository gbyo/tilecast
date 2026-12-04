/**
 * The Tilecast plugin manifest (`tilecast.plugin.json`): Plugin API v2 and
 * Plugin Manifest API 3.
 *
 * Plugin API v1 is retired: a v1 manifest is refused with a message that names
 * the replacement. Plugin API v2 describes a plugin by independent
 * contributions: Server, Studio, and an optional `player` contribution
 * whose Shared Runtime and native parts request versioned Player services.
 * A surface is one of those services, not what defines a plugin. Plugin
 * Manifest API 3 keeps the v2 Player contribution and adds host-owned
 * settings and instance kinds described with `@tilecast/config-schema`, the
 * Server services the plugin's typed Go client calls, and host-owned
 * outbound connections.
 *
 * This Zod schema is the source of the portable JSON Schema in
 * `schema/tilecast-plugin.schema.json` (Draft 2020-12). The Go SDK parses the
 * same file with its own validator; the fixtures in `testdata/manifests/`
 * keep the two in agreement.
 *
 * A manifest is data. It never names code to download: every entry point is a
 * path inside the plugin's own directory, compiled into the Tilecast release.
 */
import { z } from "zod";
import {
  configFieldSchema,
  configSchemaProblems,
  type ConfigField,
} from "@tilecast/config-schema";
import serverServices from "../server-services.json" with { type: "json" };
import {
  connectionProblems,
  parseCanonicalOrigin,
  MAX_OAUTH_ENDPOINT_LENGTH,
  MAX_OAUTH_PARAMETER_VALUE,
  MAX_OAUTH_PARAMETERS,
  MAX_OAUTH_SCOPE_LENGTH,
  MAX_OAUTH_SCOPES,
  MAX_CONNECTION_ORIGINS,
  MAX_CONNECTIONS,
  MAX_MAX_RESPONSE_BYTES,
  MAX_ORIGIN_LENGTH,
  MAX_TIMEOUT_SECONDS,
  MIN_MAX_RESPONSE_BYTES,
  OPERATOR_ORIGIN,
} from "./connections.ts";
import {
  FEED_CONTROLS,
  feedIdPattern,
  feedProblems,
  MAX_FEED_FIELDS,
  MAX_FEED_REFRESH_SECONDS,
  MAX_FEEDS,
  MIN_FEED_REFRESH_SECONDS,
  OVERRIDE_POLICIES,
} from "./feeds.ts";
import {
  CORE_EVENTS,
  eventProblems,
  pluginEventPattern,
  MAX_EVENT_FIELDS,
  MAX_EVENT_SUBSCRIPTIONS,
  MAX_EVENT_VERSION,
  MAX_PUBLISHED_EVENTS,
  serverEventNamePattern,
} from "./events.ts";
import {
  CONTENT_KINDS,
  MAX_CONTENT_CHECKS,
  MAX_NOTIFICATION_CHANNELS,
  providerIdPattern,
  providerProblems,
} from "./providers.ts";
import {
  HANDSHAKE_TYPES,
  MAX_FETCH_BACK_PATTERN_LENGTH,
  MAX_WEBHOOK_HEADERS,
  MAX_WEBHOOK_POINTER_LENGTH,
  MAX_WEBHOOKS,
  SIGNATURE_ENCODINGS,
  SIGNATURE_FORMATS,
  SIGNATURE_SCHEMES,
  SIGNED_PAYLOADS,
  WEBHOOK_AUTHENTICATIONS,
  webhookHeaderPattern,
  webhookIdPattern,
  webhookProblems,
} from "./webhooks.ts";
import {
  parseServiceReference,
  serviceReferencePattern,
  serviceReferenceProblem,
  type PlayerServiceExecution,
} from "./services.ts";

/** The newest Tilecast Plugin API this SDK implements. */
export const PLUGIN_API_VERSION = 3;

/** Plugin API versions this release can load. */
export const SUPPORTED_PLUGIN_API_VERSIONS = [1, 2, 3] as const;

/**
 * The most instance kinds one plugin may declare. The bound limits generated
 * contract surface: each kind creates generated routes, CRUD OpenAPI
 * operations, automation commands, Studio resources, and validation work.
 * Sixteen permits complex plugins while keeping that surface bounded and
 * reviewable. Studio shows two to four kinds as tabs and more as a selector.
 */
export const MAX_INSTANCE_KINDS = 16;
/** The most fields of one settings scope or instance kind. */
export const MAX_SCHEMA_FIELDS = 64;
/** The most Server services one plugin declares. */
export const MAX_SERVICE_DECLARATIONS = 16;

/** Host members of an instance document. A kind's field cannot use one as its key. */
export const reservedInstanceKeys = [
  "id",
  "kind",
  "plugin",
  "name",
  "enabled",
  "priority",
  "targetScope",
  "targetIds",
  "schedule",
  "revision",
  "expectedRevision",
  "secrets",
  "clearSecrets",
  "createdAt",
  "updatedAt",
  "createdBy",
] as const;

const reservedKindPaths = [
  "settings",
  "secrets",
  "status",
  "install",
  "kinds",
  "connections",
];

/** Server services a bundled API 3 plugin may declare, from the registry. */
export const bundledServerServices: readonly {
  id: string;
  version: number;
  name: string;
}[] = serverServices.capabilities;

export const pluginIdPattern = /^[a-z][a-z0-9_]{0,79}$/;

/** A contribution identifier inside one plugin, for example `ticker`. */
export const contributionIdPattern = /^[a-z][a-z0-9-]{0,39}$/;

/** A Player plugin event name inside one plugin, for example `button_pressed`. */
export const eventNamePattern = /^[a-z][a-z0-9_]{0,63}$/;

const EVENTS_SERVICE = "player.events";
const PROVIDE_SERVICE = "player.presentation.provide";

/** Which side of a plugin raises an event. The other side receives it. */
export const eventSources = ["native", "runtime"] as const;

/**
 * Player manifest entry types that the host itself owns. No plugin may use
 * them as a v1 manifest type or a v2 state type.
 */
export const reservedPlayerEntryTypes = [
  "plugin_state",
  "external_plugin",
] as const;

/**
 * A GitHub-style handle: `@user` or `@org/team`. Maintainers are stewards,
 * not owners; the handle does not need repository access to be valid here.
 */
export const maintainerPattern =
  /^@[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,99})?$/;

/**
 * A path inside the plugin directory, written `./relative/path`. Every
 * segment starts with a letter, digit, underscore, or hyphen, so `..`, `.`,
 * and empty segments cannot appear and the path cannot leave the plugin.
 */
const pluginPath = z
  .string()
  .regex(
    /^\.(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/,
    "must be a ./relative path inside the plugin directory",
  );

export const pluginCategories = [
  "Display",
  "Automation",
  "Workflow",
  "Hardware",
] as const;

export const requirementKinds = [
  "platform",
  "hardware",
  "region",
  "network",
  "provider",
  "player",
] as const;

/**
 * Where a runtime plugin may draw. The runtime host owns the geometry of each
 * slot; a plugin only fills the element the host gives it.
 */
export const surfaceSlots = [
  "strip.top",
  "strip.bottom",
  "corner.top-left",
  "corner.top-right",
  "corner.bottom-left",
  "corner.bottom-right",
  "overlay",
] as const;

/**
 * Runtime arbitration tiers, strongest first. A plugin declares one tier for
 * all of its surfaces; the host compares tiers before any claimed priority,
 * so no configuration can lift a plugin above a stronger tier.
 */
export const surfaceTiers = [
  "emergency",
  "live",
  "scheduled",
  "ambient",
] as const;

/**
 * Entry points are conventional, not configurable. The Go registry generator,
 * Studio, and the Player runtime each find plugin code by these fixed paths
 * (Vite `import.meta.glob` is convention-based), so a manifest may only name
 * the path the build actually discovers.
 */
export const conventionalEntrypoints = {
  server: "./plugin.go",
  studio: "./studio/index.tsx",
  runtime: "./runtime/index.ts",
} as const;

/** Docs site sidebar groups a plugin page may be listed in. */
export const docsSidebarGroups = ["plugins", "review-and-collect"] as const;

const hostname = z
  .string()
  .regex(
    /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
    "must be a lowercase DNS hostname",
  );

const text = (max: number) =>
  z.string().trim().min(1).max(max).regex(/\S/, "must not be blank");

/** Members every Plugin API version shares: identity, catalog, Server, Studio, and docs. */
const sharedMembers = {
  $schema: z.string().optional(),
  id: z
    .string()
    .regex(pluginIdPattern)
    .describe(
      "Stable identifier. It is stored in plugin_installations and must never change.",
    ),
  definitionVersion: z
    .int()
    .min(1)
    .describe(
      "Version of this plugin's persisted and Player-facing definition. Recorded in the install and remove audit events.",
    ),
  name: text(80),
  description: text(280),
  category: z.enum(pluginCategories),
  icon: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,39}$/)
    .describe("Bounded icon identifier. Studio falls back to a generic icon."),
  maintainers: z
    .array(z.string().regex(maintainerPattern))
    .min(1)
    .describe(
      "Subject-matter stewards. Eligible handles are requested for review through the generated CODEOWNERS file.",
    ),
  installable: z.boolean().default(true),
  instanceNoun: z.strictObject({ singular: text(40), plural: text(40) }),
  requirements: z
    .array(
      z.strictObject({
        kind: z.enum(requirementKinds),
        label: text(80),
        description: text(280).optional(),
      }),
    )
    .default([])
    .describe(
      "Advice shown before installation. Requirements are never evaluated.",
    ),
  uses: z
    .array(text(80))
    .default([])
    .describe(
      "What the plugin uses, as shown in the catalog (the catalog API field `capabilities`).",
    ),
  server: z
    .strictObject({
      entrypoint: z
        .literal(conventionalEntrypoints.server)
        .describe(
          "Go file that declares the plugin package and its New constructor. Always ./plugin.go.",
        ),
    })
    .optional(),
  migrations: pluginPath
    .optional()
    .describe(
      "Directory of Goose SQL files. Versions share the one global Tilecast sequence.",
    ),
  api: z
    .strictObject({
      basePaths: z
        .array(
          z.string().regex(/^\/[a-z0-9][a-z0-9/-]{0,119}$/, "must be /path"),
        )
        .min(1)
        .describe("Route prefixes below /api/v1 that the plugin may register."),
      openapi: pluginPath.optional(),
    })
    .optional(),
  studio: z
    .strictObject({
      route: z
        .string()
        .regex(/^\/[a-z0-9][a-z0-9/-]{0,119}$/)
        .describe("The Studio route that manages the plugin."),
      entrypoint: z
        .literal(conventionalEntrypoints.studio)
        .describe(
          "Studio module that default-exports defineStudioPlugin. Always ./studio/index.tsx.",
        ),
      additionalRoutes: z
        .array(
          z.string().regex(/^\/[a-z0-9][a-z0-9/-]{0,119}$/, "must be /path"),
        )
        .optional()
        .describe(
          "Absolute Studio routes outside /plugins/<id> the plugin owns, such as a portal or inbox. Each must mount through the definition's standaloneRoutes.",
        ),
    })
    .optional(),
  docs: z
    .strictObject({
      reference: z
        .string()
        .max(200)
        .optional()
        .describe(
          "Engineering reference, published as the catalog documentation link.",
        ),
      pages: z
        .array(
          z.strictObject({
            source: pluginPath,
            slug: z
              .string()
              .regex(/^[a-z0-9][a-z0-9/-]{0,119}$/)
              .describe(
                "Public docs site slug, for example operations/plugins/countdown-bar.",
              ),
            label: text(80).optional(),
            sidebar: z
              .strictObject({
                group: z
                  .enum(docsSidebarGroups)
                  .default("plugins")
                  .describe("Docs site sidebar group the page is listed in."),
                badge: text(12).optional(),
              })
              .optional(),
          }),
        )
        .default([]),
    })
    .optional(),
};

/**
 * One visual contribution that uses `player.surface@1`. The tier belongs to
 * the contribution, not to the whole plugin, and a claim can never name or
 * raise it.
 */
const surfaceContribution = z.strictObject({
  id: z
    .string()
    .regex(contributionIdPattern)
    .describe("Contribution identifier, unique within the plugin."),
  slots: z
    .array(z.enum(surfaceSlots))
    .min(1)
    .max(surfaceSlots.length)
    .describe("Slots this contribution may claim."),
  tier: z
    .enum(surfaceTiers)
    .describe(
      "Arbitration tier of this contribution's claims. Reviewed here; a claim cannot choose it.",
    ),
});

const serviceRequests = z
  .strictObject({
    required: z
      .array(z.string().regex(serviceReferencePattern))
      .max(16)
      .default([])
      .describe(
        "Services the contribution cannot run without. A Player that lacks one does not activate the contribution.",
      ),
    optional: z
      .array(z.string().regex(serviceReferencePattern))
      .max(16)
      .default([])
      .describe(
        "Enhancements. The contribution runs without them and receives null.",
      ),
  })
  .default({ required: [], optional: [] });

const playerContribution = z
  .strictObject({
    state: z
      .array(
        z.strictObject({
          type: z
            .string()
            .regex(pluginIdPattern)
            .describe("Player state type, unique across every plugin."),
          version: z.int().min(1).max(1000),
          untrusted: z
            .boolean()
            .optional()
            .describe(
              "The state can hold moderated input. The host limits its validUntil to 72 hours after each projection.",
            ),
          sensitive: z
            .boolean()
            .optional()
            .describe(
              "The state can hold personal data. The host sends it only to a Player that reports plugin.state.sensitive@1.",
            ),
        }),
      )
      .min(1)
      .max(16)
      .describe(
        "Player state the Server projects and the Player consumes. A Player contribution activates while state for it exists.",
      ),
    runtime: z
      .strictObject({
        entrypoint: z
          .literal(conventionalEntrypoints.runtime)
          .describe(
            "Shared Player Runtime module that default-exports definePlayerPlugin. Always ./runtime/index.ts.",
          ),
        services: serviceRequests,
        surfaces: z
          .array(surfaceContribution)
          .max(8)
          .default([])
          .describe(
            "Visual contributions for player.surface@1. Empty for a plugin that draws nothing.",
          ),
        providers: z
          .array(
            z.strictObject({
              id: z
                .string()
                .regex(contributionIdPattern)
                .describe(
                  "Presentation provider identifier, unique within the plugin. An external presentation names it as `<plugin id>/<provider id>`.",
                ),
            }),
          )
          .max(4)
          .default([])
          .describe(
            "Presentation providers for player.presentation.provide@1. Empty for a plugin that provides none.",
          ),
      })
      .optional()
      .describe("Portable Player behavior in the Shared Runtime."),
    native: z
      .array(
        z.strictObject({
          id: z.string().regex(contributionIdPattern),
          services: serviceRequests,
        }),
      )
      .max(8)
      .default([])
      .describe(
        "First-party native contributions compiled into Player builds. Platforms register them through typed Player Core interfaces.",
      ),
    v1ManifestTypes: z
      .array(z.string().regex(pluginIdPattern))
      .max(8)
      .default([])
      .describe(
        "Plugin API 1 manifest entry types the plugin still projects for Players that do not host Plugin API 2. Its Shared Runtime contribution also consumes them, so one implementation serves every Player.",
      ),
    events: z
      .array(
        z.strictObject({
          name: z
            .string()
            .regex(eventNamePattern)
            .describe("Event name, unique within the plugin."),
          version: z.int().min(1).max(1000),
          source: z
            .enum(eventSources)
            .describe(
              "Which part raises the event. The other part receives it: a native source reaches the Shared Runtime part, and a runtime source reaches the native part.",
            ),
        }),
      )
      .max(16)
      .default([])
      .describe(
        "Ephemeral, typed events between the plugin's native and Shared Runtime parts. State stays in player.state; events never carry configuration.",
      ),
  })
  .describe(
    "Player contribution. Omit it for a plugin that has no Player behavior.",
  );

const v2Members = {
  apiVersion: z
    .literal(2)
    .describe("Version of the Tilecast Plugin API the plugin is written for."),
  capabilities: z
    .strictObject({
      backgroundWorkers: z.boolean().default(false),
      network: z
        .array(hostname)
        .default([])
        .describe("Hosts Tilecast Server contacts for this plugin."),
    })
    .default({ backgroundWorkers: false, network: [] })
    .describe(
      "Server declarations. Player state is declared by the player contribution, not by a flag.",
    ),
  player: playerContribution.optional(),
};

const pluginFields = z
  .array(configFieldSchema("plugin"))
  .max(MAX_SCHEMA_FIELDS)
  .default([]);

const instanceKind = z.strictObject({
  kind: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,39}$/)
    .describe("Identifier stored with every instance. It never changes."),
  noun: z.strictObject({ singular: text(40), plural: text(40) }),
  path: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,39}$/)
    .describe(
      "URL segment below the plugin's API base path and Studio route, for example instances.",
    ),
  operations: z
    .strictObject({
      singular: z.string().regex(/^[A-Z][A-Za-z0-9]{0,63}$/),
      plural: z.string().regex(/^[A-Z][A-Za-z0-9]{0,63}$/),
    })
    .describe(
      "Names of the generated operations: list<Plural>, get<Singular>, create<Singular>, update<Singular>, delete<Singular>.",
    ),
  targeting: z
    .enum(["screens", "none"])
    .describe(
      "screens: the host projects the instance to its target screens. none: the instance is never projected.",
    ),
  schedule: z
    .enum(["none", "window", "weekly"])
    .describe(
      "When the host projects the instance. A domain calendar stays plugin data.",
    ),
  priority: z
    .strictObject({
      minimum: z.int().min(-1000000).max(1000000),
      maximum: z.int().min(-1000000).max(1000000),
      default: z.int().min(-1000000).max(1000000),
    })
    .optional()
    .describe(
      "Gives each instance a priority. The host projects the strongest first.",
    ),
  fields: pluginFields,
});

const networkRule = z.enum(["refused", "allowed"]);

const connectionDeclaration = z.strictObject({
  id: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,39}$/)
    .describe(
      "Identifier that connection records and connection fields name. It never changes.",
    ),
  title: text(80),
  description: text(280).optional(),
  type: z
    .enum(["http", "oauth2"])
    .describe(
      "http: requests through http.fetch@1. oauth2: the same, with a host-run OAuth 2.0 authorization code flow and PKCE.",
    ),
  origins: z
    .union([
      z.literal(OPERATOR_ORIGIN),
      z
        .array(z.string().min(1).max(MAX_ORIGIN_LENGTH))
        .min(1)
        .max(MAX_CONNECTION_ORIGINS),
    ])
    .describe(
      'A fixed list of canonical https origins (scheme, host, and port), or "operator": an Owner or Administrator enters one origin in Studio.',
    ),
  privateNetwork: networkRule
    .optional()
    .describe(
      "allowed makes private addresses possible after a separate operator consent. Loopback and link-local addresses are never reached.",
    ),
  plainHttp: networkRule
    .optional()
    .describe(
      'allowed makes an operator-entered http origin on private addresses possible after its own consent. Needs origins "operator" and privateNetwork "allowed".',
    ),
  allowPlaintextSecret: z
    .boolean()
    .optional()
    .describe(
      "Lets a secret header travel over plain HTTP after a third consent. Needs plainHttp allowed.",
    ),
  maxResponseBytes: z
    .int()
    .min(MIN_MAX_RESPONSE_BYTES)
    .max(MAX_MAX_RESPONSE_BYTES)
    .optional()
    .describe(
      "Response body bound. Default 1 MiB, at most 16 MiB. The install review shows a larger value.",
    ),
  timeoutSeconds: z
    .int()
    .min(1)
    .max(MAX_TIMEOUT_SECONDS)
    .optional()
    .describe(
      "Time bound of one request, redirects and body included. Default 10 seconds.",
    ),
  oauth: z
    .strictObject({
      authorizationEndpoint: z.string().min(1).max(MAX_OAUTH_ENDPOINT_LENGTH),
      tokenEndpoint: z.string().min(1).max(MAX_OAUTH_ENDPOINT_LENGTH),
      revocationEndpoint: z
        .string()
        .min(1)
        .max(MAX_OAUTH_ENDPOINT_LENGTH)
        .optional(),
      scopes: z
        .array(z.string().min(1).max(MAX_OAUTH_SCOPE_LENGTH))
        .min(1)
        .max(MAX_OAUTH_SCOPES),
      tokenEndpointAuthMethod: z.enum([
        "client_secret_basic",
        "client_secret_post",
        "none",
      ]),
      tokenRequestFormat: z
        .enum(["form", "json"])
        .optional()
        .describe(
          "Token request body encoding. RFC 6749 uses form; some providers take JSON.",
        ),
      authorizationParameters: z
        .record(z.string(), z.string().min(1).max(MAX_OAUTH_PARAMETER_VALUE))
        .optional()
        .refine(
          (value) => Object.keys(value ?? {}).length <= MAX_OAUTH_PARAMETERS,
          {
            message: `at most ${MAX_OAUTH_PARAMETERS} authorization parameters`,
          },
        ),
    })
    .optional()
    .describe(
      "The provider side of an oauth2 connection. The host runs the flow; plugin code never receives a token.",
    ),
});

const feedField = z.strictObject({
  key: z.string(),
  label: z.string(),
  labelKey: z.string().optional(),
  description: z.string().optional(),
  descriptionKey: z.string().optional(),
  control: z.enum(FEED_CONTROLS),
  required: z.boolean().optional(),
  default: z.unknown().optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  minLength: z.int().min(0).optional(),
  maxLength: z.int().min(0).optional(),
  options: z
    .array(
      z.strictObject({
        value: z.string(),
        label: z.string(),
        labelKey: z.string().optional(),
      }),
    )
    .optional(),
  personal: z
    .strictObject({ retentionDays: z.int().min(1).max(3650) })
    .optional(),
  override: z.enum(OVERRIDE_POLICIES).optional(),
  image: z.strictObject({ connection: z.string() }).optional(),
  pluginAsset: z
    .boolean()
    .optional()
    .describe(
      "A text field that names a private plugin asset of this plugin by its ID.",
    ),
});

const feedDeclaration = z.strictObject({
  id: z.string().regex(feedIdPattern),
  version: z
    .int()
    .min(1)
    .describe("The feed version. A schema change is a new version."),
  title: z.string().min(1).max(80),
  description: z.string().max(280).optional(),
  dataset: z.enum(["organization", "instance"]),
  instanceKind: z.string().optional(),
  expectedRefreshSeconds: z
    .int()
    .min(MIN_FEED_REFRESH_SECONDS)
    .max(MAX_FEED_REFRESH_SECONDS),
  fields: z.array(feedField).min(1).max(MAX_FEED_FIELDS),
  untrusted: z
    .boolean()
    .optional()
    .describe(
      "The feed can hold moderated input. The host limits validUntil to 72 hours after each publication.",
    ),
});

const publishedEvent = z.strictObject({
  name: z.string().regex(serverEventNamePattern),
  version: z
    .int()
    .min(1)
    .max(MAX_EVENT_VERSION)
    .describe("The event version. A changed payload is a new version."),
  title: z.string().min(1).max(80),
  description: z.string().max(200).optional(),
  fields: z.array(configFieldSchema("event")).min(1).max(MAX_EVENT_FIELDS),
});

const eventsDeclaration = z.strictObject({
  publishes: z.array(publishedEvent).max(MAX_PUBLISHED_EVENTS).optional(),
  subscribes: z
    .array(z.union([z.enum(CORE_EVENTS), z.string().regex(pluginEventPattern)]))
    .max(MAX_EVENT_SUBSCRIPTIONS)
    .optional()
    .describe(
      "Full event names: a core event such as incident.opened@1, or plugin.<plugin id>.<name>@<version>.",
    ),
});

const webhookHeader = z.string().regex(webhookHeaderPattern);
const webhookPointer = z.string().min(1).max(MAX_WEBHOOK_POINTER_LENGTH);

const webhookDeclaration = z.strictObject({
  id: z
    .string()
    .regex(webhookIdPattern)
    .describe(
      "The last segment of the endpoint /api/v1/hooks/{pluginId}/{webhookId}. It never changes.",
    ),
  title: z.string().min(1).max(80),
  description: z.string().max(280).optional(),
  authentication: z
    .enum(WEBHOOK_AUTHENTICATIONS)
    .describe(
      "token, signature, fetch-back, or public. A public webhook takes anonymous input into a moderation queue after an Owner enables it.",
    ),
  ackStatus: z
    .union([z.literal(200), z.literal(202)])
    .optional()
    .describe(
      "The status of an accepted or repeated delivery, after the host queued it durably. Default 202.",
    ),
  handshake: z
    .strictObject({
      type: z.enum(HANDSHAKE_TYPES),
      parameter: z.string().max(64).optional(),
      pointer: webhookPointer.optional(),
    })
    .optional()
    .describe("An endpoint check the host answers itself."),
  signature: z
    .strictObject({
      scheme: z.enum(SIGNATURE_SCHEMES),
      secret: z
        .string()
        .max(64)
        .optional()
        .describe(
          "Key of the organization secret setting that holds the signing secret.",
        ),
      header: webhookHeader.optional(),
      format: z.enum(SIGNATURE_FORMATS).optional(),
      timestampHeader: webhookHeader.optional(),
      timestampKey: z.string().max(32).optional(),
      signatureKey: z.string().max(32).optional(),
      prefix: z.string().max(16).optional(),
      encoding: z.enum(SIGNATURE_ENCODINGS).optional(),
      signedPayload: z.enum(SIGNED_PAYLOADS).optional(),
      headers: z.array(webhookHeader).max(MAX_WEBHOOK_HEADERS).optional(),
    })
    .optional(),
  deliveryId: z
    .strictObject({
      header: webhookHeader.optional(),
      pointer: webhookPointer.optional(),
    })
    .optional()
    .describe(
      "The provider's delivery ID: a header or a JSON Pointer into the body.",
    ),
  fetchBack: z
    .strictObject({
      eventId: webhookPointer,
      pattern: z.string().min(2).max(MAX_FETCH_BACK_PATTERN_LENGTH),
    })
    .optional(),
  forwardHeaders: z.array(webhookHeader).max(MAX_WEBHOOK_HEADERS).optional(),
  queue: z
    .string()
    .optional()
    .describe(
      "The moderation queue of a public webhook. The request body is a JSON object of the queue's field values.",
    ),
});

const providerText = {
  id: z.string().regex(providerIdPattern),
  title: z.string().min(1).max(80),
  description: z.string().max(280).optional(),
};

const providersDeclaration = z.strictObject({
  notifications: z
    .strictObject({
      channels: z
        .array(z.strictObject(providerText))
        .min(1)
        .max(MAX_NOTIFICATION_CHANNELS),
    })
    .optional()
    .describe(
      "notifications.channels: deliver a notification that Tilecast already decided to send.",
    ),
  contentHealth: z
    .strictObject({
      checks: z
        .array(
          z.strictObject({
            ...providerText,
            kinds: z
              .array(z.enum(CONTENT_KINDS))
              .min(1)
              .max(CONTENT_KINDS.length),
          }),
        )
        .min(1)
        .max(MAX_CONTENT_CHECKS),
    })
    .optional()
    .describe(
      "contenthealth.checks: check one content item that Content Health passes in.",
    ),
});

export const MAX_PLUGIN_CAPABILITIES = 32;
export const MAX_KIOSK_PAGES = 8;

const accessDeclaration = z
  .strictObject({
    capabilities: z
      .array(
        z.strictObject({
          name: z
            .string()
            .regex(/^[a-z][a-z0-9_]{0,31}$/)
            .describe(
              "Short name. The role capability key is plugin.<plugin id>.<name>, and its meaning never changes.",
            ),
          title: z.string().min(1).max(80),
          description: z.string().min(1).max(280),
          requires: z
            .array(z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/))
            .max(MAX_PLUGIN_CAPABILITIES)
            .optional()
            .describe(
              "Short names of this plugin's capabilities, or full core capability keys. plugins.use is always required.",
            ),
        }),
      )
      .max(MAX_PLUGIN_CAPABILITIES)
      .optional(),
    kiosks: z
      .array(
        z.strictObject({
          id: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
          title: z.string().min(1).max(80),
          description: z.string().max(280).optional(),
          route: z
            .string()
            .regex(/^\/[a-z0-9][a-z0-9/-]{0,119}$/)
            .describe(
              "A Studio standalone route of the plugin, listed in studio.additionalRoutes, that the kiosk shell renders.",
            ),
          capabilities: z
            .array(z.string().regex(/^[a-z][a-z0-9_]{0,31}$/))
            .min(1)
            .max(MAX_PLUGIN_CAPABILITIES)
            .describe(
              "Short names of this plugin's capabilities that a kiosk of this page may hold. A kiosk never holds a core capability.",
            ),
          instanceKind: z
            .string()
            .optional()
            .describe(
              "When set, an operator picks one instance of this kind for the kiosk.",
            ),
        }),
      )
      .max(MAX_KIOSK_PAGES)
      .optional()
      .describe(
        "Pages that a shared device can show without a personal account. An Owner or Administrator enrolls each kiosk.",
      ),
  })
  .superRefine((access, context) => {
    const names = new Set<string>();
    for (const capability of access.capabilities ?? []) {
      if (names.has(capability.name))
        context.addIssue({
          code: "custom",
          message: `capability ${capability.name} is declared twice`,
        });
      names.add(capability.name);
    }
    for (const capability of access.capabilities ?? []) {
      for (const reference of capability.requires ?? []) {
        if (reference.startsWith("plugin."))
          context.addIssue({
            code: "custom",
            message: `${capability.name} requires ${reference}; use the short name of a capability of this plugin`,
          });
        else if (!reference.includes(".") && !names.has(reference))
          context.addIssue({
            code: "custom",
            message: `${capability.name} requires ${reference}, which is not declared`,
          });
        else if (reference === capability.name)
          context.addIssue({
            code: "custom",
            message: `${capability.name} requires itself`,
          });
      }
    }
    const byName = new Map(
      (access.capabilities ?? []).map((capability) => [
        capability.name,
        capability,
      ]),
    );
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (name: string): boolean => {
      if (visiting.has(name)) return false;
      if (visited.has(name)) return true;
      visiting.add(name);
      const valid = (byName.get(name)?.requires ?? [])
        .filter((required) => byName.has(required))
        .every(visit);
      visiting.delete(name);
      visited.add(name);
      return valid;
    };
    if (![...byName.keys()].every(visit))
      context.addIssue({
        code: "custom",
        message: "plugin capability requirements contain a cycle",
      });
    const pages = new Set<string>();
    for (const page of access.kiosks ?? []) {
      if (pages.has(page.id))
        context.addIssue({
          code: "custom",
          message: `kiosk page ${page.id} is declared twice`,
        });
      pages.add(page.id);
      if (page.route === "/kiosk" || page.route.startsWith("/kiosk/"))
        context.addIssue({
          code: "custom",
          message: `kiosk page ${page.id} must live outside /kiosk`,
        });
      for (const name of page.capabilities) {
        const declared = (access.capabilities ?? []).find(
          (capability) => capability.name === name,
        );
        if (!declared)
          context.addIssue({
            code: "custom",
            message: `kiosk page ${page.id} offers ${name}, which is not declared`,
          });
        else if (
          (declared.requires ?? []).some((required) => required.includes("."))
        )
          context.addIssue({
            code: "custom",
            message: `kiosk page ${page.id} offers ${name}, which requires a core capability; a kiosk holds none`,
          });
        else if (
          (declared.requires ?? []).some(
            (required) => !page.capabilities.includes(required),
          )
        )
          context.addIssue({
            code: "custom",
            message: `kiosk page ${page.id} offers ${name} without its required capabilities`,
          });
      }
    }
  });

export const MAX_LINK_KINDS = 8;
export const MAX_LINK_LIFETIME_DAYS = 400;
export const MAX_LINK_ORIGINS = 8;

const linkDeclaration = z
  .strictObject({
    id: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,31}$/)
      .describe("Identifier that links.create@1 names. It never changes."),
    title: text(80),
    origins: z
      .array(
        z
          .string()
          .max(MAX_ORIGIN_LENGTH)
          .regex(
            /^https:\/\/(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(:[0-9]{1,5})?$/,
            "must be a canonical https origin",
          )
          .refine((raw) => parseCanonicalOrigin(raw)?.scheme === "https", {
            message: "must be a canonical https origin",
          }),
      )
      .min(1)
      .max(MAX_LINK_ORIGINS)
      .optional()
      .describe("The https origins a link of this kind may send people to."),
    operator: z
      .literal(true)
      .optional()
      .describe(
        "An Owner or Administrator approves each target origin in Studio. Declare this or origins, not both.",
      ),
    counting: z
      .enum(["total", "screen"])
      .describe(
        "total: one counter for each link. screen: a link names a screen, and each screen has its own link.",
      ),
    maxLifetimeDays: z
      .number()
      .int()
      .min(1)
      .max(MAX_LINK_LIFETIME_DAYS)
      .describe("The longest a link of this kind stays open."),
  })
  .superRefine((link, context) => {
    if ((link.operator === true) === (link.origins !== undefined))
      context.addIssue({
        code: "custom",
        message: `links.${link.id} declares fixed origins or operator, exactly one`,
      });
    if (new Set(link.origins ?? []).size !== (link.origins ?? []).length)
      context.addIssue({
        code: "custom",
        message: `links.${link.id} declares an origin twice`,
      });
  });

export const MAX_MODERATION_QUEUES = 8;
export const MAX_PERSONAL_RETENTION_DAYS = 3650;
export const MAX_MODERATION_FIELDS = 16;
export const MAX_MODERATION_PENDING_RETENTION_DAYS = 30;
export const MAX_MODERATION_MAX_PENDING = 10000;

const moderationQueue = z.strictObject({
  id: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,31}$/)
    .describe("Identifier that moderation.submit@1 names. It never changes."),
  title: text(80),
  description: z.string().max(280).optional(),
  fields: z
    .array(configFieldSchema("plugin"))
    .min(1)
    .max(MAX_MODERATION_FIELDS)
    .describe(
      "The item fields. A field that holds personal data declares personal.",
    ),
  reviewer: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,31}$/)
    .describe(
      "Short name of a capability this plugin declares. A person who holds it decides and takes down items.",
    ),
  pendingRetentionDays: z
    .number()
    .int()
    .min(1)
    .max(MAX_MODERATION_PENDING_RETENTION_DAYS)
    .describe("How long an item waits for a decision before it expires."),
  maxPending: z
    .number()
    .int()
    .min(1)
    .max(MAX_MODERATION_MAX_PENDING)
    .optional()
    .describe("The most pending items. The default is 1,000."),
  media: z
    .strictObject({ connection: z.string() })
    .optional()
    .describe(
      "Items carry at most 4 images, which the host fetches through this connection declaration.",
    ),
});

/** The role capability key of a plugin capability. */
export function pluginCapabilityKey(pluginId: string, name: string): string {
  return `plugin.${pluginId}.${name}`;
}

const v3Members = {
  apiVersion: z
    .literal(3)
    .describe("Version of the Tilecast Plugin API the plugin is written for."),
  capabilities: z
    .strictObject({ backgroundWorkers: z.boolean().default(false) })
    .default({ backgroundWorkers: false })
    .describe(
      "Server declarations. Outbound access is declared with connections.",
    ),
  studio: z
    .strictObject({
      route: z
        .string()
        .regex(/^\/[a-z0-9][a-z0-9/-]{0,119}$/)
        .describe(
          "The Studio route that manages the plugin and holds its generated pages.",
        ),
      entrypoint: z
        .literal(conventionalEntrypoints.studio)
        .optional()
        .describe(
          "Optional Studio module. Omit it when the host's generated pages are all the plugin needs.",
        ),
      additionalRoutes: z
        .array(
          z.string().regex(/^\/[a-z0-9][a-z0-9/-]{0,119}$/, "must be /path"),
        )
        .optional(),
    })
    .optional(),
  player: playerContribution.optional(),
  services: z
    .array(z.string().regex(serviceReferencePattern))
    .max(MAX_SERVICE_DECLARATIONS)
    .default([])
    .describe(
      "Server services (name@version) the plugin's typed Go client calls. The registry decides which a bundled plugin may declare.",
    ),
  settings: z
    .strictObject({ organization: pluginFields, screen: pluginFields })
    .optional()
    .describe(
      "Host-owned settings. The organization scope holds one value for each field; the screen scope holds one for each field and screen.",
    ),
  instances: z
    .array(instanceKind)
    .max(MAX_INSTANCE_KINDS)
    .default([])
    .describe("Host-owned instance kinds."),
  connections: z
    .array(connectionDeclaration)
    .max(MAX_CONNECTIONS)
    .default([])
    .describe(
      "Host-owned outbound connections. Plugin code names a connection record and never states an origin, an address rule, or a credential.",
    ),
  feeds: z
    .array(feedDeclaration)
    .max(MAX_FEEDS)
    .default([])
    .describe(
      "Datasets the plugin publishes with feeds.publish@1. Each appears as the Data Source provider <plugin id>.<feed id>.",
    ),
  events: eventsDeclaration
    .optional()
    .describe(
      "Server events the plugin publishes with events.publish@1, and the events it receives in HandleEvent.",
    ),
  webhooks: z
    .array(webhookDeclaration)
    .max(MAX_WEBHOOKS)
    .optional()
    .describe(
      "Inbound endpoints the host owns at /api/v1/hooks/{pluginId}/{webhookId}. The plugin receives each accepted request in HandleWebhook; a public webhook's requests go to moderation instead.",
    ),
  providers: providersDeclaration
    .optional()
    .describe(
      "Core provider slots the plugin fills: notification channels and Content Health checks.",
    ),
  access: accessDeclaration
    .optional()
    .describe(
      "Plugin capabilities that roles can hold. Owner and Administrator hold every one; custom roles hold those an operator grants.",
    ),
  links: z
    .array(linkDeclaration)
    .max(MAX_LINK_KINDS)
    .optional()
    .describe(
      "Public link kinds. links.create@1 returns a short code that the host answers at /api/v1/links/{code} with a redirect to the stored https target.",
    ),
  moderation: z
    .array(moderationQueue)
    .max(MAX_MODERATION_QUEUES)
    .optional()
    .describe(
      "Host-owned review queues of untrusted input. A person with the queue's reviewer capability approves or rejects each item before the plugin uses it.",
    ),
  personalData: z
    .strictObject({
      subject: z
        .strictObject({
          label: z.string().min(1).max(80),
          key: z
            .string()
            .min(1)
            .describe(
              "Key of a personal field of a moderation queue or feed. The host matches stored values of it.",
            ),
        })
        .optional()
        .describe(
          "How one person is found, so that an Owner can export or erase their data.",
        ),
      retentionDays: z
        .int()
        .min(1)
        .max(MAX_PERSONAL_RETENTION_DAYS)
        .optional()
        .describe(
          "Retention of the personal data in the plugin's own tables. The host calls PurgeExpired daily.",
        ),
    })
    .optional()
    .describe("Personal data rights: retention, export, and erasure."),
};

export const pluginManifestV2Schema = z
  .strictObject({ ...sharedMembers, ...v2Members })
  .describe(
    "Tilecast plugin manifest (tilecast.plugin.json), Plugin API v2: independent Server, Studio, and Player contributions.",
  );

export const pluginManifestV3Schema = z
  .strictObject({ ...sharedMembers, ...v3Members })
  .describe(
    "Tilecast plugin manifest (tilecast.plugin.json), Plugin Manifest API 3: host-owned settings and instances beside the v2 contributions.",
  );

export const pluginManifestSchema = z
  .discriminatedUnion("apiVersion", [
    pluginManifestV2Schema,
    pluginManifestV3Schema,
  ])
  .superRefine((manifest, context) => {
    for (const message of playerContributionProblems(manifest.player)) {
      context.addIssue({ code: "custom", path: ["player"], message });
    }
    if (manifest.apiVersion === 3) {
      for (const message of manifestV3Problems(manifest)) {
        context.addIssue({ code: "custom", message });
      }
    } else if (requestsPlayerService(manifest.player, "player.report")) {
      context.addIssue({
        code: "custom",
        path: ["player"],
        message: "player.report@1 needs Plugin Manifest API 3",
      });
    }
  })
  .describe("Tilecast plugin manifest (tilecast.plugin.json).");

/** Whether a Runtime or native Player contribution requests the service. */
export function requestsPlayerService(
  player:
    | {
        runtime?: { services?: { required?: string[]; optional?: string[] } };
        native?: { services?: { required?: string[]; optional?: string[] } }[];
      }
    | undefined,
  name: string,
): boolean {
  if (!player) return false;
  const requests = [
    player.runtime?.services,
    ...(player.native ?? []).map((native) => native.services),
  ];
  return requests.some((services) =>
    [...(services?.required ?? []), ...(services?.optional ?? [])].some(
      (value) => parseServiceReference(value)?.name === name,
    ),
  );
}

export type PluginManifestInput = z.input<typeof pluginManifestSchema>;
export type PluginManifest = z.output<typeof pluginManifestSchema>;

/** The refusal for a manifest of the retired Plugin API v1. */
export const retiredPluginAPIMessage =
  "Plugin API v1 is retired; use Plugin Manifest API 3 (apiVersion 3).";

/** Whether a raw manifest declares the retired Plugin API v1. */
export function isRetiredPluginAPI(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { apiVersion?: unknown }).apiVersion === 1
  );
}

export function parsePluginManifest(value: unknown): PluginManifest {
  if (isRetiredPluginAPI(value)) throw new Error(retiredPluginAPIMessage);
  return pluginManifestSchema.parse(value);
}

export type PluginManifestV2 = Extract<PluginManifest, { apiVersion: 2 }>;
export type PluginManifestV3 = Extract<PluginManifest, { apiVersion: 3 }>;
type PluginManifestInputV3 = Extract<PluginManifestInput, { apiVersion: 3 }>;
export type InstanceKind = PluginManifestV3["instances"][number];
export type ConnectionDeclaration = PluginManifestV3["connections"][number];
export type FeedManifestDeclaration = PluginManifestV3["feeds"][number];
export type EventsManifestDeclaration = NonNullable<PluginManifestV3["events"]>;
export type WebhookManifestDeclaration = NonNullable<
  PluginManifestV3["webhooks"]
>[number];

/** Problems of the personal data declaration, as the Go SDK checks them. */
export function personalDataProblems(
  manifest: Pick<
    PluginManifestInputV3,
    "personalData" | "moderation" | "feeds"
  >,
): string[] {
  const declaration = manifest.personalData;
  if (!declaration) return [];
  if (!declaration.subject)
    return declaration.retentionDays
      ? []
      : ["personalData declares neither a subject nor a retention period"];
  const key = declaration.subject.key;
  const fields: { key: string; personal?: unknown }[] = [
    ...(manifest.moderation ?? []).flatMap(
      (queue) => queue.fields as { key: string; personal?: unknown }[],
    ),
    ...(manifest.feeds ?? []).flatMap((feed) => feed.fields),
  ];
  const personal = fields.some((field) => field.key === key && field.personal);
  if (!personal && !declaration.retentionDays)
    return [
      `personalData.subject.key "${key}" is not a personal field of a moderation queue or feed, and the plugin keeps no personal data of its own`,
    ];
  return [];
}

/** Problems of one API 3 field list beyond the shared schema rules. */
export function pluginFieldProblems(
  where: string,
  fields: readonly ConfigField[],
): string[] {
  const problems = configSchemaProblems(fields, "plugin").map(
    (problem) => `${where}: ${problem}`,
  );
  const walk = (fields: readonly ConfigField[]) => {
    for (const field of fields) {
      if (field.personal && field.required)
        problems.push(
          `${where} field "${field.key}" is personal and required; a personal value must be removable when its retention ends`,
        );
      if (
        field.control === "data_source" ||
        field.control === "data_source_field"
      )
        problems.push(
          `${where} field "${field.key}" uses a Data Source control, which plugin settings do not support yet`,
        );
      if (field.control === "repeating_group") {
        if ((field.itemFields ?? []).some((item) => item.personal))
          problems.push(
            `${where} field "${field.key}" holds a personal field; personal fields are top-level until per-record retention exists`,
          );
        walk(field.itemFields ?? []);
      }
    }
  };
  walk(fields);
  return problems;
}

/**
 * Cross-field rules of a Plugin Manifest API 3 manifest. The Go SDK applies
 * the same rules; the v3 fixtures keep them in agreement.
 */
export function manifestV3Problems(
  manifest: z.input<typeof pluginManifestV3Schema>,
): string[] {
  const problems: string[] = [];
  const declared = new Set<string>();
  for (const value of manifest.services ?? []) {
    const reference = parseServiceReference(value);
    if (!reference) continue;
    if (declared.has(reference.name))
      problems.push(`service ${reference.name} is declared twice`);
    declared.add(reference.name);
    if (
      !bundledServerServices.some(
        (service) =>
          service.id === reference.name &&
          service.version === reference.version,
      )
    )
      problems.push(
        `service ${value} is not a Server service a bundled plugin can call`,
      );
  }
  const linkIDs = new Set<string>();
  for (const link of manifest.links ?? []) {
    if (linkIDs.has(link.id))
      problems.push(`links: ${link.id} is declared twice`);
    linkIDs.add(link.id);
  }
  if ((manifest.links ?? []).length > 0 !== declared.has("links.create"))
    problems.push(
      "a plugin that declares links declares links.create@1, and only such a plugin does",
    );
  if (declared.has("links.stats") && (manifest.links ?? []).length === 0)
    problems.push("links.stats@1 needs a declared link kind");
  const queueIDs = new Set<string>();
  const capabilityNames = new Set(
    (manifest.access?.capabilities ?? []).map((capability) => capability.name),
  );
  const connectionIDs = new Set(
    (manifest.connections ?? []).map((connection) => connection.id),
  );
  for (const queue of manifest.moderation ?? []) {
    const where = `moderation.${queue.id}`;
    if (queueIDs.has(queue.id))
      problems.push(`moderation: ${queue.id} is declared twice`);
    queueIDs.add(queue.id);
    if (!capabilityNames.has(queue.reviewer))
      problems.push(
        `${where} reviewer "${queue.reviewer}" is not a capability this plugin declares`,
      );
    if (queue.media && !connectionIDs.has(queue.media.connection))
      problems.push(
        `${where} fetches media through connection "${queue.media.connection}", which the manifest does not declare`,
      );
    problems.push(...pluginFieldProblems(where, queue.fields as ConfigField[]));
  }
  if (
    (manifest.moderation ?? []).length > 0 !==
    declared.has("moderation.submit")
  )
    problems.push(
      "a plugin that declares moderation queues declares moderation.submit@1, and only such a plugin does",
    );
  if (
    declared.has("moderation.promote") &&
    !(manifest.moderation ?? []).some((queue) => queue.media)
  )
    problems.push("moderation.promote@1 needs a moderation queue with media");
  problems.push(...personalDataProblems(manifest));
  for (const page of manifest.access?.kiosks ?? []) {
    if (!manifest.studio?.entrypoint)
      problems.push(
        "access.kiosks needs a studio entrypoint that renders the pages",
      );
    if (!(manifest.studio?.additionalRoutes ?? []).includes(page.route))
      problems.push(
        `access.kiosks.${page.id}.route must be one of studio.additionalRoutes`,
      );
    if (
      page.instanceKind !== undefined &&
      !(manifest.instances ?? []).some(
        (kind) => kind.kind === page.instanceKind,
      )
    )
      problems.push(
        `access.kiosks.${page.id} names instance kind ${page.instanceKind}, which the manifest does not declare`,
      );
  }
  problems.push(
    ...pluginFieldProblems(
      "settings.organization",
      (manifest.settings?.organization ?? []) as ConfigField[],
    ),
    ...pluginFieldProblems(
      "settings.screen",
      (manifest.settings?.screen ?? []) as ConfigField[],
    ),
  );
  const kinds = new Set<string>();
  const paths = new Set<string>();
  const operations = new Set<string>();
  for (const kind of manifest.instances ?? []) {
    if (kinds.has(kind.kind))
      problems.push(`instance kind "${kind.kind}" is declared twice`);
    kinds.add(kind.kind);
    if (reservedKindPaths.includes(kind.path))
      problems.push(
        `instance kind "${kind.kind}" has a reserved path "${kind.path}"`,
      );
    if (paths.has(kind.path))
      problems.push(`instance path "${kind.path}" is declared twice`);
    paths.add(kind.path);
    const { singular, plural } = kind.operations;
    if (
      singular === plural ||
      operations.has(singular) ||
      operations.has(plural)
    )
      problems.push(`instance kind "${kind.kind}" repeats an operation name`);
    operations.add(singular);
    operations.add(plural);
    if ((kind.schedule ?? "none") !== "none" && kind.targeting !== "screens")
      problems.push(
        `instance kind "${kind.kind}" has a ${kind.schedule} schedule but no screen targeting; the host schedules only what it projects`,
      );
    const priority = kind.priority;
    if (
      priority &&
      (priority.minimum > priority.default ||
        priority.default > priority.maximum)
    )
      problems.push(
        `instance kind "${kind.kind}" has an invalid priority range`,
      );
    const fields = (kind.fields ?? []) as ConfigField[];
    problems.push(...pluginFieldProblems(`instances.${kind.kind}`, fields));
    for (const field of fields)
      if ((reservedInstanceKeys as readonly string[]).includes(field.key))
        problems.push(
          `instance kind "${kind.kind}" field "${field.key}" uses a key the host owns`,
        );
  }
  problems.push(
    ...feedProblems(manifest as Parameters<typeof feedProblems>[0]),
  );
  problems.push(
    ...eventProblems(manifest as Parameters<typeof eventProblems>[0]),
  );
  problems.push(
    ...webhookProblems(manifest as Parameters<typeof webhookProblems>[0]),
  );
  problems.push(
    ...providerProblems(manifest as Parameters<typeof providerProblems>[0]),
  );
  const connections = new Set<string>();
  for (const connection of manifest.connections ?? []) {
    if (connections.has(connection.id))
      problems.push(`connection "${connection.id}" is declared twice`);
    connections.add(connection.id);
    problems.push(...connectionProblems(connection));
    // The provider returns the operator to a Studio page, which finishes the
    // sign-in. Without a Studio route, nothing would complete it.
    if (connection.type === "oauth2" && !manifest.studio?.route)
      problems.push(
        `connection "${connection.id}" is an OAuth connection; the plugin needs a studio route so the operator can finish the sign-in`,
      );
  }
  const checkConnectionFields = (
    where: string,
    fields: readonly ConfigField[],
  ) => {
    for (const field of fields)
      if (field.control === "connection")
        for (const id of field.connections ?? [])
          if (!connections.has(id))
            problems.push(
              `${where} field "${field.key}" accepts connection "${id}", which the manifest does not declare`,
            );
  };
  checkConnectionFields(
    "settings.organization",
    (manifest.settings?.organization ?? []) as ConfigField[],
  );
  checkConnectionFields(
    "settings.screen",
    (manifest.settings?.screen ?? []) as ConfigField[],
  );
  for (const kind of manifest.instances ?? [])
    checkConnectionFields(
      `instances.${kind.kind}`,
      (kind.fields ?? []) as ConfigField[],
    );
  if ((manifest.instances ?? []).length > 0) {
    if (!manifest.api)
      problems.push(
        "instances need api.basePaths: the host mounts their routes below the first base path",
      );
    if (!manifest.studio)
      problems.push(
        "instances need a studio route: the host mounts their pages there",
      );
  }
  if (
    manifest.studio &&
    manifest.settings?.organization?.length &&
    !manifest.api
  ) {
    problems.push(
      "hosted Studio settings need api.basePaths: the host mounts their routes below the first base path",
    );
  }
  return problems;
}
export type PlayerContribution = NonNullable<PluginManifestV2["player"]>;
export type SurfaceContribution = NonNullable<
  PlayerContribution["runtime"]
>["surfaces"][number];

type PlayerInput = z.input<typeof playerContribution>;

/**
 * Cross-field rules of a v2 Player contribution that a JSON Schema cannot
 * state. The Go SDK applies the same rules; the `invalid-semantic` fixtures
 * keep them in agreement.
 */
export function playerContributionProblems(
  player: PlayerInput | undefined,
): string[] {
  if (!player) return [];
  const problems: string[] = [];
  const native = player.native ?? [];
  if (!player.runtime && native.length === 0) {
    problems.push(
      "a player contribution needs a runtime entrypoint or a native contribution",
    );
  }
  const states = new Set<string>();
  for (const state of player.state) {
    const key = `${state.type}@${state.version}`;
    if (states.has(key)) problems.push(`state ${key} is declared twice`);
    states.add(key);
    if ((reservedPlayerEntryTypes as readonly string[]).includes(state.type))
      problems.push(`state type ${state.type} is reserved`);
  }
  const checkServices = (
    where: string,
    execution: PlayerServiceExecution,
    services: { required?: string[]; optional?: string[] } | undefined,
  ): Set<string> => {
    const names = new Set<string>();
    for (const value of [
      ...(services?.required ?? []),
      ...(services?.optional ?? []),
    ]) {
      const problem = serviceReferenceProblem(value, execution);
      if (problem) problems.push(`${where}: ${problem}`);
      const name = parseServiceReference(value)?.name ?? value;
      if (names.has(name))
        problems.push(`${where}: ${name} is requested more than once`);
      names.add(name);
    }
    return names;
  };
  if (player.runtime) {
    const names = checkServices("runtime", "runtime", player.runtime.services);
    const surfaces = player.runtime.surfaces ?? [];
    if (surfaces.length > 0 && !names.has("player.surface")) {
      problems.push(
        "runtime: surfaces are declared without requesting player.surface",
      );
    }
    if (names.has("player.surface") && surfaces.length === 0) {
      problems.push(
        "runtime: player.surface is requested without declaring surfaces",
      );
    }
    const ids = new Set<string>();
    for (const surface of surfaces) {
      if (ids.has(surface.id))
        problems.push(`runtime: surface ${surface.id} is declared twice`);
      ids.add(surface.id);
      if (new Set(surface.slots).size !== surface.slots.length)
        problems.push(`runtime: surface ${surface.id} repeats a slot`);
    }
  }
  const v1Types = player.v1ManifestTypes ?? [];
  if (new Set(v1Types).size !== v1Types.length)
    problems.push("v1ManifestTypes repeats a type");
  for (const type of v1Types)
    if ((reservedPlayerEntryTypes as readonly string[]).includes(type))
      problems.push(`v1 manifest type ${type} is reserved`);
  if (v1Types.length > 0 && !player.runtime)
    problems.push(
      "v1ManifestTypes needs a runtime contribution to consume the v1 entries",
    );
  const providerIds = new Set<string>();
  const providers = player.runtime?.providers ?? [];
  const requestsProvide = (player.runtime?.services?.required ?? [])
    .concat(player.runtime?.services?.optional ?? [])
    .some((value) => parseServiceReference(value)?.name === PROVIDE_SERVICE);
  if (providers.length > 0 && !requestsProvide)
    problems.push(
      "runtime: providers are declared without requesting player.presentation.provide",
    );
  if (requestsProvide && providers.length === 0)
    problems.push(
      "runtime: player.presentation.provide is requested without declaring providers",
    );
  for (const provider of providers) {
    if (providerIds.has(provider.id))
      problems.push(`runtime: provider ${provider.id} is declared twice`);
    providerIds.add(provider.id);
  }
  const events = player.events ?? [];
  const requestsEvents = (player.runtime?.services?.required ?? [])
    .concat(player.runtime?.services?.optional ?? [])
    .some((value) => parseServiceReference(value)?.name === EVENTS_SERVICE);
  const eventKeys = new Set<string>();
  for (const event of events) {
    const key = `${event.name}@${event.version}`;
    if (eventKeys.has(key)) problems.push(`event ${key} is declared twice`);
    eventKeys.add(key);
  }
  if (events.length > 0) {
    if (!player.runtime || native.length === 0)
      problems.push(
        "events connect a native contribution to a Shared Runtime contribution; declare both",
      );
    else if (!requestsEvents)
      problems.push(
        "runtime: events are declared without requesting player.events",
      );
  }
  if (requestsEvents && events.length === 0)
    problems.push(
      "runtime: player.events is requested without declaring events",
    );
  const nativeIds = new Set<string>();
  for (const contribution of native) {
    if (nativeIds.has(contribution.id))
      problems.push(`native contribution ${contribution.id} is declared twice`);
    nativeIds.add(contribution.id);
    checkServices(`native ${contribution.id}`, "native", contribution.services);
  }
  return problems;
}

/**
 * Player manifest entry types the plugin owns: `player.state` types and
 * `player.v1ManifestTypes`. One namespace across every plugin.
 */
export function playerEntryTypes(manifest: PluginManifest): string[] {
  return [
    ...new Set([
      ...(manifest.player?.state ?? []).map((state) => state.type),
      ...(manifest.player?.v1ManifestTypes ?? []),
    ]),
  ];
}

/** Whether the Server projects Player manifest data for this plugin. */
export function isPlayerFacing(manifest: PluginManifest): boolean {
  return manifest.player !== undefined;
}

/** The Shared Runtime entry point the manifest declares, if any. */
export function runtimeEntrypoint(
  manifest: PluginManifest,
): string | undefined {
  return manifest.player?.runtime?.entrypoint;
}

/** The portable Draft 2020-12 JSON Schema generated from the Zod schema. */
export function pluginManifestJSONSchema(): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://github.com/gbyo/tilecast/packages/plugin-sdk/schema/tilecast-plugin.schema.json",
    ...z.toJSONSchema(pluginManifestSchema, {
      target: "draft-2020-12",
      io: "input",
    }),
  };
}
