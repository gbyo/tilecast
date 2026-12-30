import type { TFunction } from "i18next";
import type { PlayerFamily, PlayerPlatform } from "./api/types";

export type ScreenPlatformFamily =
  "android" | "linux" | "windows" | "macos" | "browser";

/**
 * Narrow an open API family/platform string to the values Studio knows.
 * Unknown values arrive as absent: the contract sets grow with new players,
 * and a release or deployment Studio cannot place on a tab is left out of
 * the lists rather than miscategorized. The server stays authoritative.
 */
export const normalizePlayerPlatform = (
  platform: string,
): PlayerPlatform | undefined =>
  platform === "android" || platform === "linux" || platform === "windows"
    ? platform
    : undefined;

export const normalizePlayerFamily = (
  family: string | undefined,
): PlayerFamily | undefined =>
  family === "android" ||
  family === "electron-linux" ||
  family === "edge" ||
  family === "windows"
    ? family
    : undefined;

type ScreensT = TFunction<"screens", undefined>;
type ReportedPlayer = { platform: string; playerFamily?: string };

export function platformLabel(value: string, t: ScreensT): string {
  const normalized = value.toLowerCase();
  if (normalized === "browser") return t("platform.browser");
  if (normalized === "linux") return t("platform.linux");
  if (normalized === "windows") return t("platform.windows");
  if (normalized === "macos") return t("platform.macos");
  if (normalized.includes("fire")) return t("platform.fireTv");
  if (normalized.includes("google")) return t("platform.googleTv");
  if (normalized.includes("android")) return t("platform.androidTv");
  return value || t("platform.unknown");
}

/**
 * Human-facing Player label for a paired Screen. The OS platform alone cannot
 * distinguish the legacy Electron Linux Player from Tilecast Edge, so prefer
 * the reported Player family. Linux screens that predate Player-family
 * reporting are legacy Electron by definition.
 */
export function screenPlayerLabel(screen: ReportedPlayer, t: ScreensT): string {
  const bucket = screenFleetPlatform(screen);
  if (bucket === "other") {
    return screen.playerFamily || platformLabel(screen.platform, t);
  }
  return fleetPlatformLabel(bucket, t);
}

type FleetPlatform =
  | "edge"
  | "electron-linux"
  | "windows"
  | "macos"
  | "browser"
  | "android-tv"
  | "fire-tv"
  | "google-tv"
  | "other";

export function screenFleetPlatform(screen: ReportedPlayer): FleetPlatform {
  const platform = screen.platform.toLowerCase();
  if (platform === "macos") return platform;
  switch (screen.playerFamily) {
    case "edge":
    case "electron-linux":
    case "windows":
    case "macos":
    case "browser":
      return screen.playerFamily;
    case undefined:
    case "":
      if (platform === "linux") return "electron-linux";
      if (platform === "windows" || platform === "browser") return platform;
      if (!/android|fire|google/.test(platform)) return "other";
      break;
    case "android":
      break;
    default:
      return "other";
  }
  if (platform.includes("fire")) return "fire-tv";
  if (platform.includes("google")) return "google-tv";
  return "android-tv";
}

export function fleetPlatformLabel(value: string, t: ScreensT): string {
  if (value === "edge") return t("platform.edge");
  if (value === "electron-linux") return t("platform.legacyLinux");
  if (value === "other") return t("platform.other");
  return platformLabel(value, t);
}

export function screenMatchesFleetPlatform(
  value: string,
  screen: ReportedPlayer,
): boolean {
  if (!value) return true;
  const platform = screen.platform.toLowerCase();
  const bucket = screenFleetPlatform(screen);
  // Older saved preferences used OS platform, including one Linux option.
  if (value === "linux") return platform === "linux";
  if (value === "android")
    return ["android-tv", "fire-tv", "google-tv"].includes(bucket);
  return (
    value === bucket ||
    (bucket === "other" && !screen.playerFamily && value === platform)
  );
}

// Screens report a specific platform string ("fire-tv", "android-tv",
// "linux", "windows", "macos", "browser", …). Legacy unknown native
// platforms retain their Android mapping.
export function screenPlatformFamily(platform: string): ScreenPlatformFamily {
  switch (platform) {
    case "browser":
    case "linux":
    case "windows":
    case "macos":
      return platform;
    default:
      return "android";
  }
}

export const isAndroidScreen = (platform: string) =>
  screenPlatformFamily(platform) === "android";

/**
 * The Player Updates tabs: one per release family. `linux` is the Electron
 * Linux Player (its URL value predates Tilecast Edge), `edge` is Tilecast
 * Edge and `windows` is the Windows Player. A screen belongs to the family
 * its player reported, and otherwise to the one its platform always meant —
 * the server applies the same rule when it resolves deployment targets.
 */
export type UpdateFamilyTab = "android" | "linux" | "edge" | "windows";

const tabOfFamily = (family?: string): UpdateFamilyTab | undefined =>
  family === "edge"
    ? "edge"
    : family === "windows"
      ? "windows"
      : family === "electron-linux"
        ? "linux"
        : family === "android"
          ? "android"
          : undefined;

export const screenUpdateTab = (
  screen: ReportedPlayer,
): UpdateFamilyTab | undefined => {
  if (screen.platform === "browser" || screen.platform === "macos")
    return undefined;
  if (screen.playerFamily) return tabOfFamily(screen.playerFamily);
  const family = screenPlatformFamily(screen.platform);
  return family === "linux" ? "linux" : tabOfFamily(family);
};

export const releaseUpdateTab = (release: {
  platform: string;
  playerFamily?: string;
}): UpdateFamilyTab =>
  tabOfFamily(release.playerFamily) ??
  (release.platform === "linux"
    ? "linux"
    : release.platform === "windows"
      ? "windows"
      : "android");
