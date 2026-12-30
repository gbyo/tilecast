import {
  capabilityRowKey,
  capabilityRows,
  contributionName,
  type CapabilityRow,
  type PluginDetail,
} from "@tilecast/catalog/plugin-model";
import type {
  PackageCapabilities,
  PluginStoreEntry,
  PluginStoreSource,
  PluginSummary,
} from "../../api/types";
import { hasStudioRoute } from "../pluginCatalog";

/**
 * One store entry, normalized across the included, marketplace, and custom
 * sources so the detail page never branches on which block is present. The
 * shared catalog presents the plugin; the rest is this installation's state.
 */
export type PluginDetailViewModel = PluginDetail & {
  source: PluginStoreSource;
  /** Present for included plugins. */
  plugin?: PluginSummary;
  installed: boolean;
  installedVersion?: string;
  updateAvailable: boolean;
  compatible: boolean;
  digest?: string;
  /** True for marketplace and custom packages, which install from a registry. */
  external: boolean;
};

/** Entries without any detail block carry nothing to show. */
export function buildDetailView(
  entry: PluginStoreEntry,
): PluginDetailViewModel | null {
  const { plugin, included, marketplace, custom } = entry;
  if (plugin) {
    return {
      packageId: entry.packageId,
      sourceKind: "included",
      source: entry.source,
      name: plugin.name,
      description: plugin.description,
      longDescription: included?.longDescription,
      publisher: included?.publisherName,
      publisherUrl: included?.publisherUrl,
      plugin,
      pluginId: plugin.id,
      iconUrl: included?.artwork?.iconUrl,
      screenshots: included?.artwork?.screenshots ?? [],
      categories: [plugin.category],
      installed: plugin.installed,
      updateAvailable: false,
      compatible: true,
      documentation: plugin.documentation,
      external: false,
    };
  }
  if (marketplace) {
    return {
      packageId: entry.packageId,
      sourceKind: "marketplace",
      source: entry.source,
      name: marketplace.name,
      description: marketplace.description ?? "",
      longDescription: marketplace.longDescription,
      publisher: marketplace.publisherName,
      iconUrl: marketplace.artwork?.iconUrl,
      screenshots: marketplace.artwork?.screenshots ?? [],
      categories: marketplace.categories ?? [],
      installed: marketplace.installed,
      installedVersion: marketplace.installedVersion,
      version: marketplace.version,
      updateAvailable: marketplace.updateAvailable,
      compatible: marketplace.compatible,
      tilecastRange: marketplace.tilecastRange,
      releases: marketplace.releases,
      license: marketplace.license,
      digest: marketplace.digest,
      repository: marketplace.repository,
      documentation: marketplace.documentation,
      issues: marketplace.issues,
      external: true,
    };
  }
  if (custom) {
    return {
      packageId: entry.packageId,
      sourceKind: "custom",
      source: entry.source,
      name: custom.name,
      description: custom.description ?? "",
      publisher: custom.publisherName,
      screenshots: [],
      categories: [],
      installed: custom.installed,
      installedVersion: custom.installedVersion,
      version: custom.version,
      updateAvailable: false,
      compatible: custom.compatible,
      tilecastRange: custom.tilecastRange,
      license: custom.license,
      digest: custom.digest,
      repository: entry.source.repository,
      external: true,
    };
  }
  return null;
}

/**
 * What the hero and the status card offer as the one primary action. An
 * installed package shows status instead of a disabled button; an
 * incompatible package keeps its action, disabled, so the reason stays
 * attached to something the person tried to do.
 */
export type PrimaryAction =
  | { kind: "none" }
  | { kind: "installed" }
  | { kind: "open"; to: string }
  | { kind: "install"; disabled: boolean }
  | { kind: "review"; disabled: boolean };

export function primaryAction(
  view: PluginDetailViewModel,
  canInstall: boolean,
): PrimaryAction {
  const { plugin } = view;
  if (plugin) {
    if (plugin.installed) {
      return hasStudioRoute(plugin.managementPath)
        ? { kind: "open", to: plugin.managementPath }
        : { kind: "installed" };
    }
    return canInstall && plugin.installable
      ? { kind: "install", disabled: false }
      : { kind: "none" };
  }
  if (view.installed) return { kind: "installed" };
  if (!canInstall) return { kind: "none" };
  const disabled = !view.compatible;
  return view.sourceKind === "marketplace"
    ? { kind: "review", disabled }
    : { kind: "install", disabled };
}

/**
 * What a plugin may do. Included plugins list the behaviors their release
 * declares and the Server services they use; external packages list the
 * reviewed manifest capabilities once this installation has seen them. Null
 * until then.
 */
export function detailCapabilityRows(
  view: PluginDetailViewModel,
  capabilities: PackageCapabilities | undefined | null,
): CapabilityRow[] | null {
  if (view.sourceKind === "included") {
    return [
      ...(view.plugin?.capabilities ?? []).map((label): CapabilityRow => ({
        kind: "behavior",
        label,
      })),
      ...(view.plugin?.services ?? []).map((grant): CapabilityRow => ({
        kind: "service",
        grant,
      })),
    ];
  }
  return capabilities === null ? null : capabilityRows(capabilities);
}

export type CapabilityChange = {
  before: CapabilityRow;
  after: CapabilityRow;
};

/**
 * How an update changes what a package may do. A capability that is
 * present on both sides but differs in its hosts or jobs is a change, not
 * an addition, so a widened host list never hides behind an unchanged row.
 */
export function diffCapabilities(
  before: PackageCapabilities | undefined,
  after: PackageCapabilities | undefined,
): {
  added: CapabilityRow[];
  removed: CapabilityRow[];
  changed: CapabilityChange[];
} {
  const previous = new Map(
    capabilityRows(before).map((row) => [capabilityRowKey(row), row] as const),
  );
  const next = new Map(
    capabilityRows(after).map((row) => [capabilityRowKey(row), row] as const),
  );
  const added: CapabilityRow[] = [];
  const changed: CapabilityChange[] = [];
  for (const [key, row] of next) {
    const old = previous.get(key);
    if (!old) added.push(row);
    else if (JSON.stringify(canonical(old)) !== JSON.stringify(canonical(row)))
      changed.push({ before: old, after: row });
  }
  const removed = [...previous]
    .filter(([key]) => !next.has(key))
    .map(([, row]) => row);
  return { added, removed, changed };
}

function canonical(row: CapabilityRow): CapabilityRow {
  if (row.kind === "realtime") {
    return {
      kind: "realtime",
      jobs: [...row.jobs].sort((a, b) => a.id.localeCompare(b.id)),
    };
  }
  if (row.kind === "network") {
    return { kind: "network", hosts: [...row.hosts].sort() };
  }
  if (row.kind === "background") {
    return {
      kind: "background",
      jobs: [...row.jobs].sort((a, b) => a.id.localeCompare(b.id)),
    };
  }
  if (row.kind === "service") {
    return {
      kind: "service",
      grant: {
        ...row.grant,
        operations: [...row.grant.operations].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
      },
    };
  }
  return row;
}

/** Nicer job names than the manifest id: `refresh-scores` reads "Refresh scores". */
export function jobName(id: string) {
  return contributionName(id);
}
