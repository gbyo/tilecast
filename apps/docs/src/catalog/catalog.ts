/**
 * What the public plugin and Widget directories list.
 *
 * Everything here comes from files in this repository: the Marketplace
 * catalog, each included plugin's and Widget's own manifest, and the verified
 * package snapshot that `tilecast-public-catalog` writes. Nothing comes from
 * a Tilecast installation, so no custom repository, installation state, or
 * organization data can reach the website. Runs at build time only.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import type {
  CapabilityRow,
  ContributionRow,
  PackageCapabilities,
  PackageServiceGrant,
  PluginCard,
  PluginConnection,
  PluginDetail,
  PluginFeed,
  PluginRelease,
  PluginRequirement,
} from "@tilecast/catalog/plugin-model";
import {
  capabilityRows,
  contributionRows,
} from "@tilecast/catalog/plugin-model";
import type {
  GalleryPreview,
  WidgetListing,
  WidgetSummary,
} from "@tilecast/catalog/widget-model";
import {
  inCatalogOrder,
  widgetCategoryOf,
} from "@tilecast/catalog/widget-model";
import { pluginGuides, widgetNotes, type DocLink } from "./notes.ts";

const repository = "https://github.com/gbyo/tilecast";

/** One plugin on the website. */
export interface PublicPlugin {
  detail: PluginDetail;
  /** The page's path on the website. */
  path: string;
  featured: boolean;
  /** The plugin's icon, by its path in the repository. */
  picture: string | null;
  /** The first Stable Tilecast release with an included plugin. */
  since: string | null;
  /** Null until the website has read the verified package. */
  capabilities: CapabilityRow[] | null;
  contributions: ContributionRow[] | null;
  requirements: PluginRequirement[];
  connections: PluginConnection[];
  feeds: PluginFeed[];
}

/** One choice a person makes in a Widget's editor. */
export interface WidgetOption {
  label: string;
  description: string;
  /** The values to choose from, when there is a fixed list. */
  choices: string[];
}

/** One Widget on the website. */
export interface PublicWidget extends WidgetListing {
  path: string;
  /** The Widget's preview, by its path in the repository. */
  picture: string | null;
  /** The package ID of the plugin that owns it; null for Tilecast's own. */
  pluginId: string | null;
  /** The first Stable Tilecast release with it; null for a package's. */
  since: string | null;
  /** Looks a person can choose between, such as Analog. */
  styles: string[];
  options: { group: string; options: WidgetOption[] }[];
  /** Data Source selector and its editor placement; null when there is none. */
  data: {
    kinds: string[];
    sources: string[];
    fromPlugin: boolean;
    required: boolean;
    section: string;
    description: string;
    optionalSetup?: string;
  } | null;
  uses: readonly string[];
  guides: readonly DocLink[];
}

export interface PublicCatalog {
  /** The newest Stable Tilecast release. */
  stable: string;
  plugins: PublicPlugin[];
  widgets: PublicWidget[];
}

/* Source documents. Only the fields the website reads. */

interface PluginManifest {
  id: string;
  name: string;
  description: string;
  category: string;
  requirements?: PluginRequirement[];
  uses?: string[];
  services?: string[];
  connections?: {
    id: string;
    title: string;
    description?: string;
    origins: string[] | "operator";
    privateNetwork?: string;
    plainHttp?: string;
    allowPlaintextSecret?: boolean;
    maxResponseBytes?: number;
    timeoutSeconds?: number;
    oauth?: PluginConnection["oauth"];
  }[];
  feeds?: {
    id: string;
    title: string;
    dataset: string;
    fields: {
      key: string;
      label: string;
      image?: unknown;
      personal?: { retentionDays: number };
    }[];
  }[];
  docs?: { pages?: { slug: string }[] };
}

interface StoreListing {
  publisher?: { name: string; url?: string };
  longDescription?: string;
  artwork?: { icon?: string; screenshots?: { src: string; alt: string }[] };
}

interface WidgetManifest extends WidgetSummary {
  id: string;
  availability?: { enabled?: boolean };
  deprecation?: { deprecated?: boolean };
  configurationSchema: {
    fields: {
      label: string;
      description?: string;
      control: string;
      options?: { label: string }[];
      acceptedDataSourceKinds?: string[];
      required?: boolean;
      ui?: {
        section?: string;
        order?: number;
        hidden?: boolean;
        styleCard?: boolean;
      };
    }[];
  };
}

interface DataSourceManifest {
  id: string;
  name: string;
}

