/**
 * COMPATIBILITY CODE. Projects widget and layout references into RenderNode
 * trees inside the runtime, for hosts that send references plus a projection
 * context instead of already-projected trees (the WPE host).
 *
 * The projection is the same code the Electron main process runs
 * (compat/projection), at the host-corrected clock. Media is addressed by the
 * manifest's asset/variant identity and translated only through the host's
 * alias table, so the runtime never resolves media itself.
 */
import type {
  ProjectionContextV1,
  RuntimeItem,
  RuntimePresentation,
} from "../host/contract";
import { hasRecord } from "./projection/datasource";
import { ExpiredPublications, expireDataSources } from "./projection/expiry";
import { resolveRegionalFormatting } from "./projection/format";
import {
  layoutFonts,
  renderLayout,
  spanViewport,
} from "./projection/layout-render";
import { renderWidget } from "./projection/widget-render";
import { isRemoteWebWidget, remoteWebForWidget } from "./projection/web-widget";
import {
  FRAME_URI_PREFIX,
  projectWidgetComponent,
} from "../widgets/projection";
import type {
  LayoutDocument,
  ManifestLayoutFont,
  ManifestDataSource,
  ManifestWidget,
} from "./projection/content-types";
import type { Manifest, ManifestPlaylist } from "./projection/types";
import { projectManifestItems } from "./projection/items";
import type {
  InteractionPage,
  InteractionTargets,
} from "@tilecast/presentation-model";

/** The reference player's re-selection cadence. */
export const PROJECTION_INTERVAL_MS = 30_000;

const VARIANT_PREFIX = "tcmedia://variant/";

interface ManifestLayoutEntry {
  id: string;
  document: LayoutDocument;
  fonts?: ManifestLayoutFont[];
}

export interface Projector {
  offsetMs: number;
  needsProjection(presentation: RuntimePresentation): boolean;
  /** Throws when a reference cannot be projected at all. */
  project(
    presentation: RuntimePresentation,
    wallNowMs: number,
  ): RuntimePresentation;
  /** The next wall-clock time at which shown data expires, if any does. */
  nextExpiry(wallNowMs: number): number | null;
  /** The locale that dates and numbers use, for text the Runtime draws. */
  readonly locale: string;
  /** The pages a visitor can open. */
  readonly targets: InteractionTargets;
  /**
   * The items of a linked page, or null when the page cannot show now. Every
   * linked page and its media arrive with the start page, so this needs no
   * request to the host.
   */
  page(page: InteractionPage, wallNowMs: number): RuntimeItem[] | null;
  /** Whether a details page can show a record now. */
  hasRecord(layoutId: string, recordId: string, wallNowMs: number): boolean;
}

const UNAVAILABLE: RuntimePresentation = {
  state: "unavailable",
  title: "Content unavailable",
  message: "Assigned content is not currently available.",
  status: "unavailable",
};

function isWidgetReference(item: RuntimeItem): boolean {
  return (
    item.kind === "widget" &&
    !!item.widget &&
    typeof (item.widget as { widgetAssetId?: unknown }).widgetAssetId ===
      "string"
  );
}

function isLayoutReference(item: RuntimeItem): boolean {
  return (
    item.kind === "layout" &&
    !!item.layout &&
    typeof (item.layout as { layoutId?: unknown }).layoutId === "string"
  );
}

function translateMedia(
  value: unknown,
  media: Map<string, string>,
  frames: Map<string, string>,
  sandboxMedia?: Map<string, string>,
  mediaField = false,
): unknown {
  if (typeof value === "string") {
    if (!mediaField || !value.startsWith(VARIANT_PREFIX)) return value;
    const authorized = media.get(value);
    if (!authorized) throw new Error("Projected media is not authorized");
    return authorized;
  }
  if (Array.isArray(value)) {
    return value.map((entry) =>
      translateMedia(entry, media, frames, sandboxMedia, mediaField),
    );
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    // A projected execution descriptor translates through the host's
    // frame table like media. A canonical reference the host did not
    // authorize rejects the activation; it never reaches an executor.
    if (
      record.kind === "sandboxed" &&
      typeof record.frameUrl === "string" &&
      record.frameUrl.startsWith(FRAME_URI_PREFIX)
    ) {
      const authorized = frames.get(record.frameUrl);
      if (!authorized) throw new Error("Projected frame is not authorized");
      return { ...record, frameUrl: authorized };
    }
    // Only package-contributed components use the host's sandbox-specific
    // media transport. Trusted Widgets and ordinary video/layout surfaces
    // retain their original media aliases. This also handles components
    // nested inside a Layout zone without a separate projector.
    const execution = record.execution;
    const scopedMedia =
      sandboxMedia &&
      execution &&
      typeof execution === "object" &&
      (execution as Record<string, unknown>).kind === "sandboxed"
        ? sandboxMedia
        : media;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      out[key] = translateMedia(
        record[key],
        scopedMedia,
        frames,
        sandboxMedia,
        mediaField ||
          ["src", "fallbackSrc", "backgroundImage", "media"].includes(key),
      );
    }
    return out;
  }
  return value;
}

