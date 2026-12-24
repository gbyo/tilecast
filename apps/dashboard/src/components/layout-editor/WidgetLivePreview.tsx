import { contentQueries } from "../../data/content";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  browserClock,
  createZoneActor,
  type ZoneTimingEntry,
} from "@tilecast/player-runtime/zone-playback";
import { PlaylistWidgetPreview } from "../../content/PlaylistWidgetPreview";
import { useAuth } from "../../auth/AuthProvider";
import { cropCss } from "@tilecast/player-runtime/layout-effects";
import { specFromYouTube } from "@tilecast/player-runtime/projection";
import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { Image as ImageIcon, ListVideo } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import type { WidgetMountState } from "@tilecast/widget-sdk/mount";
import { layoutPreviewDateToMs, V2ZonePreview } from "./V2ZonePreview";
import type { LayoutCaptureCoordinator } from "./layoutCaptureReadiness";
import type { SelectedRecord } from "../../content/selectedRecord";
import { VisitorWidgets } from "./visitorWidgets";
import { studioPreviewComponent } from "../../content/studioWidgets";
import { api } from "../../api/client";
import {
  isAvailableAt,
  nextAvailabilityTransition,
  defaultImageDurationMsForPlayback,
  fallbackDurationMsFor,
  isPlaylistZoneItem,
  resolvePlaybackItemSettings,
  resolvePlaylistAdvance,
  resolveZoneFallback,
} from "@tilecast/presentation-model";
import { playbackDefaultsFromSettings } from "../../content/playbackDefaults";
import { useOrganizationRegionalProfile } from "../../settings/regionalProfile";
import { canvasLength } from "./layoutPrimitiveStyle";
import type {
  Asset,
  LayoutPlacement,
  Playlist,
  PlaylistItem,
} from "../../api/types";

export function assetPreviewStyle(
  playback: LayoutPlacement["playback"],
): CSSProperties {
  const { fit, cornerRadius, crop } = playback ?? {};
  return {
    objectFit:
      fit === "cover" ? "cover" : fit === "stretch" ? "fill" : "contain",
    borderRadius: cornerRadius ? canvasLength(cornerRadius) : undefined,
    ...(fit === "cover" ? cropCss(crop) : {}),
  };
}

/** Cuts off what a zoomed picture draws outside its box. */
export function CropFrame({
  playback,
  children,
}: {
  playback: LayoutPlacement["playback"];
  children: ReactNode;
}) {
  if (!playback?.crop || playback.fit !== "cover") return children;
  return (
    <div
      className="size-full overflow-hidden"
      style={{ borderRadius: assetPreviewStyle(playback).borderRadius }}
    >
      {children}
    </div>
  );
}

function PreviewVideo({
  paused,
  ...props
}: ComponentProps<"video"> & { paused?: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = videoRef.current;
    if (!video || paused === undefined) return;
    if (paused) video.pause();
    else void video.play().catch(() => undefined);
  }, [paused]);
  return <video {...props} ref={videoRef} autoPlay={!paused} />;
}

