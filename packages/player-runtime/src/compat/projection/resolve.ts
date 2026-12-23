/**
 * Pure presentation resolution for hosts that receive an authoritative content
 * selection from the Server and project it with the shared Runtime.
 *
 * This is not a schedule engine. The caller names which content the Server
 * selected; this module looks that content up in the verified manifest, applies
 * the accepted player configuration, and states exactly which verified media
 * the resulting presentation can display. It performs no I/O, reads no clock,
 * and has no knowledge of the host that calls it.
 *
 * Resolution has two steps so a host can prepare media before it publishes:
 *
 *   1. `planPresentation` names the selection and the exact resource closure.
 *   2. `realizePresentation` turns the plan into Runtime messages once the host
 *      has authorized a media binding for every required resource.
 *
 * The closure is derived by running the Runtime's own projector against
 * placeholder bindings and collecting the placeholders it emits, so the set of
 * downloaded resources cannot drift from the set the Runtime will request.
 */
import type {
  ActivationRefV1,
  PluginsMessage,
  PresentationMessage,
  ProjectionContextV1,
  RuntimeItem,
  RuntimePresentation,
  RuntimeSupportV1,
  SynchronizedTimingV1,
} from "../../host/contract";
import { positiveDurationMs } from "../../clock/duration";
import type { InteractionPage } from "@tilecast/presentation-model";
import { createProjector, type Projector } from "../projector";
import {
  EXTERNAL_RUNTIME_CAPABILITY,
  EXTERNAL_RUNTIME_FRAME_VERSION,
  parseFrameClaim,
  type FrameClaim,
} from "../../widgets/projection";
import {
  isAvailableAt,
  nextAvailabilityTransition,
  type AvailabilityWindow,
} from "./content-availability";
import { projectManifestItems } from "./items";
import { parseExternalEntry } from "../../plugins/external-entry";
import type {
  Manifest,
  ManifestAsset,
  ManifestItem,
  ManifestPlaylist,
  PlayerConfig,
} from "./types";

/** The Server's answer to "what is this Screen showing". Copied, not derived. */
export interface PresentationSelection {
  source: string;
  playbackAnchor?: string;
  contentType: string;
  contentId: string;
  selectionId?: string | null;
}

export type ConfigurationSections = Partial<
  Pick<PlayerConfig, "branding" | "playback" | "website">
>;

export interface ResolveInput {
  manifest: Manifest;
  config: ConfigurationSections;
  /** Nothing selected is a valid answer: the Screen has no content assigned. */
  selection: PresentationSelection | null | undefined;
  /** The corrected Server instant at which the selection was made. */
  at: Date;
  clockOffsetMs: number;
  /** The Server's next re-evaluation boundary, when it supplied one. */
  nextEvaluationAt?: Date | null;
  /** Live Runtime support, when known. Used only to report compatibility. */
  support?: RuntimeSupportV1;
}

export interface MediaRequirement {
  assetId: string;
  variantId: string;
  digest: string;
  size: number;
  mimeType: string;
  downloadPath: string;
}

export type MediaBinding = ProjectionContextV1["media"][number];

export interface FrameRequirement {
  packageId: string;
  packageDigest: string;
  frameDigest: string;
  size: number;
  downloadPath: string;
}

export type FrameBinding = NonNullable<
  ProjectionContextV1["widgetFrames"]
>[number];

export type ResolvedKind = "playing" | "idle" | "unavailable";

/**
 * Facts a host reports about the content the Server chose, in the vocabulary
 * every Player reports: `source` is `takeover`, `quick_present`, `schedule`
 * or `direct`.
 */
export interface SelectionFacts {
  source: string;
  contentType: string;
  contentId: string;
  selectionId: string | null;
  playlistId: string | null;
  layoutId: string | null;
  scheduleId: string | null;
  takeoverId: string | null;
  nextTransitionAt: string | null;
}

export interface CompatibilityFailure {
  code: "widget_component_unsupported";
  component: string;
  version: number;
}

