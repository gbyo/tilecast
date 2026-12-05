import type { PluginManifestV3 } from "@tilecast/plugin-sdk/manifest";

/** Whether the host generates a Moderation page for a plugin. */
export const hasModerationPage = (manifest: PluginManifestV3) =>
  (manifest.moderation ?? []).length > 0;

/** The states a reviewer can list, pending first. */
export const moderationStates = [
  "pending",
  "approved",
  "rejected",
  "taken_down",
  "expired",
  "withdrawn",
] as const;
