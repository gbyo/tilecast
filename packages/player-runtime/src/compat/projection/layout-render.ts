/**
 * Multi-zone Layout → render payload projection.
 *
 * Each placement becomes an absolutely-positioned zone on the canvas.
 * Widget/primitive placements resolve to render trees; asset placements to a
 * cached image/video; playlist zones carry their own item list that the
 * renderer rotates independently. Unsupported playlist entries reject
 * projection explicitly. Unavailable media retains its eligibility policy;
 * a grossly invalid document returns null to retain the active presentation.
 */

import { projectZoneWidget, UnresolvedWebsiteUrlError } from "./zone-widget";
import {
  formatValue,
  resolveRegionalFormatting,
  safeColor,
  type RegionalFormatting,
} from "./format";
import { normalizeSource, selectRecord } from "./datasource";
import { isAvailableAt } from "./content-availability";
import {
  resolveMediaEligibility,
  type InteractionAction,
  type InteractionTargets,
} from "@tilecast/presentation-model";
import type { RuntimeZoneWidgetInputV1 } from "../../host/contract";
import { widgetInteraction } from "../../widgets/projection";
import type {
  LayoutDocument,
  LayoutPlacement,
  LayoutPrimitive,
  LayoutBinding,
  LayoutGradientSpec,
  ManifestDataSource,
  ManifestLayoutFont,
  ManifestWidget,
} from "./content-types";
import {
  layoutFill,
  rotatedBounds,
  type LayoutCrop,
} from "../../views/layout-effects";
import { projectLibraryFont, type ProjectedFontFace } from "../font-faces";
import type {
  Manifest,
  ManifestAsset,
  ManifestPlaylist,
  SpanViewport,
} from "./types";
import type {
  LayoutPlaylistItem,
  LayoutRenderPayload,
  LayoutZone,
  RenderNode,
} from "./render-tree";
import {
  defaultImageDurationMsForPlayback,
  fallbackDurationMsFor,
  resolvePlaybackItemSettings,
} from "./playback-defaults";

const FONT_WHITELIST = new Set([
  "Inter",
  "Roboto",
  "Source Sans 3",
  "Noto Sans",
]);

export interface LayoutRenderContext {
  manifest: Manifest;
  widgets: Map<string, ManifestWidget>;
  dataSources: Map<string, ManifestDataSource>;
  at: Date;
  playback?: Record<string, unknown>;
  regionalFormat?: RegionalFormatting;
  /** The Layout's library families by ID (`ManifestLayout.fonts`). */
  fonts?: ReadonlyMap<string, ManifestLayoutFont>;
  /**
   * What a visitor can open from this Layout. Absent where nobody can use it:
   * in a Display Group, an attract loop, and an opened Playlist.
   */
  visitor?: InteractionTargets;
  /** The record that a details page shows. */
  recordId?: string;
}

/** Index a manifest Layout's library families for `renderLayout`. */
export function layoutFonts(
  fonts: readonly ManifestLayoutFont[] | undefined,
): Map<string, ManifestLayoutFont> {
  const result = new Map<string, ManifestLayoutFont>();
  for (const font of fonts ?? []) {
    if (font && typeof font.id === "string" && Array.isArray(font.faces)) {
      result.set(font.id.toLowerCase(), font);
    }
  }
  return result;
}

/** The faces a text primitive needs (see projectLibraryFont). */
function libraryFontFaces(
  fontId: string | null | undefined,
  ctx: LayoutRenderContext,
): { family: string; faces: ProjectedFontFace[] } | null {
  if (!fontId) return null;
  const font = ctx.fonts?.get(fontId.toLowerCase());
  if (!font) return null;
  return projectLibraryFont({ ...font, id: fontId }, (assetId, variantId) =>
    ctx.manifest.assets.some(
      (a) => a.assetId === assetId && a.variantId === variantId,
    ),
  );
}

function assetVariant(
  manifest: Manifest,
  assetId: string,
  variantId?: string | null,
  at?: Date,
): ManifestAsset | undefined {
  return manifest.assets.find(
    (a) =>
      a.assetId === assetId &&
      variantId != null &&
      a.variantId === variantId &&
      isAvailableAt(a, at ?? new Date()),
  );
}

function mediaSrc(asset: ManifestAsset): string {
  return `tcmedia://variant/${asset.assetId}/${asset.variantId}`;
}

