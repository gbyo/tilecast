import { useQuery } from "@tanstack/react-query";
import { playlistQueries } from "../data/playlists";
import {
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  formatStudioTitle,
  useDocumentTitle,
} from "../navigation/documentTitle";
import { Navigate, useLocation, useParams } from "react-router";
import { api } from "../api/client";
import { apiErrorMessage } from "../i18n";
import type { PlaylistItem } from "../api/types";
import type { OrganizationRegionalProfile } from "../settings/regionalProfile";
import { useAuth } from "../auth/AuthProvider";
import { PlaylistWidgetPreview } from "../content/PlaylistWidgetPreview";
import { PlaylistLayoutPreview } from "../content/PlaylistLayoutPreview";
import { Button } from "../components/ui/button";
import {
  useNativePresentation,
  usePresentationChrome,
} from "../native-presentation/presentationContext";
import { useOrganizationRegionalProfile } from "../settings/regionalProfile";
import { isInteractiveShortcutTarget } from "../lib/keyboard";
import { playbackDefaultsFromSettings } from "../content/playbackDefaults";
import { useAvailabilityInstant } from "../content/useAvailabilityInstant";
import {
  defaultImageDurationMsForPlayback,
  fallbackDurationMsFor,
  isAvailableAt,
  resolvePlaybackItemSettings,
} from "@tilecast/presentation-model";

export function nextPlaylistPreviewItem(
  index: number,
  length: number,
  direction = 1,
) {
  if (length <= 0) return 0;
  return (index + direction + length) % length;
}

export function resolvePlaylistPreviewItem(
  item: PlaylistItem,
  playback?: Record<string, unknown>,
): PlaylistItem {
  const resolved = resolvePlaybackItemSettings(
    item,
    playback,
    fallbackDurationMsFor(
      item.assetType,
      defaultImageDurationMsForPlayback(playback),
    ),
  );
  return { ...item, ...resolved, durationMs: resolved.durationMs ?? undefined };
}

export function playlistPreviewItemDuration(
  item: PlaylistItem,
  playback?: Record<string, unknown>,
) {
  if (item.assetType === "video") return undefined;
  return resolvePlaylistPreviewItem(item, playback).durationMs;
}

export const PLAYLIST_PREVIEW_FADE_MS = 300;

function mediaStyle(item: PlaylistItem) {
  return {
    objectFit: item.fitMode === "stretch" ? ("fill" as const) : item.fitMode,
  };
}

// Positions the media over the stage. The transition suffix classes stay in
// styles.css beside their keyframes; everything else on this page is Tailwind.
const MEDIA_BASE = "absolute inset-0 block h-full w-full";

function PreviewControl({
  label,
  onClick,
  disabled,
  className = "",
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={`cursor-pointer rounded-lg border border-[#445668] bg-transparent p-0 text-[#f5f7fa] hover:bg-[#202c38] hover:text-[#f5f7fa] dark:hover:bg-[#202c38] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#6f94eb] disabled:cursor-default disabled:text-[#667582] disabled:hover:bg-transparent ${className}`}
    >
      {children}
    </Button>
  );
}

