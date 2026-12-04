import type { PluginManifestV3 } from "@tilecast/plugin-sdk/manifest";

/** Whether the host generates a Links page for a plugin. */
export const hasLinksPage = (manifest: PluginManifestV3) =>
  (manifest.links ?? []).length > 0;

/** Approving origins and deleting links needs the core capability. */
export const manageLinksCapability = "plugins.manage";
