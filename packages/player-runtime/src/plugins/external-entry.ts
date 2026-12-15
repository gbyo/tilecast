/**
 * Pure validation of external Plugin manifest entries and their frame
 * grants (docs/external-player-plugins.md). It has no DOM or plugin SDK
 * dependency, so the surface host and the shared projection, which plans
 * the frames a host prepares, accept exactly the same entries.
 */
import type {
  ExternalRuntimePluginV1,
  PluginFrameBindingV1,
  PluginSurfaceTier,
} from "../host/contract";

/** The external surface tiers. Arbitration order lives in claims.ts. */
const TIERS: readonly PluginSurfaceTier[] = [
  "emergency",
  "live",
  "scheduled",
  "ambient",
];
export const PLUGIN_SURFACE_PROTOCOL = "tilecast.plugin.surface/1";
const SLOTS: readonly string[] = [
  "strip.top",
  "strip.bottom",
  "corner.top-left",
  "corner.top-right",
  "corner.bottom-left",
  "corner.bottom-right",
  "overlay",
];
const HEX = /^[a-f0-9]{64}$/;
const PACKAGE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;

/** Bound the clone before serialization, including depth and collection size. */
export function boundedPluginJSON(value: unknown, maxBytes: number): boolean {
  let nodes = 0;
  const seen = new Set<object>();
  function visit(item: unknown, depth: number): boolean {
    if (++nodes > 2048 || depth > 16) return false;
    if (item === null || typeof item === "boolean" || typeof item === "string")
      return true;
    if (typeof item === "number") return Number.isFinite(item);
    if (typeof item !== "object" || seen.has(item)) return false;
    seen.add(item);
    if (
      !Array.isArray(item) &&
      Object.getPrototypeOf(item) !== Object.prototype &&
      Object.getPrototypeOf(item) !== null
    )
      return false;
    const entries = Object.entries(item);
    if (entries.length > 2048) return false;
    return entries.every(([, child]) => visit(child, depth + 1));
  }
  try {
    return (
      visit(value, 0) &&
      new TextEncoder().encode(JSON.stringify(value)).length <= maxBytes
    );
  } catch {
    return false;
  }
}

export function parseExternalEntry(
  value: unknown,
  now: number,
): ExternalRuntimePluginV1 | null {
  if (
    !boundedPluginJSON(value, 32 * 1024) ||
    !value ||
    typeof value !== "object"
  )
    return null;
  const entry = value as ExternalRuntimePluginV1;
  const pkg = entry.package;
  if (
    entry.type !== "external_plugin" ||
    entry.version !== 1 ||
    !Number.isInteger(entry.definitionVersion) ||
    entry.definitionVersion < 1 ||
    entry.definitionVersion > 1_000_000 ||
    !pkg ||
    typeof pkg.packageId !== "string" ||
    pkg.packageId.length > 128 ||
    !PACKAGE.test(pkg.packageId) ||
    typeof pkg.packageDigest !== "string" ||
    !/^sha256:[a-f0-9]{64}$/.test(pkg.packageDigest) ||
    typeof entry.id !== "string" ||
    entry.id.length > 128 ||
    pkg.contributionId !== entry.id ||
    !entry.id.startsWith(`${pkg.packageId}.`) ||
    !/^[a-z][a-z0-9_]{0,79}$/.test(entry.id.slice(pkg.packageId.length + 1)) ||
    !pkg.frame ||
    typeof pkg.frame.sha256 !== "string" ||
    !HEX.test(pkg.frame.sha256) ||
    !Number.isInteger(pkg.frame.fileSize) ||
    pkg.frame.fileSize < 1 ||
    pkg.frame.fileSize > 1_114_112 ||
    !entry.runtime ||
    !TIERS.includes(entry.runtime.tier) ||
    !Array.isArray(entry.runtime.surfaces) ||
    entry.runtime.surfaces.length < 1 ||
    entry.runtime.surfaces.length > 7 ||
    new Set(entry.runtime.surfaces).size !== entry.runtime.surfaces.length ||
    !entry.runtime.surfaces.every((slot) => SLOTS.includes(slot)) ||
    !entry.state ||
    typeof entry.state !== "object" ||
    Array.isArray(entry.state) ||
    !boundedPluginJSON(entry.state, 16 * 1024)
  )
    return null;
  if (typeof entry.validUntil !== "string") return null;
  const deadline = Date.parse(entry.validUntil);
  if (!Number.isFinite(deadline) || deadline <= now || deadline > now + 300_000)
    return null;
  return entry;
}

export function pluginFrameURI(
  entry: ExternalRuntimePluginV1,
  frames: readonly PluginFrameBindingV1[],
): string | null {
  const matching = frames.filter(
    (frame) =>
      frame !== null &&
      typeof frame === "object" &&
      typeof frame.packageDigest === "string" &&
      frame.packageId === entry.package.packageId &&
      frame.packageDigest.replace(/^sha256:/, "") ===
        entry.package.packageDigest.slice(7) &&
      frame.frameDigest === entry.package.frame.sha256,
  );
  if (matching.length !== 1) return null;
  const uri = matching[0]?.uri;
  if (typeof uri !== "string" || uri.length > 2048) return null;
  try {
    const url = new URL(uri);
    if (
      url.username ||
      url.password ||
      url.hash ||
      url.search ||
      !["http:", "https:", "tcwidget:"].includes(url.protocol)
    )
      return null;
    return uri;
  } catch {
    return null;
  }
}