function PreviewMedia({
  item,
  active,
  paused,
  muted,
  csrfToken,
  regional,
  className,
  onReady,
  onDone,
  onError,
}: {
  item: PlaylistItem;
  active: boolean;
  paused: boolean;
  muted: boolean;
  csrfToken: string;
  regional: OrganizationRegionalProfile;
  className: string;
  onReady: () => void;
  onDone: () => void;
  onError: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const widgetItem = item.assetType === "widget";

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (paused) video.pause();
    else void video.play().catch(() => undefined);
  }, [paused]);
  if (item.assetType === "video") {
    return (
      <video
        ref={videoRef}
        className={className}
        src={api.assetPreviewUrl(item.assetId)}
        style={mediaStyle(item)}
        autoPlay={!paused}
        playsInline
        muted={!active || muted || !item.audioEnabled}
        preload="auto"
        onLoadedMetadata={(event) => {
          event.currentTarget.volume = item.volume;
          if (item.videoStartOffsetMs)
            event.currentTarget.currentTime = item.videoStartOffsetMs / 1000;
        }}
        onLoadedData={onReady}
        onTimeUpdate={(event) => {
          if (
            active &&
            item.videoEndOffsetMs &&
            event.currentTarget.currentTime >= item.videoEndOffsetMs / 1000
          )
            onDone();
        }}
        onEnded={() => active && onDone()}
        onError={() => active && onError()}
      />
    );
  }

  if (widgetItem) {
    return (
      <PlaylistWidgetPreview
        item={item}
        active={active}
        csrfToken={csrfToken}
        regional={regional}
        className={className}
        onReady={onReady}
        onError={onError}
      />
    );
  }

  if (item.assetType === "layout") {
    return (
      <PlaylistLayoutPreview
        item={item}
        active={active}
        paused={paused}
        muted={!active || muted || !item.audioEnabled}
        className={className}
        onReady={onReady}
        onError={onError}
      />
    );
  }

  return (
    <img
      className={className}
      src={
        item.assetType === "image"
          ? api.assetPreviewUrl(item.assetId)
          : item.thumbnailUrl
      }
      style={mediaStyle(item)}
      alt=""
      onLoad={onReady}
      onError={() => active && onError()}
    />
  );
}