/**
 * This screen's panel of a Span canvas, or undefined for a Mirror screen.
 * Images and Layouts are clipped to it; Span video arrives as a server-made
 * panel variant and is never cropped here.
 */
export function spanViewport(manifest: {
  canvas?: { width: number; height: number } | null;
  viewport?:
    SpanViewport | Omit<SpanViewport, "canvasWidth" | "canvasHeight"> | null;
}): SpanViewport | undefined {
  const { canvas, viewport } = manifest;
  if (!canvas || !viewport) {
    return undefined;
  }
  return {
    ...viewport,
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
  };
}

export function renderLayout(
  document: LayoutDocument,
  ctx: LayoutRenderContext,
  viewport?: SpanViewport,
): LayoutRenderPayload | null {
  if (document.schemaVersion !== 2 || !document.canvas) {
    return null;
  }
  const { canvas } = document;
  if (!(canvas.width > 0) || !(canvas.height > 0)) {
    return null;
  }

  const source = document.interaction?.record?.dataSourceId;
  const shown = source ? ctx.dataSources.get(source) : undefined;
  /** Each placement that shows the selected record reads this one instead. */
  const selected =
    source && shown
      ? new Map(ctx.dataSources).set(source, selectRecord(shown, ctx.recordId))
      : ctx.dataSources;

  const hidden = hiddenGroups(document, ctx, selected);
  const zones: LayoutZone[] = [];
  let hasVisiblePlacement = false;
  let hasVisiblePlacementInViewport = false;
  const ordered = [...document.placements].sort((a, b) => a.layer - b.layer);
  for (const placement of ordered) {
    if (!placement.visible) {
      continue;
    }
    // Group primitives are containers only; their children draw themselves.
    if (
      placement.type === "primitive" &&
      placement.primitive?.kind === "group"
    ) {
      continue;
    }
    // A group that hides for an empty value leaves the canvas to show.
    if (placement.groupId && hidden.has(placement.groupId)) {
      continue;
    }
    hasVisiblePlacement = true;
    if (viewport && !intersectsViewport(placement, viewport)) {
      continue;
    }
    hasVisiblePlacementInViewport = true;
    const zone = renderPlacement(
      placement,
      placement.record === "selected" ||
        placement.primitive?.binding?.record === "selected"
        ? { ...ctx, dataSources: selected }
        : ctx,
    );
    if (zone) {
      const projected = viewport ? clipZone(zone, viewport) : zone;
      if (projected) {
        zones.push(projected);
      }
    }
  }

  let backgroundImage: string | undefined;
  if (canvas.backgroundAssetId) {
    const asset = assetVariant(
      ctx.manifest,
      canvas.backgroundAssetId,
      canvas.backgroundVariantId,
      ctx.at,
    );
    if (asset) {
      backgroundImage = mediaSrc(asset);
    }
  }

  // A layout placement whose asset/window/fallback is no longer renderable
  // must not turn into a successful but blank presentation. The caller can
  // then apply the screen's branded no-content/fallback policy. An explicitly
  // empty layout remains valid, and a valid background remains a renderable
  // canvas even when it has no zones.
  const allVisiblePlacementsClipped =
    viewport !== undefined &&
    hasVisiblePlacement &&
    !hasVisiblePlacementInViewport;
  if (
    hasVisiblePlacement &&
    zones.length === 0 &&
    !backgroundImage &&
    !allVisiblePlacementsClipped
  ) {
    return null;
  }

  return {
    canvasWidth: viewport?.width ?? canvas.width,
    canvasHeight: viewport?.height ?? canvas.height,
    background: safeFill(
      canvas.backgroundColor,
      canvas.backgroundGradient,
      "#000000",
    ),
    backgroundImage,
    backgroundImageViewport: viewport
      ? {
          x: viewport.x,
          y: viewport.y,
          width: viewport.width,
          height: viewport.height,
          canvasWidth: viewport.canvasWidth,
          canvasHeight: viewport.canvasHeight,
        }
      : undefined,
    zones,
    ...(document.interaction ? { interaction: document.interaction } : {}),
  };
}