export interface PresentationPlan {
  readonly input: ResolveInput;
  readonly kind: ResolvedKind;
  readonly selection: SelectionFacts | null;
  /** Exactly the verified media this presentation can display. */
  readonly requirements: MediaRequirement[];
  /** Exactly the verified sandbox frames this presentation can execute. */
  readonly frameRequirements: FrameRequirement[];
  /**
   * The verified external Plugin surface frames of the plugin snapshot,
   * independent of the presentation's frames. Only entries the Runtime
   * would accept at the plan instant are listed.
   */
  readonly pluginFrameRequirements: FrameRequirement[];
  readonly compatibility: {
    /** Component Widget types and versions the presentation uses. */
    required: Record<string, number>;
    failures: CompatibilityFailure[];
  };
  /**
   * The corrected instant at which this plan stops being valid for any reason
   * other than a new Server selection: an availability window opening or
   * closing, or the Server's own re-evaluation boundary.
   */
  readonly validUntil: Date | null;
  /**
   * The item windows, still to change, of the Playlists that a visitor can
   * open. The plan has media only for the items that are available now.
   */
  readonly linkedWindows: readonly AvailabilityWindow[];
}

export interface ResolvedPresentation {
  kind: ResolvedKind;
  presentation: PresentationMessage;
  plugins: PluginsMessage;
}

// ---------------------------------------------------------------- status surfaces

export type StatusKind = "connecting" | "idle" | "unavailable" | "disabled";

export interface StatusOverrides {
  title?: string;
  message?: string;
  /** An authorized logo URI, or null for none. */
  logoSrc?: string | null;
}

const COLOR = /^#[0-9a-fA-F]{6}$/;
const color = (value: unknown, fallback: string): string =>
  typeof value === "string" && COLOR.test(value) ? value : fallback;
const text = (value: unknown, fallback: string): string =>
  typeof value === "string" && value !== "" ? value : fallback;

/**
 * Every non-playing surface the Runtime branded-status states can show, built
 * from the accepted configuration's branding section. Hosts supply nothing
 * except an authorized logo URI and, for host-only conditions such as a
 * revoked connection, their own explanation.
 */
export function statusSurface(
  kind: StatusKind,
  config: Pick<ConfigurationSections, "branding"> | undefined,
  overrides: StatusOverrides = {},
): RuntimePresentation {
  const branding = config?.branding ?? {};
  const common = {
    backgroundColor: color(branding["backgroundColor"], "#0E141B"),
    textColor: color(branding["textColor"], "#F5F7FA"),
    logoSrc: overrides.logoSrc ?? null,
    footerText: String(branding["footerText"] ?? ""),
  };
  switch (kind) {
    case "connecting":
      return {
        state: "idle",
        ...common,
        title: overrides.title ?? "Connecting to Tilecast",
        message:
          overrides.message ??
          "Content status will appear when the server is available.",
        status: "connecting",
      };
    case "idle":
      return {
        state: "idle",
        ...common,
        title:
          overrides.title ??
          text(branding["noContentTitle"], "No content assigned"),
        message:
          overrides.message ?? String(branding["noContentMessage"] ?? ""),
        status: "no_content",
      };
    case "disabled":
      return {
        state: "disabled",
        ...common,
        title:
          overrides.title ?? text(branding["disabledTitle"], "Screen disabled"),
        message: overrides.message ?? String(branding["disabledMessage"] ?? ""),
        status: "disabled",
      };
    case "unavailable":
      return {
        state: "unavailable",
        ...common,
        title: overrides.title ?? "Content unavailable",
        message:
          overrides.message ?? "Assigned content is not currently available.",
        status: "unavailable",
      };
  }
}

// ---------------------------------------------------------------- content lookup

const LAYOUT_ITEM_PREFIX = "layout-";

export function layoutItemId(layoutId: string): string {
  return `${LAYOUT_ITEM_PREFIX}${layoutId}`;
}

export function layoutIdFromItemId(itemId: string): string | null {
  return itemId.startsWith(LAYOUT_ITEM_PREFIX)
    ? itemId.slice(LAYOUT_ITEM_PREFIX.length)
    : null;
}

interface Content {
  playlistId: string | null;
  layoutId: string | null;
}

/**
 * Names the playlist or Layout the Server selected. This is an identifier
 * lookup. It compares no times and ranks nothing: the Server already decided.
 */
