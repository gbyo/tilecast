/**
 * What the plugin marketplace shows, with no knowledge of where it comes
 * from. Studio fills these from its Server's API and the public website from
 * the repository, so both present a plugin the same way. Pure.
 */
import type { TFunction } from "i18next";

export type PluginsT = TFunction<"plugins", undefined>;

/** The categories plugins are browsed by. */
export const pluginCategories = [
  "Display",
  "Automation",
  "Workflow",
  "Hardware",
] as const;

export type PluginCategoryFilter = "All" | (typeof pluginCategories)[number];

/** A source kind, or "all". */
export type PluginSourceFilter = string;

export type PluginSourceKind = "included" | "marketplace" | "custom";

export type PluginScreenshot = {
  url: string;
  /** Text that describes the screenshot. */
  alt: string;
};

/** One plugin as a card in a directory. */
export type PluginCard = {
  packageId: string;
  /** Where the card leads. */
  to: string;
  name: string;
  description: string;
  /** Who builds it. Included plugins name the publisher their release declares. */
  publisher?: string;
  /** A newer Server may name a kind this build does not know. */
  source: { kind: string };
  /** Present for included plugins, whose built-in glyph is the fallback icon. */
  pluginId?: string;
  iconUrl?: string;
  /** Category identifiers, in display order. */
  categories: string[];
  installed: boolean;
  updateAvailable: boolean;
  compatible: boolean;
  featured: boolean;
};

/** What a directory's search and filters read. */
export type PluginSearchEntry = {
  sourceKind: string;
  /** Categories the category filter matches, in any case. */
  categories: readonly string[];
  text: readonly string[];
};

/** Whether a plugin matches a directory's search and filters. */
export function matchesPlugin(
  entry: PluginSearchEntry,
  query: string,
  category: PluginCategoryFilter = "All",
  source: PluginSourceFilter = "all",
): boolean {
  if (source !== "all" && entry.sourceKind !== source) return false;
  if (
    category !== "All" &&
    !entry.categories.some(
      (name) => name.toLowerCase() === category.toLowerCase(),
    )
  )
    return false;
  const needle = query.trim().toLocaleLowerCase();
  return !needle || entry.text.join(" ").toLocaleLowerCase().includes(needle);
}

/**
 * Labels a category. The four Studio categories are localized; a
 * marketplace slug outside them shows as written.
 */
export function pluginCategoryLabel(category: string, t: PluginsT) {
  switch (category.toLocaleLowerCase()) {
    case "display":
      return t("catalog.categories.display");
    case "automation":
      return t("catalog.categories.automation");
    case "workflow":
      return t("catalog.categories.workflow");
    case "hardware":
      return t("catalog.categories.hardware");
    default:
      return category;
  }
}

/** Names a source kind. An unknown kind shows as written. */
export function pluginSourceLabel(kind: string, t: PluginsT) {
  if (kind === "included") return t("store.sources.included");
  if (kind === "marketplace") return t("store.sources.marketplace");
  if (kind === "custom") return t("store.sources.custom");
  return kind;
}

/** One published version of a plugin. */
export type PluginRelease = {
  version: string;
  /** When the publisher released it, in ISO 8601. */
  publishedAt?: string;
  tilecastRange: string;
  /** Whether this installation can run it. Absent where there is none. */
  compatible?: boolean;
  /** The publisher's page for the release. */
  url: string;
};

/** One plugin as a page. */
export type PluginDetail = {
  packageId: string;
  sourceKind: PluginSourceKind;
  name: string;
  description: string;
  /**
   * Optional longer plain text. About shows it and falls back to the short
   * description without it.
   */
  longDescription?: string;
  /**
   * Who builds it. An included plugin names the publisher its release
   * declares; an external package names only the publisher its catalog or
   * manifest gives.
   */
  publisher?: string;
  /** An https address for the publisher, when the release names one. */
  publisherUrl?: string;
  /** Present for included plugins, whose built-in glyph is the fallback icon. */
  pluginId?: string;
  iconUrl?: string;
  screenshots: PluginScreenshot[];
  categories: string[];
  version?: string;
  tilecastRange?: string;
  /** Every published version, newest first, when the host knows them. */
  releases?: PluginRelease[];
  license?: string;
  repository?: string;
  documentation?: string;
  issues?: string;
};

export type PluginRequirement = {
  kind: string;
  label: string;
  description?: string;
};

/** A Server service a plugin declares, with where each operation may run. */
export type PackageServiceGrant = {
  id: string;
  version: number;
  name: string;
  description: string;
  category: string;
  contexts?: string[];
  operations: {
    name: string;
    title: string;
    mutating: boolean;
    contexts?: string[];
  }[];
};

/** One connection a package declares, for the capability list. */
export type PackageConnection = {
  id: string;
  title: string;
  description?: string;
  hosts: string[];
  methods: string[];
  maxResponseBytes: number;
  timeoutSeconds: number;
};

/** The bounded capability requests of a package manifest. */
export type PackageCapabilities = {
  network?: { hosts: string[] };
  background?: { jobs: { id: string; intervalMinutes: number }[] };
  realtime?: { jobs: { id: string; intervalSeconds: number }[] };
  storage?: boolean;
  studioUI?: { entry: string };
  services?: PackageServiceGrant[];
  connections?: PackageConnection[];
};

/** One outbound connection an included plugin declares. */
export type PluginConnection = {
  id: string;
  type?: string;
  title: string;
  description?: string;
  origins: string[];
  /** An Owner or Administrator enters the origin. */
  operatorOrigin: boolean;
  privateNetwork: boolean;
  plainHttp: boolean;
  plaintextSecret: boolean;
  maxResponseBytes: number;
  timeoutSeconds: number;
  oauth?: {
    authorizationEndpoint: string;
    tokenEndpoint: string;
    revocationEndpoint?: string;
    scopes: string[];
    tokenEndpointAuthMethod?: string;
  };
};