export function AssetPlaybackPreview({
  asset,
  placement,
  paused,
  muted,
}: {
  asset: Asset;
  placement: LayoutPlacement;
  paused?: boolean;
  muted?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  // Another asset starts fresh; adjusted while rendering, not in an effect.
  const [failedAssetId, setFailedAssetId] = useState(asset.id);
  if (asset.id !== failedAssetId) {
    setFailedAssetId(asset.id);
    setFailed(false);
  }
  if (failed || (asset.type !== "image" && asset.type !== "video"))
    return (
      <div className="layout-placement-placeholder">
        <ImageIcon size={22} />
        <span>{asset.name}</span>
      </div>
    );
  const common = {
    className: "layout-asset-placement layout-asset-placement--playback",
    src: api.assetPreviewUrl(asset.id),
    style: assetPreviewStyle(placement.playback),
    onError: () => setFailed(true),
  };
  return (
    <CropFrame playback={placement.playback}>
      {asset.type === "video" ? (
        <PreviewVideo
          {...common}
          paused={paused}
          playsInline
          loop={placement.playback?.loop ?? true}
          muted={Boolean(muted) || (placement.playback?.muted ?? true)}
          preload="auto"
        />
      ) : (
        <img {...common} alt="" draggable={false} />
      )}
    </CropFrame>
  );
}

export function playlistPreviewDuration(
  item: PlaylistItem,
  playback?: Record<string, unknown>,
) {
  // Videos advance at the authored end offset or the media's natural end.
  if (item.assetType === "video") return undefined;
  const settings = resolvePlaybackItemSettings(
    item,
    playback,
    fallbackDurationMsFor(
      item.assetType,
      defaultImageDurationMsForPlayback(playback),
    ),
  );
  return settings.durationMs ?? undefined;
}

export {
  isPlaylistZoneMediaItem,
  isPlaylistZoneItem,
} from "@tilecast/presentation-model";

export function nextPlaylistPreviewIndex(
  index: number,
  length: number,
  loop: boolean,
) {
  return resolvePlaylistAdvance(index, length, loop).nextIndex;
}

export function availablePlaylistZoneItems(
  playlist: Playlist,
  assetsById: Map<string, Asset>,
  at: Date,
): PlaylistItem[] {
  return playlist.items.filter((item) => {
    const asset = assetsById.get(item.assetId);
    return (
      item.assetStatus === "ready" &&
      isPlaylistZoneItem(item) &&
      Boolean(asset) &&
      isAvailableAt(item, at) &&
      isAvailableAt(asset, at)
    );
  });
}

export interface ZoneCaptureTracking {
  /** Coordinator owned by the Layout editor canvas. */
  coordinator: LayoutCaptureCoordinator;
  /** Placement id the zone reports under. */
  zoneId: string;
}

export function PlaylistZonePreview({
  placement,
  playlist,
  assetsById,
  previewDate,
  paused,
  muted,
}: {
  placement: LayoutPlacement;
  playlist: Playlist;
  assetsById: Map<string, Asset>;
  /** Layout-selected instant interpreted in the organization timezone. */
  previewDate?: string;
  paused?: boolean;
  muted?: boolean;
}) {
  const { t } = useTranslation("layouts");
  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: api.settings,
  });
  const playback = useMemo(
    () => playbackDefaultsFromSettings(settingsQuery.data?.values),
    [settingsQuery.data?.values],
  );
  const regional = useOrganizationRegionalProfile();
  const fixedAvailabilityAt = layoutPreviewDateToMs(
    previewDate,
    regional.timezone,
  );
  const [liveAvailabilityAt, setLiveAvailabilityAt] = useState(() =>
    Date.now(),
  );
  const availabilityAtMs = fixedAvailabilityAt ?? liveAvailabilityAt;
  const availabilityWindows = useMemo(
    () =>
      playlist.items.flatMap((item) => [item, assetsById.get(item.assetId)]),
    [playlist.items, assetsById],
  );
  const nextTransition = useMemo(
    () =>
      fixedAvailabilityAt === null
        ? nextAvailabilityTransition(
            availabilityWindows,
            new Date(availabilityAtMs),
          )
        : null,
    [availabilityAtMs, availabilityWindows, fixedAvailabilityAt],
  );
  useEffect(() => {
    if (fixedAvailabilityAt !== null || !nextTransition) return;
    // Browsers clamp an overflowing timeout to almost zero. Wake in bounded
    // steps for far-future windows and reevaluate at each step.
    const delayMs = Math.min(
      2_147_483_647,
      Math.max(0, nextTransition.getTime() - Date.now()) + 1,
    );
    const timer = window.setTimeout(
      () => setLiveAvailabilityAt(Date.now()),
      delayMs,
    );
    return () => window.clearTimeout(timer);
  }, [fixedAvailabilityAt, nextTransition]);
  const items = useMemo(
    () =>
      availablePlaylistZoneItems(
        playlist,
        assetsById,
        new Date(availabilityAtMs),
      ),
    [assetsById, availabilityAtMs, playlist],
  );
  const timing = useMemo(
    (): ZoneTimingEntry[] =>
      items.map((item) => ({
        id: item.id,
        kind:
          item.assetType === "video"
            ? "video"
            : item.assetType === "widget"
              ? assetsById.get(item.assetId)?.widget?.provider === "youtube"
                ? "remote-web"
                : "widget"
              : "image",
        durationMs: playlistPreviewDuration(item, playback) ?? null,
        videoStartOffsetMs: item.videoStartOffsetMs,
        videoEndOffsetMs: item.videoEndOffsetMs,
        ...(assetsById.get(item.assetId)?.widget?.provider === "youtube"
          ? {
              remoteWeb:
                specFromYouTube(
                  assetsById.get(item.assetId)!.widget!.configuration,
                  null,
                ) ?? undefined,
            }
          : {}),
      })),
    [items, playback, assetsById],
  );
  const actor = useMemo(
    () =>
      createZoneActor({
        items: timing,
        loop: placement.playback?.loop,
        clock: browserClock(),
        onReady() {},
      }),
    [timing, placement.playback?.loop],
  );
  const subscribe = useCallback(
    (notify: () => void) => {
      const subscription = actor.subscribe(notify);
      return () => subscription.unsubscribe();
    },
    [actor],
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    () => actor.getSnapshot(),
    () => actor.getSnapshot(),
  );
  useEffect(() => {
    actor.start();
    return () => {
      actor.send({ type: "PAUSE", epoch: actor.getSnapshot().context.epoch });
      actor.stop();
    };
  }, [actor]);
  const index = Math.max(0, snapshot.context.shown - 1);
  const epoch = snapshot.context.epoch;
  const loaded = useRef<{ actor: typeof actor; epoch: number } | null>(null);
  useEffect(() => {
    if (paused === undefined) return;
    const currentEpoch = actor.getSnapshot().context.epoch;
    actor.send({ type: paused ? "PAUSE" : "RESUME", epoch: currentEpoch });
    if (
      !paused &&
      loaded.current?.actor === actor &&
      loaded.current.epoch === currentEpoch
    )
      actor.send({ type: "MEDIA_READY", epoch: currentEpoch });
  }, [actor, paused]);
  const [lastGoodItemId, setLastGoodItemId] = useState<string | null>(null);
  const current = items[index % Math.max(1, items.length)];
  useEffect(() => {
    setLastGoodItemId(null);
  }, [actor, playlist.id, playlist.revision]);

  const fallback = placement.playback?.fallback ?? "background";
  const failed = snapshot.context.failed;
  const previous = lastGoodItemId
    ? items.find((item) => item.id === lastGoodItemId)
    : undefined;
  const fallbackDecision = resolveZoneFallback(
    failed,
    fallback,
    previous !== undefined,
  );
  const shownItem = fallbackDecision === "previous" ? previous : current;
  const asset = shownItem ? assetsById.get(shownItem.assetId) : undefined;
  const failCurrent = useCallback(
    () => actor.send({ type: "MEDIA_FAILED", epoch }),
    [actor, epoch],
  );
  const endCurrent = useCallback(
    () => actor.send({ type: "MEDIA_ENDED", epoch }),
    [actor, epoch],
  );
  const markCurrentReady = useCallback(() => {
    if (
      !current ||
      shownItem?.id !== current.id ||
      actor.getSnapshot().context.epoch !== epoch
    )
      return;
    setLastGoodItemId(current.id);
    loaded.current = { actor, epoch };
    actor.send({ type: "MEDIA_READY", epoch });
  }, [actor, current, shownItem?.id, epoch]);

  if (!current)
    return (
      <div className="layout-playlist-zone">
        <ListVideo size={22} />
        <strong>{playlist.name}</strong>
        <span>
          {playlist.items.some((item) => item.assetStatus === "ready") &&
          !playlist.items.some(
            (item) => item.assetStatus === "ready" && isPlaylistZoneItem(item),
          )
            ? t("preview.zoneUnsupported")
            : t("preview.zoneEmpty")}
        </span>
      </div>
    );
  if (fallbackDecision === "hide") return null;
  if (fallbackDecision === "background")
    return <div className="layout-playlist-preview" aria-hidden="true" />;
  if (!asset)
    return (
      <div className="layout-placement-placeholder">
        <ListVideo size={22} />
        <span>{shownItem?.assetName ?? current.assetName}</span>
      </div>
    );
  const itemPlayback = resolvePlaybackItemSettings(
    shownItem!,
    playback,
    fallbackDurationMsFor(
      shownItem!.assetType,
      defaultImageDurationMsForPlayback(playback),
    ),
  );
  const finishVideo = (video: HTMLVideoElement) => {
    if (shownItem!.id !== current.id) return;
    video.pause();
    const loop = placement.playback?.loop !== false;
    if (loop && nextPlaylistPreviewIndex(index, items.length, loop) === index) {
      video.currentTime = (shownItem!.videoStartOffsetMs ?? 0) / 1000;
      void video.play().catch(failCurrent);
    } else {
      actor.send({ type: "MEDIA_ENDED", epoch });
    }
  };
  const fit = placement.playback?.fit ?? itemPlayback.fitMode;
  const radius = placement.playback?.cornerRadius;
  const className = `layout-playlist-preview${!failed && (itemPlayback.transition === "fade" || itemPlayback.transition === "crossfade") ? " layout-playlist-preview--fade" : ""}`;
  if (asset.type === "widget")
    return (
      <ZoneWidgetPreview
        key={`${actor.sessionId}-${shownItem!.id}-${epoch}`}
        item={shownItem!}
        placement={placement}
        previewDate={previewDate}
        className={className}
        onReady={markCurrentReady}
        onError={failCurrent}
        onEnded={endCurrent}
      />
    );
  if (asset.type !== "image" && asset.type !== "video")
    return (
      <div className="layout-placement-placeholder">
        <ListVideo size={22} />
        <span>{t("preview.zoneUnsupported")}</span>
      </div>
    );
  if (asset.type === "video")
    return (
      <PreviewVideo
        key={`${actor.sessionId}-${shownItem!.id}-${epoch}`}
        className={className}
        src={api.assetPreviewUrl(asset.id)}
        style={assetPreviewStyle({ fit, cornerRadius: radius })}
        paused={paused}
        playsInline
        muted={
          Boolean(muted) ||
          (placement.playback?.muted ?? !itemPlayback.audioEnabled)
        }
        preload="auto"
        onLoadedMetadata={(event) => {
          event.currentTarget.volume = itemPlayback.volume;
          if (shownItem!.videoStartOffsetMs)
            event.currentTarget.currentTime =
              shownItem!.videoStartOffsetMs / 1000;
        }}
        onLoadedData={markCurrentReady}
        onTimeUpdate={(event) => {
          if (
            shownItem!.id === current.id &&
            shownItem!.videoEndOffsetMs &&
            event.currentTarget.currentTime >=
              shownItem!.videoEndOffsetMs / 1000
          )
            finishVideo(event.currentTarget);
        }}
        onEnded={(event) => finishVideo(event.currentTarget)}
        onError={shownItem!.id === current.id ? failCurrent : undefined}
      />
    );
  return (
    <img
      key={`${actor.sessionId}-${shownItem!.id}-${epoch}`}
      className={className}
      src={api.assetPreviewUrl(asset.id)}
      style={assetPreviewStyle({ fit, cornerRadius: radius })}
      alt=""
      onLoad={markCurrentReady}
      onError={shownItem!.id === current.id ? failCurrent : undefined}
    />
  );
}