function clipZone(zone: LayoutZone, viewport: SpanViewport): LayoutZone | null {
  // An entrance would start at a different time on each panel.
  const { entrance: _entrance, ...still } = zone;
  // The canvas cuts these off at its edge, so each panel shows its own part of
  // one text, shape or image instead of a smaller copy that fits the panel.
  if (zone.image || isLayoutPrimitive(zone.render))
    return { ...still, x: zone.x - viewport.x, y: zone.y - viewport.y };
  const left = Math.max(zone.x, viewport.x);
  const top = Math.max(zone.y, viewport.y);
  const right = Math.min(zone.x + zone.width, viewport.x + viewport.width);
  const bottom = Math.min(zone.y + zone.height, viewport.y + viewport.height);
  if (right <= left || bottom <= top) {
    return null;
  }
  return {
    ...still,
    x: left - viewport.x,
    y: top - viewport.y,
    width: right - left,
    height: bottom - top,
  };
}

function isLayoutPrimitive(node: RenderNode | undefined): boolean {
  return node !== undefined && "placement" in node && node.placement === true;
}

function intersectsViewport(
  placement: Pick<
    LayoutPlacement,
    "x" | "y" | "width" | "height" | "rotation" | "shadow"
  >,
  viewport: SpanViewport,
): boolean {
  if (
    ![placement.x, placement.y, placement.width, placement.height].every(
      Number.isFinite,
    ) ||
    placement.width <= 0 ||
    placement.height <= 0
  ) {
    return true;
  }
  const box = rotatedBounds(placement, placement.rotation);
  const { x = 0, y = 0, blur = 0 } = placement.shadow ?? {};
  return (
    box.x + Math.min(0, x - blur) < viewport.x + viewport.width &&
    box.x + box.width + Math.max(0, x + blur) > viewport.x &&
    box.y + Math.min(0, y - blur) < viewport.y + viewport.height &&
    box.y + box.height + Math.max(0, y + blur) > viewport.y
  );
}

function renderPlacement(
  placement: LayoutPlacement,
  ctx: LayoutRenderContext,
): LayoutZone | null {
  const base: Omit<
    LayoutZone,
    "render" | "component" | "image" | "playlistItems"
  > = {
    id: placement.id,
    x: placement.x,
    y: placement.y,
    width: placement.width,
    height: placement.height,
    layer: placement.layer,
    opacity: clamp01(placement.opacity),
    ...(placement.rotation ? { rotation: placement.rotation } : {}),
    ...(placement.shadow
      ? {
          shadow: {
            ...placement.shadow,
            color: safeColor(placement.shadow.color, "#00000000"),
          },
        }
      : {}),
    ...(placement.entrance ? { entrance: placement.entrance } : {}),
    ...(placement.groupId ? { groupId: placement.groupId } : {}),
    ...(placement.interaction?.on.activate
      ? {
          interaction: {
            label: placement.interaction.label,
            action: placement.interaction.on.activate,
          },
        }
      : {}),
  };

  switch (placement.type) {
    case "widget": {
      const widget = placement.widgetId
        ? ctx.widgets.get(placement.widgetId)
        : undefined;
      if (!widget) {
        return null;
      }
      // A fixed placement that cannot project is skipped like any other
      // unrenderable placement; playlist Widgets stay strict (buildZoneItems).
      let projected: ReturnType<typeof projectZoneWidget>;
      try {
        projected = projectZoneWidget(widget, ctx, placement.height);
      } catch {
        return null;
      }
      if (projected.kind === "remote-web")
        return { ...base, remoteWeb: projected.remoteWeb };
      const widgetInput = projectWidgetInput(placement, widget, ctx);
      return "component" in projected.widget
        ? {
            ...base,
            component: projected.widget,
            ...(widgetInput && !projected.widget.hidden ? { widgetInput } : {}),
          }
        : { ...base, render: projected.widget.root };
    }
    case "asset": {
      const asset = placement.assetId
        ? assetVariant(
            ctx.manifest,
            placement.assetId,
            placement.variantId,
            ctx.at,
          )
        : undefined;
      if (!asset) {
        return null;
      }
      const fit = placement.playback?.fit ?? "contain";
      const crop =
        fit === "cover" && placement.playback?.crop
          ? { crop: safeCrop(placement.playback.crop) }
          : {};
      if (asset.mimeType.startsWith("video/")) {
        const loop = placement.playback?.loop ?? true;
        return {
          ...base,
          radius: placement.playback?.cornerRadius ?? 0,
          loop,
          playlistItems: [
            {
              id: placement.id,
              kind: "video",
              src: mediaSrc(asset),
              durationMs: null,
              fit,
              ...crop,
              muted: placement.playback?.muted ?? true,
              volume: 1,
              loop,
            },
          ],
        };
      }
      return {
        ...base,
        radius: placement.playback?.cornerRadius ?? 0,
        image: { src: mediaSrc(asset), fit, ...crop },
      };
    }
    case "playlistZone": {
      const playlist = findPlaylist(ctx.manifest, placement.playlistId ?? null);
      if (!playlist) {
        return null;
      }
      const items = buildZoneItems(playlist, ctx, placement);
      if (items.length === 0) {
        return null;
      }
      return {
        ...base,
        radius: placement.playback?.cornerRadius ?? 0,
        loop: placement.playback?.loop ?? true,
        fallback:
          placement.playback?.fallback === "hide" ||
          placement.playback?.fallback === "previous"
            ? placement.playback.fallback
            : "background",
        playlistItems: items,
      };
    }
    case "primitive": {
      if (!placement.primitive) {
        return null;
      }
      const node = renderPrimitive(placement.primitive, ctx, placement);
      if (!node) {
        return null;
      }
      return {
        ...base,
        render: node,
        radius: placement.primitive.cornerRadius,
      };
    }
    default:
      return null;
  }
}

