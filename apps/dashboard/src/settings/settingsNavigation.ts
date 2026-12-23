import type { LucideIcon } from "lucide-react";
import type { Capability } from "../auth/capabilities";
import {
  Accessibility,
  Archive,
  ArrowLeftRight,
  BellRing,
  Building2,
  CalendarClock,
  Camera,
  ClipboardCheck,
  DatabaseBackup,
  DownloadCloud,
  Gauge,
  Globe,
  HardDrive,
  HeartPulse,
  Image,
  KeyRound,
  Network,
  LifeBuoy,
  Mail,
  MapPin,
  PackageCheck,
  Palette,
  Play,
  Power,
  Router,
  ShieldCheck,
  Siren,
  SlidersHorizontal,
  Type,
  UserCog,
  Users,
  Wifi,
  Wrench,
} from "lucide-react";
export type SettingsSectionId =
  | "general"
  | "branding"
  | "fonts"
  | "users"
  | "roles"
  | "locations"
  | "playback"
  | "media"
  | "websites"
  | "scheduling"
  | "reliability"
  | "power"
  | "accessibility"
  | "player-updates"
  | "presentation-networks"
  | "takeover"
  | "retention"
  | "backups"
  | "notifications"
  | "integrations"
  | "content-review"
  | "snapshots"
  | "system"
  | "system-network"
  | "system-updates"
  | "system-storage"
  | "system-performance"
  | "system-email"
  | "system-diagnostics"
  | "import-export"
  | "security"
  | "preferences"
  | "dependency-graph";
export type SettingsNavigationGroupId =
  "organization" | "content" | "players" | "operations" | "system" | "tools";
export type SettingsNavigationItem = {
  id: SettingsSectionId;
  /**
   * English route metadata for App.tsx breadcrumbs and command-palette
   * search, which live outside the settings namespace. On-screen labels use
   * labelKey so Settings follows language changes.
   */
  label: string;
  labelKey: `nav.items.${SettingsSectionId}`;
  path: string;
  /**
   * The section is offered to an account holding at least one of these. It
   * also guards the route, so a typed address cannot reach a section the
   * account cannot see.
   */
  capabilities: readonly Capability[];
  /** A native host may take a full-page screenshot of the section. */
  fullPageCapture?: boolean;
};
export type SettingsNavigationGroup = {
  label: string;
  labelKey: `nav.groups.${SettingsNavigationGroupId}`;
  items: SettingsNavigationItem[];
};
// Installation settings are open to read for anyone who works with the
// fleet or manages settings, which is every built-in role. A role without
// either, such as a Media-only role, does not see installation Settings.
const installationReaders: readonly Capability[] = [
  "settings.manage",
  "screen.read",
];

const systemManagers: readonly Capability[] = ["system.manage"];

