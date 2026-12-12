import { queryOptions } from "@tanstack/react-query";
import { api } from "../api/client";
import { archivedScreens } from "../api/archivedScreens";
import { getScreenPlaybackPlan } from "../api/domains/playbackPlan";
import type { AuthStatus, Screen } from "../api/types";
import { hasCapability } from "../auth/capabilities";

export const SCREEN_STATUS_REFRESH_MS = 10_000;

/** A separate display cannot use the Server's own loopback address. */
export function isLoopbackAddress(address: string) {
  try {
    const hostname = new URL(address).hostname.replace(/\.$/, "");
    return (
      hostname === "localhost" ||
      hostname.endsWith(".localhost") ||
      hostname === "[::1]" ||
      /^127(?:\.\d+){3}$/.test(hostname)
    );
  } catch {
    return false;
  }
}

/** Approval can precede enrollment. Prefer a paired Player over a pending one. */
export function firstSetupScreen(screens: readonly Screen[]) {
  return (
    screens.find(
      (screen) =>
        screen.hasActiveCredential &&
        screen.status !== "awaiting_player" &&
        screen.status !== "revoked" &&
        screen.status !== "disabled",
    ) ?? screens.find((screen) => screen.status === "awaiting_player")
  );
}

/** The account may change screen settings, commands, and maintenance. */
export const canManageScreens = (status?: AuthStatus) =>
  hasCapability(status, "screen.manage");

/** The account may approve new players and revoke their credentials. */
export const canPairScreens = (status?: AuthStatus) =>
  hasCapability(status, "screen.pair");

/** The account may choose what plays: assignments, takeovers, AirPlay. */
export const canAssignScreens = (status?: AuthStatus) =>
  hasCapability(status, "screen.assign");

// Preserve the released keys while consumers migrate to this owner. The
// root also remains the prefix for fleet-wide mutation invalidation.
export const screenKeys = {
  all: ["screens"] as const,
  list: () => screenKeys.all,
  archive: () => [...screenKeys.all, "archive"] as const,
  detail: (id: string) => [...screenKeys.all, id] as const,
  assignment: (id: string) =>
    [...screenKeys.detail(id), "playlist-assignment"] as const,
  playbackPlan: (id: string, at?: string) =>
    [...screenKeys.detail(id), "playback-plan", at ?? "now"] as const,
  commands: (id: string) => [...screenKeys.detail(id), "commands"] as const,
  reliability: (id: string) =>
    [...screenKeys.detail(id), "reliability"] as const,
  playerHistory: (id: string) =>
    [...screenKeys.detail(id), "player-history"] as const,
  pendingPairings: () => [...screenKeys.all, "pairing", "pending"] as const,
  replacementOptions: () =>
    [...screenKeys.all, "pairing-replacement-options"] as const,
  preview: (id: string) => ["screen-preview", id] as const,
  previewCard: (id: string) => ["screen-preview-card", id] as const,
};

export const screenQueries = {
  playbackPlan: (id: string, at?: string) =>
    queryOptions({
      queryKey: screenKeys.playbackPlan(id, at),
      queryFn: ({ signal }) => getScreenPlaybackPlan(id, { at, signal }),
      refetchInterval: at === undefined ? SCREEN_STATUS_REFRESH_MS : false,
    }),
  list: () =>
    queryOptions({ queryKey: screenKeys.list(), queryFn: api.screens }),
  archive: () =>
    queryOptions({ queryKey: screenKeys.archive(), queryFn: archivedScreens }),
  detail: (id: string) =>
    queryOptions({
      queryKey: screenKeys.detail(id),
      queryFn: () => api.screen(id),
    }),
  assignment: (id: string) =>
    queryOptions({
      queryKey: screenKeys.assignment(id),
      queryFn: () => api.playlistAssignment(id),
    }),
  commands: (id: string) =>
    queryOptions({
      queryKey: screenKeys.commands(id),
      queryFn: () => api.screenCommands(id),
    }),
  reliability: (id: string) =>
    queryOptions({
      queryKey: screenKeys.reliability(id),
      queryFn: () => api.screenReliability(id),
    }),
  playerHistory: (id: string) =>
    queryOptions({
      queryKey: screenKeys.playerHistory(id),
      queryFn: () => api.screenPlayerHistory(id),
    }),
  pendingPairings: () =>
    queryOptions({
      queryKey: screenKeys.pendingPairings(),
      queryFn: api.pendingPairings,
    }),
  replacementOptions: () =>
    queryOptions({
      queryKey: screenKeys.replacementOptions(),
      queryFn: api.screens,
    }),
  preview: (id: string) =>
    queryOptions({
      queryKey: screenKeys.preview(id),
      queryFn: () => api.screenPreview(id),
    }),
  previewCard: (id: string) =>
    queryOptions({
      queryKey: screenKeys.previewCard(id),
      queryFn: () => api.screenPreview(id),
    }),
};