export function PlaylistPreviewPage({
  publishedId,
  onComplete,
}: {
  publishedId?: string;
  /** Called after the last item. Without it the playlist repeats. */
  onComplete?: () => void;
} = {}) {
  const { t } = useTranslation("playlists");
  const regional = useOrganizationRegionalProfile();
  const { id: routeId = "" } = useParams();
  const id = publishedId ?? routeId;
  const location = useLocation();
  const auth = useAuth();
  const presentation = useNativePresentation();
  const query = useQuery({
    queryKey: publishedId
      ? playlistQueries.published(id).queryKey
      : playlistQueries.detail(id).queryKey,
    queryFn: () =>
      publishedId ? api.playlist(id, "published") : api.playlist(id),
    enabled: Boolean(id && auth.status?.authenticated),
  });
  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: api.settings,
    enabled: Boolean(id && auth.status?.authenticated),
  });
  const playback = useMemo(
    () => playbackDefaultsFromSettings(settingsQuery.data?.values),
    [settingsQuery.data?.values],
  );
  // In a native presentation the sheet's header carries the name and Close.
  usePresentationChrome({
    header: query.data
      ? {
          title: query.data.name,
          navigation: "close",
          navigationLabel: t("preview.close"),
        }
      : undefined,
    size: "full",
  });
  const availabilityWindows = useMemo(
    () => query.data?.items ?? [],
    [query.data?.items],
  );
  const availabilityAt = useAvailabilityInstant(availabilityWindows);
  const resolvedItems = useMemo(
    () =>
      (query.data?.items ?? []).map((item) =>
        resolvePlaylistPreviewItem(item, playback),
      ),
    [query.data?.items, playback],
  );
  const items = useMemo(
    () =>
      resolvedItems.filter((item) =>
        playlistPreviewItemAvailable(item, availabilityAt),
      ),
    [resolvedItems, availabilityAt],
  );
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(Boolean(publishedId));
  const [failed, setFailed] = useState(false);
  const [crossfade, setCrossfade] = useState<{
    outgoing: PlaylistItem;
    outgoingKey: string;
    incomingId: string;
    ready: boolean;
  }>();
  const [playbackVisit, setPlaybackVisit] = useState(0);
  const [readyItemKey, setReadyItemKey] = useState<string>();
  const indexRef = useRef(0);
  const current = items[index % Math.max(items.length, 1)];
  const currentItemKey = current
    ? `${query.data?.id ?? ""}:${query.data?.revision ?? ""}:${current.id}:${playbackVisit}`
    : "";

  const move = useCallback(
    (direction: number) => {
      const previousIndex = indexRef.current;
      const nextIndex = nextPlaylistPreviewItem(
        previousIndex,
        items.length,
        direction,
      );
      if (nextIndex !== previousIndex) setPlaybackVisit((visit) => visit + 1);
      const outgoing = items[previousIndex];
      const incoming = items[nextIndex];
      if (
        outgoing &&
        incoming &&
        outgoing.id !== incoming.id &&
        incoming.transition === "crossfade"
      ) {
        setCrossfade({
          outgoing,
          outgoingKey: currentItemKey,
          incomingId: incoming.id,
          ready: false,
        });
      } else {
        setCrossfade(undefined);
      }
      setFailed(false);
      indexRef.current = nextIndex;
      setIndex(nextIndex);
    },
    [items, currentItemKey],
  );
  const advance = useCallback(() => {
    if (onComplete && indexRef.current >= items.length - 1) onComplete();
    else move(1);
  }, [items.length, move, onComplete]);

  useEffect(() => {
    indexRef.current = 0;
    setIndex(0);
    setCrossfade(undefined);
  }, [query.data?.id, query.data?.revision]);
  useEffect(() => {
    if (index >= items.length) {
      indexRef.current = 0;
      setIndex(0);
      setPlaybackVisit((visit) => visit + 1);
      setCrossfade(undefined);
    }
  }, [index, items.length]);
  useEffect(() => setFailed(false), [current?.id]);
  useEffect(() => {
    if (!crossfade?.ready) return;
    const timer = window.setTimeout(
      () => setCrossfade(undefined),
      PLAYLIST_PREVIEW_FADE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [crossfade?.incomingId, crossfade?.ready]);
  useDocumentTitle(
    publishedId || presentation
      ? undefined
      : query.data
        ? t("preview.documentTitle", { name: query.data.name })
        : formatStudioTitle(t("library.title")),
  );
  useEffect(() => {
    if (
      !current ||
      paused ||
      current.assetType === "video" ||
      readyItemKey !== currentItemKey
    )
      return;
    const timer = window.setTimeout(
      advance,
      playlistPreviewItemDuration(current, playback),
    );
    return () => window.clearTimeout(timer);
  }, [advance, current, currentItemKey, paused, readyItemKey, playback]);
  useEffect(() => {
    if (publishedId) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isInteractiveShortcutTarget(event.target))
        return;
      if (event.key === "ArrowRight") move(1);
      else if (event.key === "ArrowLeft") move(-1);
      else if (event.key === " ") {
        event.preventDefault();
        setPaused((value) => !value);
      } else return;
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [move, publishedId]);

  if (
    publishedId &&
    (query.isLoading ||
      settingsQuery.isLoading ||
      query.isError ||
      settingsQuery.isError)
  )
    return null;
  if (auth.isLoading)
    return (
      <main className="fixed inset-0 isolate grid min-h-dvh min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] bg-[#05070a] text-[#f5f7fa]">
        {t("preview.loading")}
      </main>
    );
  if (!auth.status?.authenticated) {
    const returnTo = `${location.pathname}${location.search}${location.hash}`;
    return (
      <Navigate
        to={
          auth.status?.setupRequired
            ? "/setup"
            : `/login?returnTo=${encodeURIComponent(returnTo)}`
        }
        replace
      />
    );
  }
  if (query.isLoading || settingsQuery.isLoading)
    return (
      <main className="fixed inset-0 isolate grid min-h-dvh min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] bg-[#05070a] text-[#f5f7fa]">
        {t("preview.loading")}
      </main>
    );
  if (query.isError || settingsQuery.isError || !query.data)
    return (
      <main className="fixed inset-0 isolate grid min-h-dvh min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] place-content-center gap-2 bg-[#05070a] text-center text-[#f5f7fa]">
        <strong>{t("preview.unavailableTitle")}</strong>
        <span className="text-[#aab8c5]">
          {(query.error ?? settingsQuery.error) instanceof Error
            ? apiErrorMessage(query.error ?? settingsQuery.error)
            : t("preview.loadError")}
        </span>
      </main>
    );

  const Container = publishedId ? "div" : "main";
  return (
    <Container
      className={
        publishedId
          ? "grid h-full min-w-0 grid-rows-1 bg-black text-white"
          : "fixed inset-0 isolate grid min-h-dvh min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] bg-[#05070a] text-[#f5f7fa]"
      }
    >
      {!publishedId && (
        <header className="relative z-[2] flex items-center justify-between gap-2.5 border-b border-[#283440] bg-[#0e141be8] px-4 py-3">
          <div className="grid min-w-0 gap-0.5">
            {!presentation && (
              <strong className="truncate">{query.data.name}</strong>
            )}
            <span aria-live="polite" className="truncate text-[#aab8c5]">
              {current
                ? t("preview.position", {
                    index: index + 1,
                    total: items.length,
                    name: current.assetName,
                  })
                : t("preview.noItems")}
            </span>
          </div>
          {!presentation && (
            <PreviewControl
              label={t("preview.close")}
              onClick={() => window.close()}
            >
              <X size={20} aria-hidden="true" />
            </PreviewControl>
          )}
        </header>
      )}

      <section
        className="relative grid min-h-0 place-items-center overflow-hidden bg-black"
        aria-label={t("preview.regionLabel")}
      >
        {!current ? (
          <div className="grid gap-1.5 p-6 text-center">
            <strong>{t("preview.noItems")}</strong>
            <span className="text-[#aab8c5]">{t("preview.emptyHint")}</span>
          </div>
        ) : failed ? (
          <div className="grid gap-1.5 p-6 text-center">
            <strong>{current.assetName}</strong>
            <span className="text-[#aab8c5]">{t("preview.itemError")}</span>
          </div>
        ) : (
          <>
            <PreviewMedia
              key={currentItemKey}
              item={current}
              active
              paused={paused}
              muted={muted}
              csrfToken={auth.status.csrfToken ?? ""}
              regional={regional}
              className={`${MEDIA_BASE} ${crossfade ? "playlist-preview-page__media--incoming" : `playlist-preview-page__media--${current.transition}`}`}
              onReady={() => {
                setReadyItemKey(currentItemKey);
                setCrossfade((value) =>
                  value?.incomingId === current.id
                    ? value.ready
                      ? value
                      : { ...value, ready: true }
                    : value,
                );
              }}
              onDone={advance}
              onError={() => {
                setReadyItemKey(undefined);
                setCrossfade(undefined);
                // A visitor's Playlist has no controls, so it skips the item.
                if (onComplete) advance();
                else setFailed(true);
              }}
            />
            {crossfade && (
              <PreviewMedia
                key={crossfade.outgoingKey}
                item={crossfade.outgoing}
                active={false}
                paused={paused}
                muted
                csrfToken={auth.status.csrfToken ?? ""}
                regional={regional}
                className={`${MEDIA_BASE} playlist-preview-page__media--outgoing${crossfade.ready ? " playlist-preview-page__media--outgoing-active" : ""}`}
                onReady={() => undefined}
                onDone={() => undefined}
                onError={() => undefined}
              />
            )}
          </>
        )}
      </section>

      {!publishedId && (
        <footer className="relative z-[2] flex items-center justify-center gap-2.5 border-t border-[#283440] bg-[#0e141be8] px-4 py-3">
          <PreviewControl
            label={t("preview.previous")}
            onClick={() => move(-1)}
            disabled={!current}
          >
            <SkipBack size={20} aria-hidden="true" />
          </PreviewControl>
          <PreviewControl
            label={paused ? t("preview.resume") : t("preview.pause")}
            onClick={() => setPaused((value) => !value)}
            disabled={!current}
          >
            {paused ? (
              <Play size={22} aria-hidden="true" />
            ) : (
              <Pause size={22} aria-hidden="true" />
            )}
          </PreviewControl>
          <PreviewControl
            label={t("preview.next")}
            onClick={() => move(1)}
            disabled={!current}
          >
            <SkipForward size={20} aria-hidden="true" />
          </PreviewControl>
          <PreviewControl
            label={muted ? t("preview.unmute") : t("preview.mute")}
            onClick={() => setMuted((value) => !value)}
            disabled={!current}
            className="ml-4"
          >
            {muted ? (
              <VolumeX size={20} aria-hidden="true" />
            ) : (
              <Volume2 size={20} aria-hidden="true" />
            )}
          </PreviewControl>
        </footer>
      )}
    </Container>
  );
}

export function playlistPreviewItemAvailable(
  item: PlaylistItem,
  now = Date.now(),
) {
  return item.assetStatus === "ready" && isAvailableAt(item, new Date(now));
}