/** One feed an included plugin publishes as a Data Source. */
export type PluginFeed = {
  id: string;
  title: string;
  provider: string;
  dataset: string;
  images: boolean;
  personal: { key: string; label: string; retentionDays: number }[];
};

/** Case, spacing, and trailing punctuation never make a description new. */
function comparable(text: string) {
  const normalized = text.toLocaleLowerCase().replace(/\s+/g, " ").trimStart();
  // An unanchored regexp ending in `$` can retry at every punctuation
  // character in a long non-trailing run. Walk only the suffix instead.
  let end = normalized.length;
  while (end > 0 && " .!…。".includes(normalized.charAt(end - 1))) end--;
  return normalized.slice(0, end);
}

/**
 * The paragraphs About shows. The hero already carries the short
 * description, so About exists only for a long description that adds
 * something to it; restating the short text would just repeat it.
 */
export function aboutParagraphs(
  view: Pick<PluginDetail, "description" | "longDescription">,
): string[] {
  const long = view.longDescription?.trim() ?? "";
  if (long === "" || comparable(long) === comparable(view.description)) {
    return [];
  }
  return long.split(/\n{2,}/).filter((part) => part.trim() !== "");
}

/**
 * Where a publisher name can lead. An included plugin's release may name a
 * publisher address; a marketplace listing names a repository, not a
 * publisher profile, so its publisher links to the package's own repository.
 * Either only when it is a plain https address.
 */
export function publisherDestination(
  view: Pick<PluginDetail, "publisherUrl" | "repository">,
) {
  const kind: "site" | "repository" = view.publisherUrl ? "site" : "repository";
  const destination = view.publisherUrl ?? view.repository;
  if (!destination) return undefined;
  try {
    return new URL(destination).protocol === "https:"
      ? { href: destination, kind }
      : undefined;
  } catch {
    return undefined;
  }
}

/** The installed package's contributions and the review's share this shape. */
export type ContributionRow = {
  key: string;
  kind: string;
  name: string;
  path: string;
  id?: string;
};

/**
 * Contribution names come from the package path, which is all a manifest
 * names: `./widgets/sports-scores` reads "Sports scores".
 */
export function contributionName(path: string) {
  const segment =
    path
      .replace(/^\.\//, "")
      .split("/")
      .filter((part) => part !== "")
      .pop() ?? path;
  const words = segment.replace(/[-_]+/g, " ").trim();
  if (words === "") return path;
  return words.charAt(0).toLocaleUpperCase() + words.slice(1);
}

export function contributionRows(
  items: { kind: string; path: string; id?: string }[],
): ContributionRow[] {
  return items.map((item) => ({
    key: `${item.kind} ${item.path} ${item.id ?? ""}`,
    kind: item.kind,
    name: contributionName(item.path),
    path: item.path,
    id: item.id,
  }));
}

/**
 * One reviewed capability, as structured data. Components turn it into
 * wording, so the manifest's own fields never reach a person undecoded.
 */
export type CapabilityRow =
  /** What an included plugin's release says it uses, in its own words. */
  | { kind: "behavior"; label: string }
  | { kind: "network"; hosts: string[] }
  | { kind: "storage" }
  | { kind: "background"; jobs: { id: string; intervalMinutes: number }[] }
  | { kind: "realtime"; jobs: { id: string; intervalSeconds: number }[] }
  | { kind: "studioUI" }
  | { kind: "service"; grant: PackageServiceGrant }
  | { kind: "connection"; connection: PackageConnection };

export function capabilityRows(
  capabilities: PackageCapabilities | undefined,
): CapabilityRow[] {
  const rows: CapabilityRow[] = [];
  if (capabilities?.network) {
    rows.push({ kind: "network", hosts: capabilities.network.hosts });
  }
  if (capabilities?.storage === true) rows.push({ kind: "storage" });
  if (capabilities?.background) {
    rows.push({ kind: "background", jobs: capabilities.background.jobs });
  }
  if (capabilities?.realtime) {
    rows.push({ kind: "realtime", jobs: capabilities.realtime.jobs });
  }
  if (capabilities?.studioUI) rows.push({ kind: "studioUI" });
  for (const grant of capabilities?.services ?? []) {
    rows.push({ kind: "service", grant });
  }
  for (const connection of capabilities?.connections ?? []) {
    rows.push({ kind: "connection", connection });
  }
  return rows;
}

/**
 * How a reviewed service grant may run. `unattended` grants work while the
 * plugin runs automatically, without a signed-in person, so the review says
 * so in words instead of leaving it to the service name.
 */
export type ServiceAccess = {
  studio: boolean;
  background: boolean;
  system: boolean;
  unattended: boolean;
};

export function serviceAccess(
  grant: PackageServiceGrant,
): ServiceAccess | null {
  const contexts = new Set(grant.contexts ?? []);
  for (const operation of grant.operations) {
    for (const context of operation.contexts ?? []) contexts.add(context);
  }
  if (contexts.size === 0) return null;
  const background = contexts.has("background");
  const system = contexts.has("system");
  return {
    studio: contexts.has("studio"),
    background,
    system,
    unattended: background || system,
  };
}

export function capabilityRowKey(row: CapabilityRow): string {
  if (row.kind === "behavior") return `behavior:${row.label}`;
  if (row.kind === "service")
    return `service:${row.grant.id}@${row.grant.version}`;
  if (row.kind === "connection") return `connection:${row.connection.id}`;
  return row.kind;
}