// Labels stay function arguments (never rendered text in this file) so the
// display keys below are the only translation source.
function item(
  id: SettingsSectionId,
  label: string,
  path: string,
  capabilities: readonly Capability[] = installationReaders,
): SettingsNavigationItem {
  return { id, label, labelKey: `nav.items.${id}`, path, capabilities };
}
function capturable(entry: SettingsNavigationItem): SettingsNavigationItem {
  return { ...entry, fullPageCapture: true };
}
function group(
  id: SettingsNavigationGroupId,
  label: string,
  items: SettingsNavigationItem[],
): SettingsNavigationGroup {
  return { label, labelKey: `nav.groups.${id}`, items };
}
export const settingsNavigation: SettingsNavigationGroup[] = [
  group("organization", "Organization", [
    item("general", "General", "general"),
    item("branding", "Branding", "branding"),
    item("fonts", "Fonts", "fonts"),
    item("users", "Users", "users", ["users.manage"]),
    item("roles", "Roles", "roles", ["users.manage", "roles.manage"]),
    item("security", "Sign-in security", "security"),
    item("locations", "Locations", "locations"),
  ]),
  group("content", "Content and playback", [
    item("playback", "Playback", "player/playback"),
    item("media", "Media", "content/media"),
    item("websites", "Websites", "content/websites"),
    item("scheduling", "Scheduling", "content/scheduling"),
    item("content-review", "Content review", "content-review"),
  ]),
  group("players", "Player management", [
    item("reliability", "Reliability and kiosk", "player/reliability"),
    item("power", "Active hours and power", "player/power"),
    item("accessibility", "Accessibility control", "player/accessibility"),
    // Deployments and diagnostics are operational records a person may
    // share as a full-page screenshot. They show no secret.
    capturable(item("player-updates", "Player updates", "player/updates")),
    item(
      "presentation-networks",
      "Presentation Networks",
      "player/presentation-networks",
      ["screen.networks.manage"],
    ),
  ]),
  group("operations", "Operations", [
    item("takeover", "Takeovers and commands", "operations/takeover"),
    item("retention", "Data retention", "operations/retention"),
    item("notifications", "Notifications", "operations/notifications"),
    item("snapshots", "Snapshot history", "snapshots"),
    item("integrations", "Integration tokens", "integrations"),
    item("import-export", "Import and export", "import-export"),
  ]),
  // The installation itself. Every page needs system.manage, which the
  // Server also enforces; Backup and restore keeps its own boundary.
  group("system", "System", [
    item("system", "Overview", "system", systemManagers),
    item("system-network", "Network", "system/network", systemManagers),
    item("system-updates", "Updates", "system/updates", systemManagers),
    item("system-storage", "Storage", "system/storage", systemManagers),
    item(
      "system-performance",
      "Performance",
      "system/performance",
      systemManagers,
    ),
    item("backups", "Backup and restore", "operations/backups"),
    item("system-email", "Email", "system/email", systemManagers),
    capturable(
      item(
        "system-diagnostics",
        "Diagnostics and repairs",
        "system/diagnostics",
        systemManagers,
      ),
    ),
  ]),
  group("tools", "System tools", [
    item("dependency-graph", "Dependency Explorer", "dependency-graph", [
      "plugins.use",
    ]),
  ]),
];
export const settingsItems = settingsNavigation.flatMap((group) => group.items);
/** Settings is offered to an account that can see at least one section. */
export const settingsCapabilities: readonly Capability[] = [
  ...new Set(settingsItems.flatMap((entry) => entry.capabilities)),
];
export function sectionFromPath(pathname: string): SettingsSectionId {
  const suffix = pathname.replace(/^\/settings\/?/, "").replace(/\/$/, "");
  return settingsItems.find((item) => item.path === suffix)?.id ?? "general";
}
export const sectionDetails: Record<
  SettingsSectionId,
  {
    titleKey: `nav.sections.${SettingsSectionId}.title`;
    descriptionKey: `nav.sections.${SettingsSectionId}.description`;
    icon: LucideIcon;
    /**
     * A spatial tool that needs the full content width. Its section list
     * moves into a Sheet instead of a permanent column.
     */
    workspace?: boolean;
  }
