import type { CapabilityDefinition, CapabilityGroup } from "../../api/types";

/** The groups in the order the role editor presents them. */
export const capabilityGroupOrder: readonly CapabilityGroup[] = [
  "media",
  "widgets",
  "dataSources",
  "playlists",
  "layouts",
  "campaigns",
  "review",
  "screens",
  "schedules",
  "activity",
  "plugins",
  "administration",
  "plugin",
];

/** One group of the role editor: a core area, or one plugin. */
export type CapabilityCatalogGroup = {
  id: string;
  group: CapabilityGroup;
  /** Set for a plugin's capabilities. */
  plugin?: { id: string; name: string };
  items: CapabilityDefinition[];
};

/**
 * The catalog grouped for display, keeping the server's order inside each.
 * Plugin capabilities come last, one group for each plugin.
 */
export function groupCatalog(
  catalog: readonly CapabilityDefinition[],
): CapabilityCatalogGroup[] {
  const core = capabilityGroupOrder
    .filter((group) => group !== "plugin")
    .map((group) => ({
      id: group,
      group,
      items: catalog.filter((definition) => definition.group === group),
    }));
  const plugins = new Map<string, CapabilityCatalogGroup>();
  for (const definition of catalog) {
    if (definition.group !== "plugin" || !definition.plugin) continue;
    const entry = plugins.get(definition.plugin) ?? {
      id: `plugin:${definition.plugin}`,
      group: "plugin" as const,
      plugin: {
        id: definition.plugin,
        name: definition.pluginName || definition.plugin,
      },
      items: [],
    };
    entry.items.push(definition);
    plugins.set(definition.plugin, entry);
  }
  return [...core, ...plugins.values()].filter(
    (entry) => entry.items.length > 0,
  );
}

/**
 * Turns a capability on or off and keeps the set consistent: turning one on
 * also turns on what it requires (upload needs view), and turning one off
 * also turns off everything that requires it. The server refuses an
 * inconsistent set, so the editor never offers one.
 */
export function toggleCapability(
  catalog: readonly CapabilityDefinition[],
  selected: ReadonlySet<string>,
  key: string,
  on: boolean,
): Set<string> {
  const next = new Set(selected);
  const byKey = new Map(
    catalog.map((definition) => [definition.key, definition]),
  );
  if (on) {
    // Walk prerequisites that are already selected too: a pending grant is
    // selected without its own prerequisites.
    const visited = new Set<string>();
    const add = (value: string) => {
      if (visited.has(value)) return;
      visited.add(value);
      next.add(value);
      byKey.get(value)?.requires.forEach(add);
    };
    add(key);
    return next;
  }
  const remove = (value: string) => {
    if (!next.has(value)) return;
    next.delete(value);
    for (const definition of catalog) {
      if (definition.requires.includes(value)) remove(definition.key);
    }
  };
  remove(key);
  return next;
}

/**
 * Whether a capability can be turned on here: it must be grantable by the
 * signed-in account, and so must everything it would pull in.
 */
export function canSelect(
  catalog: readonly CapabilityDefinition[],
  key: string,
): boolean {
  const byKey = new Map(
    catalog.map((definition) => [definition.key, definition]),
  );
  const seen = new Set<string>();
  const ok = (value: string): boolean => {
    if (seen.has(value)) return true;
    seen.add(value);
    const definition = byKey.get(value);
    return Boolean(
      definition?.grantable &&
      definition.requires.every((requirement) => ok(requirement)),
    );
  };
  return ok(key);
}

/** The capabilities of a set the editor may keep when copying a role. */
export function grantableSubset(
  catalog: readonly CapabilityDefinition[],
  capabilities: readonly string[],
): Set<string> {
  let next = new Set<string>();
  for (const key of capabilities) {
    if (canSelect(catalog, key))
      next = toggleCapability(catalog, next, key, true);
  }
  return next;
}

/**
 * Adds saved grants that wait for a prerequisite, without the prerequisite:
 * turning that on would give the role's members new access on a save that
 * did not ask for it. Only keys the signed-in account may grant are kept.
 */
export function withPending(
  selected: ReadonlySet<string>,
  catalog: readonly CapabilityDefinition[],
  pending: readonly string[],
): Set<string> {
  const next = new Set(selected);
  const grantable = new Set(
    catalog
      .filter((definition) => definition.grantable)
      .map((definition) => definition.key),
  );
  for (const key of pending) if (grantable.has(key)) next.add(key);
  return next;
}

/** A capability key as a translation path segment. */
export function capabilityMessageKey(key: string): string {
  return key.replaceAll(".", "_");
}

/**
 * The group a capability belongs to, from its key. The role editor reads the
 * server catalog; summaries that only have a role's capability list use this.
 */
export function capabilityGroupOf(key: string): CapabilityGroup {
  const prefix = key.split(".")[0];
  switch (prefix) {
    case "media":
      return "media";
    case "widget":
      return "widgets";
    case "datasource":
      return "dataSources";
    case "playlist":
      return "playlists";
    case "layout":
      return "layouts";
    case "campaign":
      return "campaigns";
    case "content":
      return "review";
    case "screen":
      return "screens";
    case "schedule":
      return "schedules";
    case "activity":
      return "activity";
    case "plugins":
      return "plugins";
    case "plugin":
      return "plugin";
    default:
      return "administration";
  }
}