/** A crop from the manifest is CSS on this display, so it stays in range. */
function safeCrop({ x, y, zoom }: LayoutCrop): LayoutCrop {
  const within = (
    value: number,
    min: number,
    max: number,
    otherwise: number,
  ) =>
    Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : otherwise;
  return {
    x: within(x, 0, 1, 0.5),
    y: within(y, 0, 1, 0.5),
    zoom: within(zoom, 1, 10, 1),
  };
}

function buildZoneItems(
  playlist: ManifestPlaylist,
  ctx: LayoutRenderContext,
  placement: LayoutPlacement,
): LayoutPlaylistItem[] {
  const { manifest, at, playback } = ctx;
  const items: LayoutPlaylistItem[] = [];
  for (const item of playlist.items) {
    if (!isAvailableAt(item, at)) continue;
    if (item.layoutId || item.assetType === "layout")
      throw new Error("Nested Layouts are unsupported in playlist zones");
    if (item.assetType === "widget") {
      const widget = ctx.widgets.get(item.assetId);
      if (!widget) continue;
      const settings = resolvePlaybackItemSettings(
        item,
        playback,
        fallbackDurationMsFor(
          "widget",
          defaultImageDurationMsForPlayback(playback),
        ),
      );
      let projected: ReturnType<typeof projectZoneWidget>;
      try {
        projected = projectZoneWidget(widget, ctx, placement.height);
      } catch (error) {
        if (error instanceof UnresolvedWebsiteUrlError) continue;
        throw error;
      }
      items.push({
        id: item.id,
        durationMs: settings.durationMs,
        radius: placement.playback?.cornerRadius ?? 0,
        transition: settings.transition,
        ...projected,
        ...(projected.kind === "remote-web"
          ? {
              audioEnabled: !(
                placement.playback?.muted ?? !settings.audioEnabled
              ),
              volume: settings.volume,
            }
          : {}),
      });
      continue;
    }
    if (item.assetType !== "image" && item.assetType !== "video")
      throw new Error("Unsupported Layout playlist item");
    const asset = manifest.assets.find(
      (a) => a.assetId === item.assetId && a.variantId === item.variantId,
    );
    const eligibility = resolveMediaEligibility(item, asset, at);
    if (!asset || eligibility.kind === null) {
      continue;
    }
    const kind = eligibility.kind;
    const settings = resolvePlaybackItemSettings(
      item,
      playback,
      fallbackDurationMsFor(kind, defaultImageDurationMsForPlayback(playback)),
    );
    items.push({
      id: item.id,
      kind,
      src: `tcmedia://variant/${asset.assetId}/${asset.variantId}`,
      durationMs: settings.durationMs,
      fit: placement.playback?.fit || settings.fitMode,
      muted: placement.playback?.muted ?? !settings.audioEnabled,
      volume: settings.volume,
      videoStartOffsetMs: item.videoStartOffsetMs ?? null,
      videoEndOffsetMs: item.videoEndOffsetMs ?? null,
      // The playlist-zone loop is a zone policy, not an item video setting.
      // zoneEntry enables native looping only for a single-item looping zone.
      loop: false,
      radius: placement.playback?.cornerRadius ?? 0,
      transition: settings.transition,
    });
  }
  if (items.length === 1 && items[0]!.kind === "video") {
    items[0]!.loop = placement.playback?.loop ?? true;
  }
  return items;
}