function ZoneWidgetPreview({
  item,
  placement,
  previewDate,
  className,
  onReady,
  onError,
  onEnded,
}: {
  item: PlaylistItem;
  placement: LayoutPlacement;
  previewDate?: string;
  className: string;
  onReady: () => void;
  onError: () => void;
  onEnded: () => void;
}) {
  const auth = useAuth();
  const regional = useOrganizationRegionalProfile();
  return (
    <PlaylistWidgetPreview
      item={item}
      active
      csrfToken={auth.status?.csrfToken ?? ""}
      regional={regional}
      className={className}
      frame={{ width: placement.width, height: placement.height }}
      transparentBackdrop
      previewDate={previewDate}
      onReady={onReady}
      onError={onError}
      onEnded={onEnded}
    />
  );
}

export function AppPlacementPreview({
  asset,
  item,
}: {
  asset?: Asset;
  item: LayoutPlacement;
}) {
  const { t } = useTranslation("layouts");
  if (asset?.thumbnailUrl)
    return (
      <img
        className="layout-asset-placement"
        src={asset.thumbnailUrl}
        alt=""
        style={assetPreviewStyle(item.playback)}
      />
    );
  const provider = asset?.widget?.provider;
  const config = (asset?.widget?.configuration ?? {}) as Record<
    string,
    unknown
  >;
  const background =
    (config.backgroundColor as string | undefined) ?? "#18232D";
  const foreground =
    (config.foregroundColor as string | undefined) ?? "#F5F7FA";
  return (
    <div
      className={`layout-app-placement layout-app-placement--${provider ?? "unknown"}`}
      style={{
        background,
        color: foreground,
      }}
    >
      <span className="layout-app-placement__provider">
        {provider ?? t("preview.unknownProvider")}
      </span>
      <strong>{asset?.name ?? item.name}</strong>
    </div>
  );
}

