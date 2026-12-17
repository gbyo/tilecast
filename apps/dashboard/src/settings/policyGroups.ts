// The groups of Studio's Player settings editor. The Server reads the same
// groups, through a generated manifest, to build the native Player settings
// of the iOS app (see policyNativeLabels.test.ts), so there is one grouping.

export type PolicyGroupTitleKey =
  | "policies.groups.playback.title"
  | "policies.groups.storage.title"
  | "policies.groups.sync.title"
  | "policies.groups.websites.title"
  | "policies.groups.reliability.title"
  | "policies.groups.power.title"
  | "policies.groups.accessibility.title"
  | "policies.groups.updates.title";
export type PolicyGroupDescriptionKey =
  | "policies.groups.playback.description"
  | "policies.groups.storage.description"
  | "policies.groups.sync.description"
  | "policies.groups.websites.description"
  | "policies.groups.reliability.description"
  | "policies.groups.power.description"
  | "policies.groups.accessibility.description"
  | "policies.groups.updates.description";

// Group headings hold translation keys, never rendered text. The titleKey
// doubles as the stable identifier for expansion state.
export const dedicatedPolicyKeys = new Set(["edge.airplay.beta_enabled"]);

export const policyGroups: {
  titleKey: PolicyGroupTitleKey;
  descriptionKey: PolicyGroupDescriptionKey;
  prefixes: readonly string[];
}[] = [
  {
    titleKey: "policies.groups.playback.title",
    descriptionKey: "policies.groups.playback.description",
    prefixes: ["player.playback."],
  },
  {
    titleKey: "policies.groups.storage.title",
    descriptionKey: "policies.groups.storage.description",
    prefixes: ["player.cache.", "player.download."],
  },
  {
    titleKey: "policies.groups.sync.title",
    descriptionKey: "policies.groups.sync.description",
    prefixes: ["player.sync.", "player.identify."],
  },
  {
    titleKey: "policies.groups.websites.title",
    descriptionKey: "policies.groups.websites.description",
    prefixes: ["player.website."],
  },
  {
    titleKey: "policies.groups.reliability.title",
    descriptionKey: "policies.groups.reliability.description",
    prefixes: ["reliability.", "managed_kiosk.", "linux_kiosk."],
  },
  {
    titleKey: "policies.groups.power.title",
    descriptionKey: "policies.groups.power.description",
    prefixes: ["power."],
  },
  {
    titleKey: "policies.groups.accessibility.title",
    descriptionKey: "policies.groups.accessibility.description",
    prefixes: ["accessibility."],
  },
  {
    titleKey: "policies.groups.updates.title",
    descriptionKey: "policies.groups.updates.description",
    prefixes: ["player.update."],
  },
];