function findPlaylist(
  manifest: Manifest,
  id: string | null,
): ManifestPlaylist | null {
  if (!id) {
    return null;
  }
  if (manifest.playlist?.id === id) return manifest.playlist;
  if (manifest.directFallbackPlaylist?.id === id)
    return manifest.directFallbackPlaylist;
  return (manifest.playlists ?? []).find((p) => p.id === id) ?? null;
}

/** Only checked colors reach the CSS of a gradient. */
function safeFill(
  color: string | undefined,
  gradient: LayoutGradientSpec | null | undefined,
  fallback: string,
): string {
  const from = safeColor(color, fallback);
  return layoutFill(
    from,
    gradient && { ...gradient, color: safeColor(gradient.color, from) },
  );
}

function renderPrimitive(
  primitive: LayoutPrimitive,
  ctx: LayoutRenderContext,
  placement: LayoutPlacement,
): RenderNode | null {
  switch (primitive.kind) {
    case "text": {
      const value = resolvePrimitiveText(primitive, ctx);
      if (value === null) {
        return null; // hideWhenEmpty with no data
      }
      const fallback = FONT_WHITELIST.has(primitive.fontFamily ?? "")
        ? primitive.fontFamily
        : "Inter";
      const library = libraryFontFaces(primitive.fontId, ctx);
      return {
        t: "text",
        placement: true,
        value,
        style: {
          color: safeColor(primitive.color, "#FFFFFF"),
          background: safeFill(
            primitive.backgroundColor,
            primitive.backgroundGradient,
            "#00000000",
          ),
          fontSize: primitive.fontSize ?? 48,
          fontWeight: primitive.fontWeight ?? 400,
          ...(primitive.italic ? { italic: true } : {}),
          fontFamily: library ? `${library.family}, ${fallback}` : fallback,
          ...(library ? { fontFaces: library.faces } : {}),
          align: (primitive.textAlign as "left" | "center" | "right") ?? "left",
          verticalAlign:
            (primitive.verticalAlign as "top" | "center" | "bottom") ??
            "center",
          lineHeight: primitive.lineHeight ?? 1.2,
          letterSpacing: primitive.letterSpacing ?? 0,
          maxLines: primitive.maximumLines ?? 4,
          autoFit: primitive.autoFit ?? false,
          minFontSize: primitive.minimumFontSize ?? 8,
          padding: primitive.padding ?? 0,
          radius: primitive.cornerRadius ?? 0,
          borderWidth: primitive.borderWidth ?? 0,
          borderColor: safeColor(primitive.borderColor, "#00000000"),
        },
      };
    }
    case "rectangle":
    case "circle":
      return {
        t: "shape",
        placement: true,
        shape: primitive.kind,
        style: {
          fill: safeFill(
            primitive.fillColor,
            primitive.fillGradient,
            "#00000000",
          ),
          stroke: safeColor(primitive.strokeColor, "#FFFFFF"),
          strokeWidth: primitive.strokeWidth ?? 0,
          radius: primitive.cornerRadius ?? 0,
        },
      };
    case "line":
      return {
        t: "shape",
        placement: true,
        shape: "line",
        style: {
          stroke: safeColor(primitive.strokeColor, "#FFFFFF"),
          strokeWidth: primitive.strokeWidth ?? 1,
        },
      };
    default:
      return null;
  }
  void placement;
}

/**
 * The input that the author turned on. Events that the Widget does not declare
 * and events whose target is not on this Player are left out, so a Widget never
 * offers a selection that does nothing.
 */
function projectWidgetInput(
  placement: LayoutPlacement,
  widget: ManifestWidget,
  ctx: LayoutRenderContext,
): RuntimeZoneWidgetInputV1 | null {
  const authored = placement.widgetInput;
  const { visitor } = ctx;
  const declared = widgetInteraction(widget);
  if (!authored || !visitor || !declared) return null;
  const on = Object.fromEntries(
    Object.entries(authored.on ?? {}).filter(
      ([event, action]) =>
        declared.events.includes(event) && canOpen(action, visitor),
    ),
  );
  const usable = declared.input.some((kind) => kind !== "select");
  return usable || Object.keys(on).length > 0
    ? { label: authored.label, input: declared.input, on }
    : null;
}