function contentFor(
  manifest: Manifest,
  selection: PresentationSelection,
): Content {
  if (selection.source === "quick_present") {
    const override = manifest.presentationOverride;
    if (
      override &&
      (!selection.selectionId || override.id === selection.selectionId)
    ) {
      return {
        playlistId:
          override.playlistId ??
          (override.contentType === "playlist" ? override.contentId : null),
        layoutId:
          override.layoutId ??
          (override.contentType === "layout" ? override.contentId : null),
      };
    }
  }
  return {
    playlistId:
      selection.contentType === "playlist" ? selection.contentId : null,
    layoutId: selection.contentType === "layout" ? selection.contentId : null,
  };
}

function findPlaylist(
  manifest: Manifest,
  playlistId: string | null,
): ManifestPlaylist | null {
  if (!playlistId) return null;
  return (
    [
      manifest.playlist,
      manifest.directFallbackPlaylist,
      ...(manifest.playlists ?? []),
    ].find((playlist) => playlist?.id === playlistId) ?? null
  );
}

function hasLayout(manifest: Manifest, layoutId: string): boolean {
  const layouts = [
    ...((manifest.layouts ?? []) as { id?: string }[]),
    ...(manifest.layout ? [manifest.layout as { id?: string }] : []),
  ];
  return layouts.some((layout) => layout?.id === layoutId);
}

/**
 * The Server names a direct assignment `assignment`. Every Player reports it
 * as `direct`: in the heartbeat's `selectionSource` and as the Activity
 * `trigger`. Reporting is the one place the two vocabularies meet.
 */
const reportedSource = (source: string): string =>
  source === "assignment" ? "direct" : source;

function selectionFacts(
  selection: PresentationSelection,
  content: Content,
  nextTransitionAt: Date | null | undefined,
): SelectionFacts {
  return {
    source: reportedSource(selection.source),
    contentType: selection.contentType,
    contentId: selection.contentId,
    selectionId: selection.selectionId ?? null,
    playlistId: content.playlistId,
    layoutId: content.layoutId,
    scheduleId:
      selection.source === "schedule" ? (selection.selectionId ?? null) : null,
    takeoverId:
      selection.source === "takeover" ? (selection.selectionId ?? null) : null,
    nextTransitionAt: nextTransitionAt ? nextTransitionAt.toISOString() : null,
  };
}

// ---------------------------------------------------------------- building

interface Built {
  kind: ResolvedKind;
  presentation: RuntimePresentation;
  facts: SelectionFacts | null;
  /** Items whose availability bounds the plan's validity. */
  windowed: readonly ManifestItem[];
}

const assetKey = (assetId: string, variantId: string) =>
  `${assetId}/${variantId}`;

function logoAsset(manifest: Manifest, at: Date): ManifestAsset | null {
  const { logoAssetId, logoVariantId } = manifest.branding ?? {};
  if (!logoAssetId || !logoVariantId) return null;
  return (
    manifest.assets.find(
      (asset) =>
        asset.assetId === logoAssetId &&
        asset.variantId === logoVariantId &&
        isAvailableAt(asset, at),
    ) ?? null
  );
}

/**
 * The authorized logo URI for a manifest's branding, if the host granted one.
 * Hosts use it for surfaces they raise themselves, such as a disabled Screen.
 */
export function brandingLogoUri(
  manifest: Manifest | null | undefined,
  media: readonly MediaBinding[],
  at: Date,
): string | null {
  if (!manifest) return null;
  const asset = logoAsset(manifest, at);
  if (!asset) return null;
  return (
    media.find(
      (binding) =>
        binding.assetId === asset.assetId &&
        binding.variantId === asset.variantId,
    )?.uri ?? null
  );
}

