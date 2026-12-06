/// <reference types="vite/client" />
/**
 * Build-time discovery of bundled Player plugins. Vite resolves both globs
 * when the runtime is built, so plugins/<name>/runtime/index.ts is all a
 * plugin adds; nothing is downloaded or loaded at run time.
 *
 * Plugin API v1 is retired: every bundled plugin declares a Player
 * contribution, which `discoverPlayerPlugins` pairs with its module. A
 * plugin that does not agree with its manifest is left out with a
 * diagnostic, and the runtime tests fail on any diagnostic.
 */
import type { PluginManifestInput } from "@tilecast/plugin-sdk/manifest";
import type { AnyPlayerPluginDefinition } from "@tilecast/plugin-sdk/player";
import type { RuntimePluginDefinition } from "@tilecast/plugin-sdk/runtime";
import {
  discoverPlayerPlugins,
  type PlayerDiscovery,
} from "./player-discovery";

/**
 * A surface-only definition the surface host can run directly. No bundled
 * plugin supplies one since Plugin API v1 was retired; the host's own tests
 * use it to exercise arbitration.
 */
export interface DiscoveredRuntimePlugin {
  /** Directory below plugins/. */
  dir: string;
  definition: RuntimePluginDefinition;
}

export type ManifestModules = Record<string, PluginManifestInput>;
export type RuntimeModules = Record<
  string,
  { default?: RuntimePluginDefinition | AnyPlayerPluginDefinition }
>;

export function directoryOf(path: string): string {
  const match = /\/plugins\/([^/]+)\//.exec(path);
  if (!match?.[1]) throw new Error(`not a plugin path: ${path}`);
  return match[1];
}

const bundledManifests = import.meta.glob<PluginManifestInput>(
  "../../../../plugins/*/tilecast.plugin.json",
  { eager: true, import: "default" },
);
const bundledModules: RuntimeModules = import.meta.glob(
  "../../../../plugins/*/runtime/index.ts",
  { eager: true },
);

export const playerDiscovery: PlayerDiscovery = discoverPlayerPlugins(
  bundledManifests,
  bundledModules,
);