interface MarketplaceListing {
  packageId: string;
  version: string;
  name: string;
  description: string;
  longDescription?: string;
  publisher: { id: string; name: string };
  license: string;
  tilecastRange: string;
  digest: string;
  repository: string;
  documentation?: string;
  issues?: string;
  categories?: string[];
  featured?: boolean;
  icon?: string;
  screenshots?: { src: string; alt: string }[];
}

/** What tilecast-public-catalog verified about a package. */
interface PackageRecord {
  /** Where the record was read. It applies only to a listing that names it. */
  repository: string;
  /** The newest release that supports the current Stable version. */
  version: string;
  tilecastRange: string;
  digest: string;
  releases: PluginRelease[];
  capabilities: PackageCapabilities | null;
  contributions: { kind: string; id: string; path: string }[];
  widgets: {
    id: string;
    manifest: WidgetManifest;
    preview?: { file: string; width: number; height: number };
  }[];
  artwork: {
    icon?: { source: string; file: string };
    screenshots: { source: string; file: string }[];
  };
}

export interface CatalogSources {
  released: {
    stable: string;
    plugins: Record<string, string>;
    widgets: Record<string, string>;
  };
  services: PackageServiceGrant[];
  plugins: { dir: string; manifest: PluginManifest; store: StoreListing }[];
  widgets: {
    dir: string | null;
    manifest: WidgetManifest;
    plugin: string | null;
  }[];
  dataSources: DataSourceManifest[];
  listings: MarketplaceListing[];
  packages: Record<string, PackageRecord>;
}

/** Where the website serves pictures from. */
export interface CatalogAssets {
  /** The URL of a picture by its path in the repository. */
  image: (path: string) => string | undefined;
  /** A bundled Widget's gallery preview. */
  preview: (widgetId: string) => GalleryPreview | undefined;
}

/** Where the verified package snapshot and its pictures are. */
export const marketplaceDir = "apps/docs/src/catalog/marketplace";

export const pluginPath = (id: string) => `/plugins/${id}/`;
export const widgetPath = (id: string) => `/widgets/${id}/`;

/** Reads every source document below the repository root. */
export function readSources(root: string): CatalogSources {
  const json = <T>(...path: string[]) =>
    JSON.parse(readFileSync(join(root, ...path), "utf8")) as T;
  const directories = (path: string, file: string) =>
    existsSync(join(root, path))
      ? readdirSync(join(root, path))
          .filter((name) => existsSync(join(root, path, name, file)))
          .sort()
          .map((name) => posix.join(path, name))
      : [];
  const plugins = directories("plugins", "tilecast.plugin.json").map((dir) => ({
    dir,
    manifest: json<PluginManifest>(dir, "tilecast.plugin.json"),
    store: existsSync(join(root, dir, "tilecast.store.json"))
      ? json<StoreListing>(dir, "tilecast.store.json")
      : {},
  }));
  const definitions = readdirSync(
    join(root, "apps/server/internal/contentdefs/definitions"),
  ).map((file) =>
    json<{ widgets?: WidgetManifest[]; dataSources?: DataSourceManifest[] }>(
      "apps/server/internal/contentdefs/definitions",
      file,
    ),
  );
  const widgetsIn = (path: string, plugin: string | null) =>
    directories(path, "tilecast.widget.json").map((dir) => ({
      dir,
      manifest: json<WidgetManifest>(dir, "tilecast.widget.json"),
      plugin,
    }));
  return {
    released: json("apps/docs/src/catalog/released.json"),
    services: json<{ capabilities: PackageServiceGrant[] }>(
      "packages/plugin-sdk/server-services.json",
    ).capabilities,
    plugins,
    widgets: [
      ...widgetsIn("widgets", null),
      ...definitions.flatMap(({ widgets = [] }) =>
        widgets.map((manifest) => ({ dir: null, manifest, plugin: null })),
      ),
      ...plugins.flatMap(({ dir, manifest }) =>
        widgetsIn(posix.join(dir, "widgets"), manifest.id),
      ),
    ],
    dataSources: [
      ...definitions.flatMap(({ dataSources = [] }) => dataSources),
      ...directories("data-sources", "tilecast.datasource.json").map((dir) =>
        json<DataSourceManifest>(dir, "tilecast.datasource.json"),
      ),
    ],
    listings: json<{ listings: MarketplaceListing[] }>(
      "marketplace/catalog.json",
    ).listings,
    packages: json<{ packages: Record<string, PackageRecord> }>(
      marketplaceDir,
      "packages.json",
    ).packages,
  };
}

const byName = (plugins: PublicPlugin[]) =>
  plugins.sort((a, b) => a.detail.name.localeCompare(b.detail.name));