function build(
  input: ResolveInput,
  media: readonly MediaBinding[],
  generation: number,
  ignoreItemWindows = false,
): Built {
  const { manifest, config, selection, at } = input;
  const logoSrc = brandingLogoUri(manifest, media, at);
  const branded = (kind: StatusKind, overrides: StatusOverrides = {}) =>
    statusSurface(kind, config, { logoSrc, ...overrides });
  if (!selection) {
    return {
      kind: "idle",
      presentation: branded("idle"),
      facts: null,
      windowed: [],
    };
  }
  const group = manifest.syncGroup;
  if (
    group &&
    (!group.id ||
      group.id.length > 64 ||
      !Number.isFinite(Date.parse(group.playbackEpoch ?? "")) ||
      !Number.isFinite(groupAnchor(input)))
  ) {
    return {
      kind: "unavailable",
      presentation: branded("unavailable", {
        message: "The Display Group has no valid playback time.",
      }),
      facts: null,
      windowed: [],
    };
  }
  const content = contentFor(manifest, selection);
  const facts = selectionFacts(selection, content, input.nextEvaluationAt);

  let interaction: { startLayoutId: string } | null | undefined;
  let items: ManifestItem[];
  if (content.layoutId && !content.playlistId) {
    if (!hasLayout(manifest, content.layoutId)) {
      return {
        kind: "unavailable",
        presentation: branded("unavailable", {
          message: "The assigned Layout is not currently renderable.",
        }),
        facts,
        windowed: [],
      };
    }
    items = [
      {
        id: layoutItemId(content.layoutId),
        assetId: "",
        layoutId: content.layoutId,
        assetType: "layout",
        fitMode: "contain",
        transition: "none",
        audioEnabled: false,
        volume: 0,
        deliveryPolicy: "download",
      },
    ];
  } else {
    const playlist = findPlaylist(manifest, content.playlistId);
    if (!playlist) {
      return {
        kind: "idle",
        presentation: branded("idle"),
        facts,
        windowed: [],
      };
    }
    items = playlist.items;
    // One visitor would move the content of the whole group.
    interaction = group ? null : playlist.interaction;
    if (items.length === 0) {
      return {
        kind: "unavailable",
        presentation: branded("unavailable"),
        facts,
        windowed: [],
      };
    }
  }
  const projected: RuntimeItem[] = projectManifestItems(
    manifest,
    ignoreItemWindows ? items.map(withoutWindow) : items,
    config.playback,
    at,
    media,
    { website: config.website },
  );
  if (projected.length === 0) {
    return {
      kind: "unavailable",
      presentation: branded("unavailable"),
      facts,
      windowed: items,
    };
  }
  return {
    kind: "playing",
    presentation: {
      state: "playing",
      items: projected,
      generation,
      ...(group ? { synchronized: true } : {}),
      takeover: selection.source === "takeover",
      ...(interaction ? { interaction } : {}),
    },
    facts,
    windowed: items,
  };
}

function projectionContext(
  input: ResolveInput,
  media: readonly MediaBinding[],
  frames: readonly FrameBinding[] = [],
): ProjectionContextV1 {
  return {
    schema: input.manifest.schemaVersion,
    clockOffsetMs: input.clockOffsetMs,
    manifest: input.manifest as unknown as Record<string, unknown>,
    media: [...media],
    ...(frames.length ? { widgetFrames: [...frames] } : {}),
    ...(input.config.playback ? { playback: input.config.playback } : {}),
    ...(input.config.website ? { website: input.config.website } : {}),
  };
}

// ---------------------------------------------------------------- closure

const PLACEHOLDER = "tcreq:";
const FRAME_PLACEHOLDER = "tcreqframe:";

function withoutWindow<T extends AvailabilityWindow>(value: T): T {
  const { availableFrom: _from, expiresAt: _until, ...rest } = value;
  return rest as T;
}

/**
 * Every page a visitor can open from the projected items. The host prepares
 * their media with the start page, so navigation needs no request. A page
 * that cannot be projected shows a message at the Player and needs nothing.
 */
function linkedPages(
  projector: Projector,
  projected: RuntimePresentation,
  wallNowMs: number,
): { items: RuntimeItem[]; playlistIds: string[] } {
  const seen = new Set<string>();
  const found: RuntimeItem[] = [];
  const playlistIds: string[] = [];
  const open = (page: InteractionPage) => {
    if (seen.has(JSON.stringify(page))) return;
    seen.add(JSON.stringify(page));
    if (page.kind === "playlist") playlistIds.push(page.playlistId);
    let opened: RuntimeItem[] | null = null;
    try {
      opened = projector.page(page, wallNowMs);
    } catch {
      return;
    }
    if (!opened) return;
    found.push(...opened);
    // A Layout inside an opened Playlist is display-only.
    if (page.kind === "layout") visit(opened);
  };
  const visit = (items: readonly RuntimeItem[]) => {
    for (const { layout } of items) {
      if (!layout || !("zones" in layout)) continue;
      for (const { interaction, widgetInput } of layout.zones) {
        for (const action of [
          ...(interaction ? [interaction.action] : []),
          ...Object.values(widgetInput?.on ?? {}),
        ]) {
          // A details page shows the same media for each record, because a
          // record selects from the media that the Widget has.
          if (
            action.action === "open_layout" ||
            action.action === "open_record"
          )
            open({ kind: "layout", layoutId: action.layoutId });
          else if (action.action === "open_playlist")
            open({ kind: "playlist", playlistId: action.playlistId });
        }
      }
    }
  };
  if (projected.state === "playing" && !projected.synchronized) {
    if (projected.interaction)
      open({ kind: "layout", layoutId: projected.interaction.startLayoutId });
    else visit(projected.items);
  }
  return { items: found, playlistIds };
}