function canOpen(
  action: InteractionAction,
  targets: InteractionTargets,
): boolean {
  switch (action.action) {
    case "open_layout":
      return targets.layoutIds.includes(action.layoutId);
    case "open_record":
      return targets.recordLayoutIds?.includes(action.layoutId) === true;
    case "open_playlist":
      return targets.playlistIds.includes(action.playlistId);
    case "back":
    case "home":
      return true;
    default:
      return false;
  }
}

function resolvePrimitiveText(
  primitive: LayoutPrimitive,
  ctx: LayoutRenderContext,
): string | null {
  const binding = primitive.binding;
  return binding
    ? resolveBoundText(binding, ctx.dataSources.get(binding.dataSourceId), ctx)
    : (primitive.text ?? "");
}

/**
 * The groups that hide because the value they need is empty, with the groups
 * inside them. A group draws nothing itself, so its members read this.
 */
export function hiddenGroups(
  document: {
    placements: readonly Pick<
      LayoutPlacement,
      "id" | "groupId" | "primitive"
    >[];
  },
  ctx: Pick<LayoutRenderContext, "dataSources" | "at" | "regionalFormat">,
  /** Read by a group that needs a value of the selected item. */
  selected: LayoutRenderContext["dataSources"] = ctx.dataSources,
): Set<string> {
  const groups = document.placements.filter(
    ({ primitive }) => primitive?.kind === "group",
  );
  const hidden = new Set<string>();
  for (const { id, primitive } of groups) {
    const binding = primitive?.binding;
    if (
      binding?.hideWhenEmpty &&
      resolveBoundText(
        binding,
        (binding.record === "selected" ? selected : ctx.dataSources).get(
          binding.dataSourceId,
        ),
        ctx,
      ) === null
    )
      hidden.add(id);
  }
  for (let size = -1; size !== hidden.size;) {
    size = hidden.size;
    for (const { id, groupId } of groups)
      if (groupId && hidden.has(groupId)) hidden.add(id);
  }
  return hidden;
}

/** The text of a binding, or null when it hides because it is empty. */
export function resolveBoundText(
  binding: LayoutBinding,
  source: ManifestDataSource | undefined,
  ctx: Pick<LayoutRenderContext, "at" | "regionalFormat">,
): string | null {
  const normalized = source
    ? normalizeSource(source, ctx.at, ctx.regionalFormat)
    : null;
  // A source without records, such as a current status, has one set of values.
  const record = normalized?.records[0];
  const raw =
    (record?.rawFields ?? normalized?.rawObjectValues)?.[binding.field] ?? "";
  const display =
    (record?.fields ?? normalized?.objectValues)?.[binding.field] ?? "";
  const value =
    binding.format && binding.format !== "text"
      ? formatLayoutBinding(
          raw,
          display,
          binding.format,
          normalized,
          binding.field,
          ctx,
        )
      : display || raw;
  if (!value) {
    if (binding.hideWhenEmpty) {
      return null;
    }
    return binding.fallbackText ?? "";
  }
  return `${binding.prefix ?? ""}${value}${binding.suffix ?? ""}`;
}

/**
 * A number with only the decimals it has, at most two. A percent field carries
 * a ratio, as it does for a Widget: 0.62 is 62%.
 */
function automaticText(
  raw: string,
  type: string | undefined,
  ctx: Pick<LayoutRenderContext, "regionalFormat">,
): string | undefined {
  const value = raw.trim() === "" ? NaN : Number(raw);
  if ((type !== "number" && type !== "percent") || !Number.isFinite(value))
    return undefined;
  // Without this, 0.07 * 100 is 7.000000000000001.
  const shown = Number((type === "percent" ? value * 100 : value).toFixed(2));
  const precision = [0, 1].find((n) => Number(shown.toFixed(n)) === shown) ?? 2;
  return formatValue(shown, {
    format: type,
    precision,
    regionalFormat: ctx.regionalFormat,
  });
}

function formatLayoutBinding(
  raw: string,
  display: string,
  format: string,
  source: ReturnType<typeof normalizeSource> | null,
  field: string,
  ctx: Pick<LayoutRenderContext, "regionalFormat">,
): string {
  if (format === "auto")
    return automaticText(raw, source?.fieldTypes[field], ctx) ?? display;
  return formatValue(raw, {
    format,
    currency: source?.fieldCurrencies[field],
    regionalFormat: ctx.regionalFormat,
  });
}

function clamp01(value: number): number {
  return Math.min(Math.max(value, 0), 1);
}
