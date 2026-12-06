import type {
  Screen,
  UpdateRecommendation,
  ContentHealthReport,
  BackupList,
} from "../api/types";
import { screenFleetPlatform } from "../playerPlatform";
import type { AttentionItem } from "../components/overview/attention";

export type GuidanceId =
  | "legacy"
  | "updates"
  | "backups"
  | "https"
  | "unassigned"
  | "groups"
  | "playback";
export type GuidanceItem = {
  id: GuidanceId;
  path: string;
  count?: number;
  subject: string;
};

export function legacyScreen(screen: Screen) {
  // Newly enrolled Linux devices do not report their family until heartbeat.
  return (
    screen.enabled &&
    screen.hasActiveCredential &&
    (screen.playerFamily === "electron-linux" ||
      (Boolean(screen.lastContactAt) &&
        screenFleetPlatform(screen) === "electron-linux"))
  );
}

export function deriveGuidance({
  screens,
  updates,
  backups,
  contentHealth,
  attention,
  insecure,
  canManage,
  canAssign,
  canUpdate,
  canActivity,
  groupCount,
  now,
}: {
  screens: readonly Screen[];
  updates?: readonly UpdateRecommendation[];
  backups?: BackupList;
  contentHealth?: ContentHealthReport;
  attention: readonly AttentionItem[];
  insecure: boolean;
  canManage: boolean;
  canAssign: boolean;
  canUpdate: boolean;
  canActivity: boolean;
  groupCount?: number;
  now: number;
}): GuidanceItem[] {
  const result: GuidanceItem[] = [];
  const active = screens.filter((s) => s.enabled && s.hasActiveCredential);
  const ids = new Set(active.map((s) => s.id));
  const add = (id: GuidanceId, path: string, affected: string[]) => {
    if (affected.length)
      result.push({
        id,
        path,
        count: affected.length,
        subject: affected.sort().join(","),
      });
  };
  const legacy = active.filter(legacyScreen);
  if (canManage)
    add(
      "legacy",
      legacy.length === 1
        ? `/screens/${legacy[0]!.id}?panel=diagnostics&section=device`
        : "/screens?platform=electron-linux",
      legacy.map((s) => s.id),
    );
  if (canUpdate && updates)
    add(
      "updates",
      "/settings/player/updates",
      updates
        .filter((u) => u.status === "available" && ids.has(u.screenId))
        .map((u) => `${u.screenId}:${u.releaseId ?? ""}`),
    );
  if (backups) {
    const last = backups.lastSuccessful;
    const age = last ? now - Date.parse(last.createdAt) : Infinity;
    if (
      !backups.currentJob &&
      (!last || age > 7 * 86_400_000 || !backups.schedule.nextRunAt)
    ) {
      result.push({
        id: "backups",
        path: "/settings/operations/backups",
        subject: last?.id ?? "none",
      });
    }
  }
  if (insecure)
    result.push({
      id: "https",
      path: "/settings/system/network",
      subject: "http",
    });
  const unassigned =
    contentHealth?.unassignedScreens.filter((s) => ids.has(s.id)) ?? [];
  if (canAssign)
    add(
      "unassigned",
      unassigned.length === 1 ? `/screens/${unassigned[0]!.id}` : "/screens",
      unassigned.map((s) => s.id),
    );
  if (canActivity)
    add(
      "playback",
      "/activity",
      attention
        .filter(
          (i) =>
            ids.has(i.screen.id) &&
            i.reasons.some(
              (r) => r.kind === "incident" && r.incidentType === "playback",
            ),
        )
        .map((i) => i.screen.id),
    );
  if (canManage && groupCount === 0) {
    const assigned = active.filter((s) => s.nowPlayingName && !s.syncGroupId);
    // An observed shared name is a hint, not evidence of identical assignments.
    const repeated = assigned.filter((s) =>
      assigned.some(
        (other) =>
          other.id !== s.id &&
          other.nowPlayingName === s.nowPlayingName &&
          other.nowPlayingType === s.nowPlayingType,
      ),
    );
    if (repeated.length >= 2)
      add(
        "groups",
        "/groups",
        repeated.map((s) => s.id),
      );
  }
  return result;
}