/** The manifest assets a scan of an emitted presentation names. */
function placeholderIndices(emitted: unknown): Set<number> {
  const found = new Set<number>();
  for (const match of JSON.stringify(emitted).matchAll(
    new RegExp(`${PLACEHOLDER}(\\d+)`, "g"),
  )) {
    found.add(Number(match[1]));
  }
  return found;
}

/** The frame catalog entries a scan of an emitted presentation names. */
function framePlaceholderIndices(emitted: unknown): Set<number> {
  const found = new Set<number>();
  for (const match of JSON.stringify(emitted).matchAll(
    new RegExp(`${FRAME_PLACEHOLDER}(\\d+)`, "g"),
  )) {
    found.add(Number(match[1]));
  }
  return found;
}

/**
 * The assets this presentation could display if every availability window
 * were open. Asset windows change the presentation only for these assets, so
 * their boundaries bound the plan. A window on an asset the presentation can
 * never reach changes nothing the viewer sees.
 */
function reachableAssets(
  input: ResolveInput,
  placeholders: readonly MediaBinding[],
): Set<number> {
  const manifest = {
    ...input.manifest,
    assets: input.manifest.assets.map(withoutWindow),
  };
  const probe = { ...input, manifest };
  const built = build(probe, placeholders, 0, true);
  const emitted: unknown[] = [built.presentation];
  if (built.kind === "playing" && built.presentation.state === "playing") {
    try {
      const projector = createProjector(projectionContext(probe, placeholders));
      const wallNowMs = input.at.getTime() - input.clockOffsetMs;
      const projected = projector?.project(built.presentation, wallNowMs);
      emitted.push(projected);
      if (projector && projected)
        emitted.push(linkedPages(projector, projected, wallNowMs).items);
    } catch {
      /* A reference the Runtime cannot project shows no media. */
    }
  }
  return placeholderIndices(emitted);
}

/** Walks plugin configuration for `<name>AssetId` / `<name>VariantId` pairs. */
/**
 * Media a plugin entry needs: a v1 entry's configured asset fields, or the
 * `media` list and the library font faces a Plugin API v2 `plugin_state`
 * entry declares.
 */
function pluginEntryMedia(
  plugin: unknown,
): { assetId: string; variantId: string }[] {
  const entry = plugin as {
    type?: unknown;
    config?: unknown;
    media?: unknown;
    fonts?: unknown;
  };
  if (entry.type !== "plugin_state") return pluginMediaPairs(entry.config);
  // A state entry's font files are served like its media, so the host
  // grants them the same way.
  const faces = Array.isArray(entry.fonts)
    ? entry.fonts.map((font) => (font as { faces?: unknown } | null)?.faces)
    : [];
  return [...pluginMediaPairs(entry.media), ...pluginMediaPairs(faces)];
}

function pluginMediaPairs(
  value: unknown,
  depth = 0,
): { assetId: string; variantId: string }[] {
  if (!value || typeof value !== "object" || depth > 4) return [];
  if (Array.isArray(value))
    return value.flatMap((entry) => pluginMediaPairs(entry, depth + 1));
  const record = value as Record<string, unknown>;
  const pairs: { assetId: string; variantId: string }[] = [];
  for (const [key, entry] of Object.entries(record)) {
    const match = /^(.*)(?:A|a)ssetId$/.exec(key);
    if (match && typeof entry === "string" && entry) {
      const prefix = match[1] ?? "";
      const variant = record[`${prefix}${prefix ? "V" : "v"}ariantId`];
      if (typeof variant === "string" && variant)
        pairs.push({ assetId: entry, variantId: variant });
    } else if (entry && typeof entry === "object") {
      pairs.push(...pluginMediaPairs(entry, depth + 1));
    }
  }
  return pairs;
}