/** Included plugins come before Marketplace ones, as in Studio. */
export function buildCatalog(
  sources: CatalogSources,
  assets: CatalogAssets,
): PublicCatalog {
  const plugins = [
    ...byName(
      sources.plugins.flatMap((plugin) =>
        includedPlugin(plugin, sources, assets),
      ),
    ),
    ...byName(
      sources.listings.map((listing) =>
        listedPlugin(listing, verifiedPackage(listing, sources), assets),
      ),
    ),
  ];
  const byId = new Map(
    plugins.map((plugin) => [plugin.detail.packageId, plugin]),
  );
  const widgets = [
    ...sources.widgets.flatMap((widget) =>
      bundledWidget(widget, byId, sources, assets),
    ),
    ...sources.listings.flatMap((listing) =>
      packageWidgets(listing, verifiedPackage(listing, sources), assets),
    ),
  ];
  return {
    stable: sources.released.stable,
    plugins,
    widgets: inCatalogOrder(
      widgets.sort((a, b) =>
        a.definition.name.localeCompare(b.definition.name),
      ),
    ),
  };
}

/** The Widgets a plugin registers. */
export function widgetsOf(catalog: PublicCatalog, plugin: PublicPlugin) {
  return catalog.widgets.filter(
    (widget) => widget.pluginId === plugin.detail.packageId,
  );
}

/** Other plugins, the ones that share a category first. */
export function relatedPlugins(
  catalog: PublicCatalog,
  plugin: PublicPlugin,
): PublicPlugin[] {
  const shared = (other: PublicPlugin) =>
    other.detail.categories.filter((category) =>
      plugin.detail.categories.includes(category),
    ).length;
  return catalog.plugins
    .filter((other) => other !== plugin)
    .sort((a, b) => shared(b) - shared(a))
    .slice(0, 3);
}

/** Other Widgets, the ones with the most in common first. */
export function relatedWidgets(
  catalog: PublicCatalog,
  widget: PublicWidget,
): PublicWidget[] {
  const topics = (one: PublicWidget) => [
    ...(one.definition.keywords ?? []),
    ...(one.data?.sources ?? []),
  ];
  const inCommon = (other: PublicWidget) =>
    (other.category === widget.category ? 2 : 0) +
    topics(other).filter((topic) => topics(widget).includes(topic)).length;
  const start = catalog.widgets.indexOf(widget);
  return [
    ...catalog.widgets.slice(start + 1),
    ...catalog.widgets.slice(0, start),
  ]
    .sort((a, b) => inCommon(b) - inCommon(a))
    .slice(0, 4);
}

/** A plugin as a directory card. */
export function pluginCard(plugin: PublicPlugin): PluginCard {
  const { detail } = plugin;
  return {
    packageId: detail.packageId,
    to: plugin.path,
    name: detail.name,
    description: detail.description,
    publisher: detail.publisher,
    source: { kind: detail.sourceKind },
    pluginId: detail.pluginId,
    iconUrl: detail.iconUrl,
    categories: detail.categories,
    installed: false,
    updateAvailable: false,
    compatible: true,
    featured: plugin.featured,
  };
}

/** A Widget as a directory card, with nothing else in the page's payload. */
export function widgetListing({
  id,
  path,
  definition,
  category,
  owner,
  preview,
}: PublicWidget): WidgetListing & { path: string } {
  return { id, path, definition, category, owner, preview };
}

function includedPlugin(
  { dir, manifest, store }: CatalogSources["plugins"][number],
  sources: CatalogSources,
  assets: CatalogAssets,
): PublicPlugin[] {
  const since = sources.released.plugins[manifest.id];
  if (!since) return [];
  const image = (src: string) => assets.image(posix.join(dir, src));
  const guide =
    manifest.docs?.pages?.[0]?.slug ?? pluginGuides[manifest.id] ?? null;
  return [
    {
      path: pluginPath(manifest.id),
      featured: false,
      picture: store.artwork?.icon ? posix.join(dir, store.artwork.icon) : null,
      since,
      detail: {
        packageId: manifest.id,
        sourceKind: "included",
        name: manifest.name,
        description: manifest.description,
        longDescription: store.longDescription,
        publisher: store.publisher?.name,
        pluginId: manifest.id,
        iconUrl: store.artwork?.icon && image(store.artwork.icon),
        screenshots: (store.artwork?.screenshots ?? []).flatMap(
          ({ src, alt }) => {
            const url = image(src);
            return url ? [{ url, alt }] : [];
          },
        ),
        categories: [manifest.category],
        license: "AGPL-3.0-only",
        repository: `${repository}/tree/main/${dir}`,
        documentation: guide ? `/${guide}/` : undefined,
        issues: `${repository}/issues`,
      },
      capabilities: [
        ...(manifest.uses ?? []).map((label): CapabilityRow => ({
          kind: "behavior",
          label,
        })),
        ...(manifest.services ?? []).flatMap((reference): CapabilityRow[] => {
          const grant = sources.services.find(
            ({ id, version }) => `${id}@${version}` === reference,
          );
          return grant ? [{ kind: "service", grant }] : [];
        }),
      ],
      contributions: null,
      requirements: manifest.requirements ?? [],
      connections: (manifest.connections ?? []).map(pluginConnection),
      feeds: (manifest.feeds ?? []).map((feed) => ({
        id: feed.id,
        title: feed.title,
        provider: `${manifest.id}.${feed.id}`,
        dataset: feed.dataset,
        images: feed.fields.some((field) => field.image),
        personal: feed.fields.flatMap(({ key, label, personal }) =>
          personal
            ? [{ key, label, retentionDays: personal.retentionDays }]
            : [],
        ),
      })),
    },
  ];
}