/**
 * A Widget placed in a Layout zone. Every Widgets V2 Widget renders its real
 * element through the shared preview host, sized to the zone; there is no
 * provider switch and no zone-specific renderer. A Widget without a
 * component (a Web Integration, or a provider still to migrate) shows its
 * library snapshot or a labeled placeholder.
 */
export function WidgetLivePreview({
  asset,
  item,
  previewDate,
  record,
  captureTracking,
}: {
  asset: Asset;
  item: LayoutPlacement;
  /** The Widget shows only this item. */
  record?: SelectedRecord;
  /** Layout-selected preview date (YYYY-MM-DD); absent means live. */
  previewDate?: string;
  /** Present only on the editor canvas, which Layout thumbnails capture. */
  captureTracking?: ZoneCaptureTracking;
}) {
  const definitions = useQuery({
    ...contentQueries.definitions(),
  });
  const provider = asset.widget!.provider;
  const v2 = studioPreviewComponent(definitions.data, provider);
  const visitorWidget = useContext(VisitorWidgets);
  const visitor = useMemo(
    () => (item.widgetInput && visitorWidget?.(item)) || undefined,
    [item, visitorWidget],
  );
  // Register capture-relevant zones while a V2 component is mounted. Static
  // content (snapshots, placeholders) has nothing asynchronous to wait for.
  // The asset id joins the deps so a swapped Widget re-registers as pending.
  const tracked = Boolean(captureTracking && v2);
  useEffect(() => {
    if (!captureTracking || !tracked) return;
    const { coordinator, zoneId } = captureTracking;
    coordinator.register(zoneId);
    return () => coordinator.unregister(zoneId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    captureTracking?.coordinator,
    captureTracking?.zoneId,
    asset.id,
    tracked,
  ]);
  if (v2)
    return (
      <V2ZonePreview
        provider={provider}
        asset={asset}
        // Keep the intrinsic Layout-zone geometry here. WidgetPreviewHost
        // scales the whole mounted surface to the Studio box, so responsive
        // Widget/container-query behavior matches playback instead of being
        // compiled against the already-shrunken preview pixels. Fill lets
        // the zone grow past 100% Studio zoom without underfilling.
        width={item.width}
        height={item.height}
        fit="fill"
        transparentBackdrop
        previewDate={previewDate}
        record={record}
        visitor={visitor}
        onState={
          captureTracking
            ? (state: WidgetMountState) =>
                captureTracking.coordinator.reportMountState(
                  captureTracking.zoneId,
                  state.state,
                )
            : undefined
        }
      />
    );
  return <AppPlacementPreview asset={asset} item={item} />;
}