function componentsIn(
  value: unknown,
  found: Map<string, number>,
  external: Set<string>,
  depth = 0,
): void {
  if (!value || typeof value !== "object" || depth > 12) return;
  if (Array.isArray(value)) {
    for (const entry of value) componentsIn(entry, found, external, depth + 1);
    return;
  }
  const record = value as Record<string, unknown>;
  const component = record["component"] as
    { type?: unknown; version?: unknown } | undefined;
  if (
    component &&
    typeof component.type === "string" &&
    typeof component.version === "number"
  ) {
    found.set(
      component.type,
      Math.max(found.get(component.type) ?? 0, component.version),
    );
    // A projected execution descriptor marks an external component: it
    // needs the frame execution ABI, never a per-type bundled
    // capability. The manifest package claim itself never survives
    // projection.
    const execution = record["execution"] as { kind?: unknown } | undefined;
    if (execution?.kind === "sandboxed") {
      external.add(component.type);
    }
  }
  for (const entry of Object.values(record))
    componentsIn(entry, found, external, depth + 1);
}

/**
 * Plans the presentation for one Server selection. The result names the exact
 * verified media required and reports compatibility; it is plain data.
 */
export function planPresentation(input: ResolveInput): PresentationPlan {
  const { manifest, at } = input;
  const placeholders: MediaBinding[] = manifest.assets.map((asset, index) => ({
    assetId: asset.assetId,
    variantId: asset.variantId,
    uri: `${PLACEHOLDER}${index}`,
  }));
  let built = build(input, placeholders, 0);
  const emitted: unknown[] = [built.presentation];
  let linkedWindows: AvailabilityWindow[] = [];
  const components = new Map<string, number>();
  const external = new Set<string>();
  const frameCatalog: FrameClaim[] = [];
  if (built.kind === "playing" && built.presentation.state === "playing") {
    try {
      const framePlaceholders: FrameBinding[] = [];
      for (const widget of manifest.widgets ?? []) {
        const component = (
          widget as unknown as {
            presentation?: { component?: { package?: unknown } };
          }
        ).presentation?.component;
        const claim = parseFrameClaim(component?.package);
        if (claim === undefined) continue;
        // A malformed frame claim fails the plan like an unprojectable
        // reference: the host keeps its previous activation.
        if (claim === null)
          throw new Error("Manifest frame claim is malformed");
        const index = frameCatalog.findIndex(
          (found) =>
            found.packageId === claim.packageId &&
            found.frameDigest === claim.frameDigest,
        );
        if (index === -1) {
          framePlaceholders.push({
            packageId: claim.packageId,
            packageDigest: claim.packageDigest,
            frameDigest: claim.frameDigest,
            uri: `${FRAME_PLACEHOLDER}${frameCatalog.length}`,
          });
          frameCatalog.push(claim);
        }
      }
      const projector = createProjector(
        projectionContext(input, placeholders, framePlaceholders),
      );
      const wallNowMs = at.getTime() - input.clockOffsetMs;
      const projected = projector?.project(built.presentation, wallNowMs);
      emitted.push(projected);
      if (projector && projected) {
        const linked = linkedPages(projector, projected, wallNowMs);
        emitted.push(linked.items);
        linkedWindows = linked.playlistIds
          .flatMap((id) => findPlaylist(manifest, id)?.items ?? [])
          .filter((item) => nextAvailabilityTransition([item], at) !== null)
          .map(({ availableFrom, expiresAt }) => ({
            availableFrom,
            expiresAt,
          }));
      }
      componentsIn(projected, components, external);
    } catch {
      // A reference the Runtime could not project would not render either.
      built = {
        kind: "unavailable",
        presentation: statusSurface("unavailable", input.config),
        facts: built.facts,
        windowed: built.windowed,
      };
      emitted.length = 0;
      emitted.push(built.presentation);
    }
  }
  const needed = placeholderIndices(emitted);
  const logo = logoAsset(manifest, at);
  if (logo) needed.add(manifest.assets.indexOf(logo));
  const catalog = new Map(
    manifest.assets.map((asset, index) => [
      assetKey(asset.assetId, asset.variantId),
      index,
    ]),
  );
  for (const plugin of manifest.plugins ?? []) {
    for (const pair of pluginEntryMedia(plugin)) {
      const index = catalog.get(assetKey(pair.assetId, pair.variantId));
      if (index !== undefined && isAvailableAt(manifest.assets[index], at))
        needed.add(index);
    }
  }
  const requirements = [...needed]
    .filter((index) => index >= 0)
    .map((index) => manifest.assets[index]!)
    .map<MediaRequirement>((asset) => ({
      assetId: asset.assetId,
      variantId: asset.variantId,
      digest: asset.sha256.toLowerCase(),
      size: asset.fileSize,
      mimeType: asset.mimeType,
      downloadPath: asset.downloadPath,
    }))
    .sort(
      (a, b) =>
        a.assetId.localeCompare(b.assetId) ||
        a.variantId.localeCompare(b.variantId),
    );
  const frameRequirements = [...framePlaceholderIndices(emitted)]
    .filter((index) => index >= 0 && index < frameCatalog.length)
    .map((index) => frameCatalog[index]!)
    .map<FrameRequirement>((claim) => ({
      packageId: claim.packageId,
      packageDigest: claim.packageDigest,
      frameDigest: claim.frameDigest,
      size: claim.size,
      downloadPath: claim.downloadPath,
    }))
    .sort(
      (a, b) =>
        a.packageId.localeCompare(b.packageId) ||
        a.frameDigest.localeCompare(b.frameDigest),
    );

  const pluginFrameRequirements = externalPluginFrames(manifest, at);

  const required = Object.fromEntries(components);
  const failures: CompatibilityFailure[] = [];
  if (input.support) {
    for (const [type, version] of components) {
      // External components need the frame execution ABI, never a
      // per-type bundled capability.
      if (external.has(type)) {
        const supported =
          input.support.widgetComponents[EXTERNAL_RUNTIME_CAPABILITY];
        if (
          supported === undefined ||
          supported < EXTERNAL_RUNTIME_FRAME_VERSION
        ) {
          failures.push({
            code: "widget_component_unsupported",
            component: type,
            version: EXTERNAL_RUNTIME_FRAME_VERSION,
          });
        }
        continue;
      }
      const supported = input.support.widgetComponents[`widget.${type}`];
      if (supported === undefined || supported < version)
        failures.push({
          code: "widget_component_unsupported",
          component: type,
          version,
        });
    }
  }

  const catalogIndex = (assetId: string, variantId: string) =>
    catalog.get(assetKey(assetId, variantId));
  const windowed: (AvailabilityWindow | undefined)[] = [
    ...built.windowed,
    ...linkedWindows,
  ];
  if (nextAvailabilityTransition([...manifest.assets, ...windowed], at)) {
    // Some window is still to come. Only the ones that can change what this
    // presentation shows bound the plan.
    const reachable = reachableAssets(input, placeholders);
    const { logoAssetId, logoVariantId } = manifest.branding ?? {};
    const logoIndex =
      logoAssetId && logoVariantId
        ? catalogIndex(logoAssetId, logoVariantId)
        : undefined;
    if (logoIndex !== undefined) reachable.add(logoIndex);
    for (const plugin of manifest.plugins ?? []) {
      for (const pair of pluginEntryMedia(plugin)) {
        const index = catalogIndex(pair.assetId, pair.variantId);
        if (index !== undefined) reachable.add(index);
      }
    }
    for (const index of reachable) windowed.push(manifest.assets[index]);
  }
  const boundaries = [
    nextAvailabilityTransition(windowed, at),
    input.nextEvaluationAt && input.nextEvaluationAt.getTime() > at.getTime()
      ? input.nextEvaluationAt
      : null,
  ].filter((value): value is Date => value !== null);
  const validUntil = boundaries.length
    ? new Date(Math.min(...boundaries.map((value) => value.getTime())))
    : null;

  return {
    input,
    kind: built.kind,
    selection: built.facts,
    requirements,
    frameRequirements,
    pluginFrameRequirements,
    compatibility: { required, failures },
    linkedWindows,
    validUntil,
  };
}