export function presentationNeedsProjection(
  presentation: RuntimePresentation,
): boolean {
  return (
    presentation.state === "playing" &&
    presentation.items.some(
      (item) => isWidgetReference(item) || isLayoutReference(item),
    )
  );
}

/**
 * Build a projector for one activation, or null when the host sent no
 * projection context. A presentation that needs one then fails to project,
 * and the activation is rejected rather than shown partially.
 * `expiredPublications` outlives the projector, so a later activation that
 * presents an expired publication again keeps it expired.
 */
export function createProjector(
  context: ProjectionContextV1 | undefined,
  expiredPublications?: ExpiredPublications,
): Projector | null {
  if (!context || typeof context !== "object") return null;
  const raw = (context.manifest ?? {}) as Record<string, unknown>;
  const widgets = new Map<string, ManifestWidget>();
  for (const widget of (raw["widgets"] as ManifestWidget[] | undefined) ?? []) {
    widgets.set(widget.assetId, widget);
  }
  const sources = new Map<string, ManifestDataSource>();
  for (const source of (raw["dataSources"] as
    ManifestDataSource[] | undefined) ?? []) {
    sources.set(source.id, source);
  }
  const layouts = new Map<string, ManifestLayoutEntry>();
  for (const layout of (raw["layouts"] as ManifestLayoutEntry[] | undefined) ??
    []) {
    layouts.set(layout.id, layout);
  }
  const single = raw["layout"] as ManifestLayoutEntry | undefined;
  if (single) layouts.set(single.id, single);
  const media = new Map<string, string>();
  for (const alias of context.media ?? []) {
    media.set(
      `${VARIANT_PREFIX}${alias.assetId}/${alias.variantId}`,
      alias.uri,
    );
  }
  const sandboxMedia = context.widgetMedia
    ? new Map(
        context.widgetMedia.map((alias) => [
          `${VARIANT_PREFIX}${alias.assetId}/${alias.variantId}`,
          alias.uri,
        ]),
      )
    : undefined;
  const frames = new Map<string, string>();
  for (const entry of context.widgetFrames ?? []) {
    if (
      typeof entry.packageId !== "string" ||
      entry.packageId === "" ||
      typeof entry.frameDigest !== "string" ||
      entry.frameDigest === "" ||
      typeof entry.uri !== "string" ||
      entry.uri === ""
    ) {
      throw new Error("Projection context carries a malformed frame entry");
    }
    frames.set(
      `${FRAME_URI_PREFIX}${entry.packageId}/${entry.frameDigest}`,
      entry.uri,
    );
  }
  const manifest = {
    ...raw,
    assets: (raw["assets"] as unknown[]) ?? [],
    playlists: (raw["playlists"] as unknown[]) ?? [],
  } as unknown as Manifest;
  const offsetMs = Number.isFinite(context.clockOffsetMs)
    ? context.clockOffsetMs
    : 0;
  const playback =
    context.playback && typeof context.playback === "object"
      ? context.playback
      : undefined;
  // The same regional formatting the Electron main process resolves from
  // the same configuration section.
  const regionalFormat = resolveRegionalFormatting(
    playback?.["regionalFormat"],
  );

  const playlists = new Map<string, ManifestPlaylist>();
  for (const playlist of [
    ...manifest.playlists,
    manifest.playlist,
    manifest.directFallbackPlaylist,
  ]) {
    if (playlist) playlists.set(playlist.id, playlist);
  }

  /** Layouts by what opens them. Only a selected record opens a details page. */
  const byRecord = (details: boolean) =>
    [...layouts.values()]
      .filter(
        ({ document }) =>
          (document?.interaction?.record?.dataSourceId !== undefined) ===
          details,
      )
      .map(({ id }) => id);
  const targets: InteractionTargets = {
    layoutIds: byRecord(false),
    recordLayoutIds: byRecord(true),
    playlistIds: [...playlists.keys()],
  };

  const projector: Projector = {
    offsetMs,
    needsProjection: presentationNeedsProjection,
    locale: regionalFormat.locale,
    targets,
    hasRecord(layoutId, recordId, wallNowMs) {
      const source =
        layouts.get(layoutId)?.document?.interaction?.record?.dataSourceId;
      if (!source) return false;
      const { dataSources } = expireDataSources(
        sources,
        wallNowMs + offsetMs,
        expiredPublications,
      );
      return hasRecord(dataSources.get(source), recordId);
    },
    page(page, wallNowMs) {
      let items: RuntimeItem[];
      if (page.kind === "layout") {
        if (
          page.recordId !== undefined &&
          !projector.hasRecord(page.layoutId, page.recordId, wallNowMs)
        )
          return null;
        items = [
          {
            id: `page:${page.layoutId}`,
            kind: "layout",
            src: "",
            durationMs: null,
            fitMode: "contain",
            transition: "fade",
            audioEnabled: false,
            volume: 0,
            videoStartOffsetMs: null,
            videoEndOffsetMs: null,
            layout: { layoutId: page.layoutId },
          },
        ];
      } else if (page.kind === "playlist") {
        const playlist = playlists.get(page.playlistId);
        if (!playlist) return null;
        items = projectManifestItems(
          manifest,
          playlist.items,
          playback,
          new Date(wallNowMs + offsetMs),
          context.media ?? [],
          { website: context.website },
        );
      } else {
        return null;
      }
      const projected = projectItems(
        { state: "playing", items, generation: 0 },
        wallNowMs,
        page.kind === "layout" ? { recordId: page.recordId } : null,
      );
      return projected.state === "playing" && projected.items.length > 0
        ? projected.items
        : null;
    },
    nextExpiry(wallNowMs) {
      const { next } = expireDataSources(
        sources,
        wallNowMs + offsetMs,
        expiredPublications,
      );
      return next === null ? null : next - offsetMs;
    },
    project(presentation, wallNowMs) {
      return projectItems(
        presentation,
        wallNowMs,
        presentation.state === "playing" &&
          !presentation.synchronized &&
          !presentation.interaction
          ? {}
          : null,
      );
    },
  };

  /** `visitor` is null where nobody can use the content. */
  function projectItems(
    presentation: RuntimePresentation,
    wallNowMs: number,
    visitor: { recordId?: string } | null,
  ): RuntimePresentation {
    if (presentation.state !== "playing") return presentation;
    if (!presentationNeedsProjection(presentation)) return presentation;
    const at = new Date(wallNowMs + offsetMs);
    const { dataSources } = expireDataSources(
      sources,
      at.getTime(),
      expiredPublications,
    );
    const items: RuntimeItem[] = [];
    for (const item of presentation.items) {
      if (isWidgetReference(item)) {
        const id = (item.widget as { widgetAssetId: string }).widgetAssetId;
        const widget = widgets.get(id);
        if (widget && isRemoteWebWidget(widget)) {
          // A web or YouTube Widget plays as a remote web item; the same
          // surface shows it at the root and inside a Layout zone.
          const remoteWeb = remoteWebForWidget(widget, manifest.assets, at, {
            screenId: manifest.screenId,
            dataSources,
          });
          if (remoteWeb) {
            const { widget: _reference, ...rest } = item;
            void _reference;
            items.push({
              ...rest,
              kind: widget.provider === "youtube" ? "youtube" : "website",
              src:
                remoteWeb.content.kind === "page" ? remoteWeb.content.url : "",
              remoteWeb: translateMedia(
                remoteWeb,
                media,
                frames,
                sandboxMedia,
              ) as RuntimeItem["remoteWeb"],
            });
          }
          continue;
        }
        const payload = !widget
          ? null
          : widget.presentation?.kind === "component"
            ? projectWidgetComponent(widget, {
                dataSources,
                assets: manifest.assets,
                regionalFormat,
                at,
              })
            : renderWidget(widget, {
                dataSources,
                at,
                assets: manifest.assets,
                regionalFormat,
              });
        // The reference player skips an item that cannot render and keeps
        // the rest of the playlist.
        if (payload) {
          items.push({
            ...item,
            widget: translateMedia(
              payload,
              media,
              frames,
              sandboxMedia,
            ) as RuntimeItem["widget"],
          });
        }
      } else if (isLayoutReference(item)) {
        const id = (item.layout as { layoutId: string }).layoutId;
        const layout = layouts.get(id);
        const payload = layout
          ? renderLayout(
              layout.document,
              {
                manifest,
                widgets,
                dataSources,
                at,
                playback,
                regionalFormat,
                fonts: layoutFonts(layout.fonts),
                ...(visitor
                  ? { visitor: targets, recordId: visitor.recordId }
                  : {}),
              },
              spanViewport(manifest),
            )
          : null;
        if (payload) {
          items.push({
            ...item,
            layout: translateMedia(
              payload,
              media,
              frames,
              sandboxMedia,
            ) as RuntimeItem["layout"],
          });
        }
      } else {
        items.push(item);
      }
    }
    return items.length > 0 ? { ...presentation, items } : UNAVAILABLE;
  }
  return projector;
}