/** The bounds a connection gets when its manifest names none. */
const defaultResponseBytes = 1024 * 1024;
const defaultTimeoutSeconds = 10;

function pluginConnection(
  connection: NonNullable<PluginManifest["connections"]>[number],
): PluginConnection {
  const operator = connection.origins === "operator";
  return {
    id: connection.id,
    title: connection.title,
    description: connection.description,
    origins: Array.isArray(connection.origins) ? connection.origins : [],
    operatorOrigin: operator,
    privateNetwork: connection.privateNetwork === "allowed",
    plainHttp: connection.plainHttp === "allowed",
    plaintextSecret: connection.allowPlaintextSecret ?? false,
    maxResponseBytes: connection.maxResponseBytes ?? defaultResponseBytes,
    timeoutSeconds: connection.timeoutSeconds ?? defaultTimeoutSeconds,
    oauth: connection.oauth,
  };
}

/** The verified package of a listing. */
function verifiedPackage(
  listing: MarketplaceListing,
  sources: CatalogSources,
): PackageRecord | null {
  const record = sources.packages[listing.packageId];
  return record?.repository === listing.repository ? record : null;
}

/** Whether a Widget is one a person can add. */
function offered(manifest: WidgetManifest) {
  return (
    !manifest.deprecation?.deprecated &&
    manifest.availability?.enabled !== false
  );
}

function listedPlugin(
  listing: MarketplaceListing,
  verified: PackageRecord | null,
  assets: CatalogAssets,
): PublicPlugin {
  // A saved picture counts only while the listing still names its address.
  const savedPath = (
    src: string | undefined,
    saved: { source: string; file: string } | undefined,
  ) =>
    saved && saved.source === src
      ? posix.join(marketplaceDir, listing.packageId, saved.file)
      : undefined;
  const image = (...picture: Parameters<typeof savedPath>) => {
    const path = savedPath(...picture);
    return path && assets.image(path);
  };
  return {
    path: pluginPath(listing.packageId),
    featured: listing.featured ?? false,
    picture: savedPath(listing.icon, verified?.artwork.icon) ?? null,
    since: null,
    detail: {
      packageId: listing.packageId,
      sourceKind: "marketplace",
      name: listing.name,
      description: listing.description,
      longDescription: listing.longDescription,
      publisher: listing.publisher.name,
      iconUrl: image(listing.icon, verified?.artwork.icon),
      screenshots: (listing.screenshots ?? []).flatMap(({ src, alt }) => {
        const url = image(
          src,
          verified?.artwork.screenshots.find(({ source }) => source === src),
        );
        return url ? [{ url, alt }] : [];
      }),
      categories: listing.categories ?? [],
      // The listing's own version is what a server uses before it has read
      // the releases, so the verified record comes first.
      version: verified?.version ?? listing.version,
      tilecastRange: verified?.tilecastRange ?? listing.tilecastRange,
      releases: verified?.releases.map(
        ({ version, publishedAt, tilecastRange, url }) => ({
          version,
          publishedAt,
          tilecastRange,
          url,
        }),
      ),
      license: listing.license,
      repository: listing.repository,
      documentation: listing.documentation,
      issues: listing.issues,
    },
    capabilities:
      verified && capabilityRows(verified.capabilities ?? undefined),
    contributions:
      verified &&
      contributionRows(
        // A Widget no one can add is the package's own business.
        verified.contributions.filter(
          ({ kind, id }) =>
            kind !== "widget" ||
            verified.widgets.some(
              (widget) => widget.id === id && offered(widget.manifest),
            ),
        ),
      ).map((row) => ({
        ...row,
        name:
          verified.widgets.find((widget) => widget.id === row.id)?.manifest
            .name ?? row.name,
      })),
    requirements: [],
    connections: [],
    feeds: [],
  };
}