/**
 * The frames of the manifest's external Plugin entries
 * (docs/external-player-plugins.md). The download path must be the
 * device-authenticated frame route of the entry's own package and
 * contribution; an entry with any other path is not prepared, so the
 * Runtime finds no grant for it and reports it.
 */
function externalPluginFrames(
  manifest: Manifest,
  at: Date,
): FrameRequirement[] {
  const byIdentity = new Map<string, FrameRequirement>();
  for (const value of manifest.plugins ?? []) {
    const entry = parseExternalEntry(value, at.getTime());
    if (!entry) continue;
    const { packageId, packageDigest, contributionId, frame } = entry.package;
    const nested = contributionId.slice(packageId.length + 1);
    if (
      frame.downloadPath !==
      `/api/v1/player/packages/${packageId}/plugins/${nested}/frame`
    )
      continue;
    const requirement: FrameRequirement = {
      packageId,
      packageDigest,
      frameDigest: frame.sha256,
      size: frame.fileSize,
      downloadPath: frame.downloadPath,
    };
    byIdentity.set(
      JSON.stringify([packageId, packageDigest, frame.sha256]),
      requirement,
    );
  }
  return [...byIdentity.values()].sort(
    (a, b) =>
      a.packageId.localeCompare(b.packageId) ||
      a.frameDigest.localeCompare(b.frameDigest),
  );
}