> = {
  general: {
    icon: Building2,
    titleKey: "nav.sections.general.title",
    descriptionKey: "nav.sections.general.description",
  },
  branding: {
    icon: Palette,
    titleKey: "nav.sections.branding.title",
    descriptionKey: "nav.sections.branding.description",
  },
  fonts: {
    icon: Type,
    titleKey: "nav.sections.fonts.title",
    descriptionKey: "nav.sections.fonts.description",
  },
  users: {
    icon: Users,
    titleKey: "nav.sections.users.title",
    descriptionKey: "nav.sections.users.description",
  },
  roles: {
    icon: UserCog,
    titleKey: "nav.sections.roles.title",
    descriptionKey: "nav.sections.roles.description",
  },
  security: {
    icon: ShieldCheck,
    titleKey: "nav.sections.security.title",
    descriptionKey: "nav.sections.security.description",
  },
  locations: {
    icon: MapPin,
    titleKey: "nav.sections.locations.title",
    descriptionKey: "nav.sections.locations.description",
  },
  playback: {
    icon: Play,
    titleKey: "nav.sections.playback.title",
    descriptionKey: "nav.sections.playback.description",
  },
  media: {
    icon: Image,
    titleKey: "nav.sections.media.title",
    descriptionKey: "nav.sections.media.description",
  },
  websites: {
    icon: Globe,
    titleKey: "nav.sections.websites.title",
    descriptionKey: "nav.sections.websites.description",
  },
  scheduling: {
    icon: CalendarClock,
    titleKey: "nav.sections.scheduling.title",
    descriptionKey: "nav.sections.scheduling.description",
  },
  reliability: {
    icon: LifeBuoy,
    titleKey: "nav.sections.reliability.title",
    descriptionKey: "nav.sections.reliability.description",
  },
  power: {
    icon: Power,
    titleKey: "nav.sections.power.title",
    descriptionKey: "nav.sections.power.description",
  },
  accessibility: {
    icon: Accessibility,
    titleKey: "nav.sections.accessibility.title",
    descriptionKey: "nav.sections.accessibility.description",
  },
  "player-updates": {
    icon: DownloadCloud,
    workspace: true,
    titleKey: "nav.sections.player-updates.title",
    descriptionKey: "nav.sections.player-updates.description",
  },
  "presentation-networks": {
    icon: Wifi,
    titleKey: "nav.sections.presentation-networks.title",
    descriptionKey: "nav.sections.presentation-networks.description",
  },
  takeover: {
    icon: Siren,
    titleKey: "nav.sections.takeover.title",
    descriptionKey: "nav.sections.takeover.description",
  },
  retention: {
    icon: Archive,
    titleKey: "nav.sections.retention.title",
    descriptionKey: "nav.sections.retention.description",
  },
  backups: {
    icon: DatabaseBackup,
    titleKey: "nav.sections.backups.title",
    descriptionKey: "nav.sections.backups.description",
  },
  notifications: {
    icon: BellRing,
    titleKey: "nav.sections.notifications.title",
    descriptionKey: "nav.sections.notifications.description",
  },
  system: {
    icon: HeartPulse,
    titleKey: "nav.sections.system.title",
    descriptionKey: "nav.sections.system.description",
  },
  "system-network": {
    icon: Router,
    titleKey: "nav.sections.system-network.title",
    descriptionKey: "nav.sections.system-network.description",
  },
  "system-updates": {
    icon: PackageCheck,
    titleKey: "nav.sections.system-updates.title",
    descriptionKey: "nav.sections.system-updates.description",
  },
  "system-storage": {
    icon: HardDrive,
    titleKey: "nav.sections.system-storage.title",
    descriptionKey: "nav.sections.system-storage.description",
  },
  "system-performance": {
    icon: Gauge,
    titleKey: "nav.sections.system-performance.title",
    descriptionKey: "nav.sections.system-performance.description",
  },
  "system-email": {
    icon: Mail,
    titleKey: "nav.sections.system-email.title",
    descriptionKey: "nav.sections.system-email.description",
  },
  "system-diagnostics": {
    icon: Wrench,
    titleKey: "nav.sections.system-diagnostics.title",
    descriptionKey: "nav.sections.system-diagnostics.description",
  },
  "content-review": {
    icon: ClipboardCheck,
    titleKey: "nav.sections.content-review.title",
    descriptionKey: "nav.sections.content-review.description",
  },
  snapshots: {
    icon: Camera,
    titleKey: "nav.sections.snapshots.title",
    descriptionKey: "nav.sections.snapshots.description",
  },
  integrations: {
    icon: KeyRound,
    titleKey: "nav.sections.integrations.title",
    descriptionKey: "nav.sections.integrations.description",
  },
  "import-export": {
    icon: ArrowLeftRight,
    titleKey: "nav.sections.import-export.title",
    descriptionKey: "nav.sections.import-export.description",
  },
  "dependency-graph": {
    icon: Network,
    titleKey: "nav.sections.dependency-graph.title",
    descriptionKey: "nav.sections.dependency-graph.description",
    workspace: true,
  },
  preferences: {
    icon: SlidersHorizontal,
    titleKey: "nav.sections.preferences.title",
    descriptionKey: "nav.sections.preferences.description",
  },
};

/**
 * The Settings sections an account can see, in navigation order. Groups with
 * no visible section are dropped.
 */
export function visibleSettingsNavigation(
  canAny: (...capabilities: readonly Capability[]) => boolean,
): SettingsNavigationGroup[] {
  return settingsNavigation
    .map((entry) => ({
      ...entry,
      items: entry.items.filter((section) => canAny(...section.capabilities)),
    }))
    .filter((entry) => entry.items.length > 0);
}