function bundledWidget(
  { dir, manifest, plugin }: CatalogSources["widgets"][number],
  plugins: Map<string, PublicPlugin>,
  sources: CatalogSources,
  assets: CatalogAssets,
): PublicWidget[] {
  const since = sources.released.widgets[manifest.id];
  if (!since || !offered(manifest)) return [];
  const owner = plugin === null ? null : plugins.get(plugin);
  // A plugin that is not released has no released Widgets.
  if (owner === undefined) return [];
  const preview = assets.preview(manifest.id) ?? null;
  return [
    {
      ...publicWidget(manifest.id, manifest, {
        owner,
        sources,
        preview,
        picture:
          preview && dir ? posix.join(dir, "gallery/preview.webp") : null,
      }),
      since,
    },
  ];
}

function packageWidgets(
  listing: MarketplaceListing,
  verified: PackageRecord | null,
  assets: CatalogAssets,
): PublicWidget[] {
  return (verified?.widgets ?? []).flatMap(({ id, manifest, preview }) => {
    if (!offered(manifest)) return [];
    const picture = preview
      ? posix.join(marketplaceDir, listing.packageId, preview.file)
      : null;
    const src = picture && assets.image(picture);
    return [
      publicWidget(id, manifest, {
        owner: listedPlugin(listing, verified, assets),
        preview:
          preview && src
            ? { src, width: preview.width, height: preview.height }
            : null,
        picture: src ? picture : null,
      }),
    ];
  });
}

function publicWidget(
  id: string,
  manifest: WidgetManifest,
  {
    owner,
    sources,
    preview,
    picture,
  }: {
    owner: PublicPlugin | null;
    sources?: CatalogSources;
    preview: GalleryPreview | null;
    picture: string | null;
  },
): PublicWidget {
  const { name, description, category, icon, runtime, keywords } = manifest;
  const notes = widgetNotes[id];
  const fields = manifest.configurationSchema.fields.filter(
    ({ ui }) => !ui?.hidden,
  );
  const source = fields.find(({ control }) => control === "data_source");
  return {
    id,
    path: widgetPath(id),
    definition: { name, description, category, icon, runtime, keywords },
    category: widgetCategoryOf(manifest),
    owner: owner?.detail.name ?? null,
    pluginId: owner?.detail.packageId ?? null,
    preview,
    picture,
    since: null,
    styles: fields.flatMap(({ ui, label, options = [] }) =>
      ui?.styleCard && label === "Style"
        ? options.map((option) => option.label)
        : [],
    ),
    options: widgetOptions(fields),
    data: source
      ? {
          kinds: source.acceptedDataSourceKinds ?? [],
          sources: owner
            ? owner.feeds.map(({ title }) => title)
            : (notes?.sources ?? []).map(
                (name) =>
                  sources?.dataSources.find(({ id }) => id === name)?.name ??
                  name,
              ),
          fromPlugin: owner !== null,
          // Source-driven Widgets need a Data section to show content even
          // when their schema accepts an initially empty selector. An
          // optional selector in Content (Website URL variables) does not.
          required: source.required ?? source.ui?.section === "data",
          section:
            optionGroups.find(
              ([section]) => section === source.ui?.section,
            )?.[1] ?? "Content",
          description: source.description ?? "",
          optionalSetup: notes?.optionalDataSetup,
        }
      : null,
    uses: notes?.uses ?? [],
    guides: notes?.guides ?? [],
  };
}

/** The setting groups of the Widget editor, in its order. */
const optionGroups = [
  ["data", "Data"],
  ["content", "Content"],
  ["appearance", "Style"],
  ["behavior", "Behavior"],
] as const;

function widgetOptions(
  fields: WidgetManifest["configurationSchema"]["fields"],
): PublicWidget["options"] {
  const section = (field: (typeof fields)[number]) =>
    field.ui?.section ?? "content";
  return optionGroups.flatMap(([id, group]) => {
    const options = fields
      .filter(
        (field) => section(field) === id && field.control !== "data_source",
      )
      .sort((a, b) => (a.ui?.order ?? 0) - (b.ui?.order ?? 0))
      .map(({ label, description, options = [] }) => ({
        label,
        description: description ?? "",
        choices: options.map((option) => option.label),
      }));
    return options.length > 0 ? [{ group, options }] : [];
  });
}