/**
 * Builds the Runtime messages for a plan. `media` must authorize every
 * requirement of the plan and `frames` every frame requirement; a
 * missing binding throws instead of rendering partially.
 */
export function realizePresentation(
  plan: PresentationPlan,
  media: readonly MediaBinding[],
  frames: readonly FrameBinding[],
  activation: ActivationRefV1,
): ResolvedPresentation {
  const built = build(plan.input, media, activation.generation);
  if (built.kind !== plan.kind)
    throw new Error("Presentation changed between planning and realization");
  const timing =
    built.presentation.state === "playing" && built.presentation.synchronized
      ? groupTiming(plan.input, built.windowed, built.presentation.items)
      : undefined;
  return {
    kind: built.kind,
    presentation: {
      type: "presentation",
      activation,
      presentation: built.presentation,
      ...(timing ? { timing } : {}),
      projection: projectionContext(plan.input, media, frames),
    },
    plugins: {
      type: "plugins",
      plugins: (plan.input.manifest.plugins ??
        []) as unknown as PluginsMessage["plugins"],
      clockOffsetMs: plan.input.clockOffsetMs,
      media: [...media],
    },
  };
}

function groupAnchor({ manifest, selection }: ResolveInput): number {
  if (selection?.source === "assignment" || selection?.source === "direct")
    return Date.parse(manifest.syncGroup?.playbackEpoch ?? "");
  if (selection?.playbackAnchor) return Date.parse(selection.playbackAnchor);
  // Earlier Servers expose the two override starts in the manifest.
  const takeover = manifest.takeover ?? manifest.emergency;
  if (
    selection?.source === "takeover" &&
    takeover &&
    takeover.id === selection.selectionId
  )
    return Date.parse(takeover.activatedAt);
  const quick = manifest.presentationOverride;
  if (
    selection?.source === "quick_present" &&
    quick &&
    quick.id === selection.selectionId
  )
    return Date.parse(quick.startedAt);
  return NaN;
}

/** Match Player Core manifest_timing after filtering unavailable items. */
function groupTiming(
  input: ResolveInput,
  items: readonly ManifestItem[],
  projected: readonly RuntimeItem[],
): SynchronizedTimingV1 {
  const byId = new Map(items.map((item) => [item.id, item]));
  const lengths = new Map(
    input.manifest.assets.map((asset) => [
      asset.variantId,
      asset.durationSeconds,
    ]),
  );
  const durationsMs = projected.map((item) => {
    const authored = byId.get(item.id);
    const explicit = positiveDurationMs(authored?.durationMs);
    if (explicit !== null) return explicit;
    if (item.kind !== "video")
      return (
        positiveDurationMs(item.durationMs) ??
        (item.kind === "image" ? 10_000 : 30_000)
      );
    const seconds = positiveDurationMs(lengths.get(authored?.variantId ?? ""));
    const end =
      item.videoEndOffsetMs ??
      (seconds === null ? null : Math.round(seconds * 1000));
    return end === null
      ? 10_000
      : Math.max(1, end - (item.videoStartOffsetMs ?? 0));
  });
  return {
    groupId: input.manifest.syncGroup!.id,
    anchorMs: groupAnchor(input),
    durationsMs,
    clockOffsetMs: input.clockOffsetMs,
  };
}
