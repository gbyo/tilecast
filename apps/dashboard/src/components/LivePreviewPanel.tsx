import { screenQueries } from "../data/screens";

import { formatBytes } from "../lib/formatBytes";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Clock3,
  ImageOff,
  Monitor,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Video,
  WifiOff,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useScreenPreviewSession } from "./useScreenPreviewSession";
import { livePreviewFrameStyle } from "./livePreviewFrameStyle";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api } from "../api/client";
import type { WireScreenPreview } from "../api/domains/screens";
import type { PlayerHealth, Screen } from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { apiErrorMessage, useFormatLocale } from "../i18n";
import {
  presentationPath,
  useOpenNativePresentation,
} from "../native-presentation/openNativePresentation";
import { LiveStreamDialog } from "./LiveStreamDialog";
import { Button } from "./ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "./ui/card";
import {
  livePreviewState,
  previewAge,
  previewUnavailableMessage,
  rendererStartupFailure,
} from "./livePreviewState";

const METADATA_REFRESH_MILLIS = 5_000;
type LivePreviewDisplayState =
  ReturnType<typeof livePreviewState> | "image-error";

const captureAgeToneClasses = {
  fresh: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300",
  aging: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  old: "bg-destructive/10 text-destructive",
} as const;

export function LivePreviewPanel({
  screenId,
  health,
  onOpenHistory,
}: {
  screenId: string;
  health?: PlayerHealth;
  onOpenHistory?: () => void;
}) {
  const auth = useAuth();
  const { t } = useTranslation(["screens", "common", "alerts"]);
  const formatLocale = useFormatLocale();
  const openNativePresentation = useOpenNativePresentation();
  const [manualRefreshError, setManualRefreshError] = useState<string | null>(
    null,
  );
  const [watchingLive, setWatchingLive] = useState(false);
  const screen = useQuery({
    ...screenQueries.detail(screenId),
    refetchInterval: 15_000,
  });
  const preview = useQuery({
    ...screenQueries.preview(screenId),
    refetchInterval: METADATA_REFRESH_MILLIS,
    retry: false,
  });
  const browserPlayer =
    screen.data?.playerFamily === "browser" || screen.data?.platform === "browser";
  const reliability = useQuery({
    ...screenQueries.reliability(screenId),
    enabled: browserPlayer,
    refetchInterval: 10_000,
    retry: false,
  });
  const screenshotCapability = reliability.data?.playerCapabilities?.["capture.screenshot"];
  const browserCaptureReady =
    screenshotCapability?.version === 1 &&
    screenshotCapability.provider === "browser_companion";
  const captureAvailable = screen.data !== undefined && (!browserPlayer || browserCaptureReady);
  const csrfToken = auth.status?.csrfToken;
  const screenName = screen.data?.name ?? t("livePreview.unnamedScreen");

  // A native host presents the stream in its own sheet; otherwise, and
  // always in a browser, Studio's dialog shows it.
  const watchLive = async () => {
    const presented = await openNativePresentation({
      path: presentationPath("live-stream", screenId),
      title: t("alerts:liveStream.title", { name: screenName }),
      size: "full",
    });
    if (!presented) setWatchingLive(true);
  };

  const previewEnabled =
    Boolean(csrfToken) &&
    screen.data !== undefined &&
    captureAvailable &&
    screen.data?.status !== "offline" &&
    screen.data?.status !== "disabled" &&
    screen.data?.status !== "revoked";
  const protectedPreview =
    preview.data?.captureFailureStatus?.startsWith("sensitive_") ?? false;
  const { error: renewalError } = useScreenPreviewSession({
    screenId,
    csrfToken,
    enabled: previewEnabled,
    capturedAt: preview.data?.capturedAt,
    protectedPreview,
  });
  const previewError =
    manualRefreshError ?? (renewalError ? apiErrorMessage(renewalError) : null);

  const manualRefresh = useMutation({
    mutationFn: async () => {
      if (!csrfToken) throw new Error(t("livePreview.sessionFailed"));
      await api.renewScreenPreview(screenId, true, csrfToken);
    },
    onSuccess: async () => {
      setManualRefreshError(null);
      await preview.refetch();
    },
    onError: (error) => {
      setManualRefreshError(
        error instanceof Error
          ? apiErrorMessage(error)
          : t("livePreview.sessionFailed"),
      );
    },
  });

  const {
    displayState,
    posterUrl,
    capturedAt,
    captureAge,
    startupFailure,
    onImageError,
  } = usePreviewCapture(
    screenId,
    screen.data,
    preview.data,
    health,
    protectedPreview,
  );
  const failureLabel = startupFailure
    ? t(`playerHealth.causes.${startupFailure}`)
    : undefined;

  return (
    <Card
      role="complementary"
      aria-label={t("livePreview.title")}
      className="min-w-0"
    >
      <CardHeader>
        <CardTitle>{t("livePreview.title")}</CardTitle>
        <CardDescription>{t("livePreview.onDemand")}</CardDescription>
        <CardAction className="col-span-full row-start-auto mt-2 flex flex-wrap justify-start gap-2 sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:mt-0 sm:justify-self-end">
          {onOpenHistory && (
            <Button size="sm" variant="ghost" onClick={onOpenHistory}>
              <Clock3 aria-hidden="true" />
              {t("preview.snapshotsTitle")}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => manualRefresh.mutate()}
            disabled={manualRefresh.isPending || !csrfToken || !captureAvailable}
          >
            <RefreshCw aria-hidden="true" />
            {manualRefresh.isPending
              ? t("common:actions.refreshing")
              : t("common:actions.refresh")}
          </Button>
          {!browserPlayer && (
            <Button
              size="sm"
              onClick={() => void watchLive()}
              disabled={screen.data?.status !== "online" || !csrfToken}
            >
              <Video aria-hidden="true" />
              {t("livePreview.watchLive")}
            </Button>
          )}
        </CardAction>
      </CardHeader>

      <CardContent className="min-w-0">
        <PreviewCaptureFrame
          preview={preview.data}
          screenName={screen.data?.name}
          imageUrl={posterUrl}
          displayState={displayState}
          failureLabel={failureLabel}
          captureAge={captureAge}
          capturedAt={capturedAt}
          formatLocale={formatLocale}
          onImageError={onImageError}
        />

        <div className="grid gap-1" aria-live="polite">
          <strong className="text-sm font-medium">
            {failureLabel ?? t(stateLabelKeys[displayState])}
          </strong>
          <span className="text-sm text-muted-foreground">
            {startupFailure && !previewError
              ? t(`livePreview.startupFailure.${startupFailure}`)
              : stateDescription(displayState, previewError, t)}
          </span>
          {preview.data?.status === "capture_error" && posterUrl && (
            <span className="text-xs text-destructive">
              {t("livePreview.states.captureError.label")}
            </span>
          )}
        </div>

        <PreviewCaptureDetails
          preview={preview.data}
          playerVersion={screen.data?.playerVersion}
          capturedAt={capturedAt}
          formatLocale={formatLocale}
        />
      </CardContent>

      <CardFooter className="border-t text-xs text-muted-foreground">
        <ShieldCheck
          className="size-4 text-emerald-700 dark:text-emerald-400"
          aria-hidden="true"
        />
        <span className="ms-2">{t("livePreview.protectedNote")}</span>
      </CardFooter>
      {csrfToken && !browserPlayer && (
        <LiveStreamDialog
          open={watchingLive}
          screenId={screenId}
          screenName={screenName}
          csrfToken={csrfToken}
          initialWidth={preview.data?.width}
          initialHeight={preview.data?.height}
          posterUrl={posterUrl}
          onClose={() => setWatchingLive(false)}
        />
      )}
    </Card>
  );
}

/** Owns the image failure lifetime and the clock used by its age badge. */
function usePreviewCapture(
  screenId: string,
  screen: Screen | undefined,
  preview: WireScreenPreview | undefined,
  health: PlayerHealth | undefined,
  protectedPreview: boolean,
) {
  const { t } = useTranslation("screens");
  const [now, setNow] = useState(Date.now);
  const [imageLoadFailed, setImageLoadFailed] = useState(false);
  const timestamp = preview?.capturedAt;
  const state = livePreviewState(screen, preview);
  const imageUrl = preview?.imageAvailable
    ? api.screenPreviewImageUrl(screenId, timestamp ?? preview.updatedAt)
    : null;

  // Reset a failed image when a new capture (or screen) arrives, before paint.
  const captureKey = imageUrl;
  const [failedCapture, setFailedCapture] = useState(captureKey);
  if (captureKey !== failedCapture) {
    setFailedCapture(captureKey);
    setImageLoadFailed(false);
  }

  useEffect(() => {
    if (!timestamp) return;
    const interval = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(interval);
  }, [timestamp]);

  const healthStartupFailure =
    health?.state === "renderer_unavailable"
      ? rendererStartupFailure(health.cause)
      : undefined;
  // Health and preview arrive independently. Use the observation timestamp
  // to compare the capture with the failure, not the query arrival time.
  const capturePredatesFailure =
    healthStartupFailure &&
    health?.observedAt &&
    timestamp &&
    Date.parse(timestamp) < Date.parse(health.observedAt);
  const startupFailure =
    !protectedPreview &&
    (screen?.status === "online" || screen?.status === "recent") &&
    (capturePredatesFailure ||
      state === "capture-error" ||
      state === "unavailable" ||
      state === "loading")
      ? capturePredatesFailure
        ? healthStartupFailure
        : (rendererStartupFailure(preview?.captureFailureStatus) ??
          healthStartupFailure)
      : undefined;
  const canShowImage =
    !startupFailure && (state === "live" || state === "stale");
  const displayState: LivePreviewDisplayState = startupFailure
    ? "capture-error"
    : imageLoadFailed && imageUrl && canShowImage
      ? "image-error"
      : state;
  const posterUrl = !imageLoadFailed && canShowImage ? imageUrl : null;
  const capturedAt = timestamp ? new Date(timestamp) : null;
  const captureAge =
    posterUrl && timestamp ? previewAge(timestamp, now, t) : null;

  return {
    displayState,
    posterUrl,
    capturedAt,
    captureAge,
    startupFailure,
    onImageError: () => setImageLoadFailed(true),
  };
}

function PreviewCaptureFrame({
  preview,
  screenName,
  imageUrl,
  displayState,
  failureLabel,
  captureAge,
  capturedAt,
  formatLocale,
  onImageError,
}: {
  preview?: WireScreenPreview;
  screenName?: string;
  imageUrl: string | null;
  displayState: LivePreviewDisplayState;
  failureLabel?: string;
  captureAge: ReturnType<typeof previewAge> | null;
  capturedAt: Date | null;
  formatLocale: string;
  onImageError: () => void;
}) {
  const { t } = useTranslation("screens");
  return (
    <div
      className="relative mx-auto grid max-w-full overflow-hidden rounded-xl border border-border bg-[#080b0f]"
      style={livePreviewFrameStyle(preview?.width, preview?.height, 55)}
    >
      {imageUrl ? (
        <img
          className="size-full bg-black object-contain"
          src={imageUrl}
          alt={t("livePreview.imageAlt", {
            name: screenName ?? t("livePreview.unknownScreen"),
          })}
          onError={onImageError}
        />
      ) : (
        <PreviewState
          state={displayState}
          failureStatus={preview?.captureFailureStatus}
          failureLabel={failureLabel}
        />
      )}
      {captureAge && (
        <span
          className={`absolute right-2 bottom-2 rounded-md px-2 py-1 text-xs font-semibold ${captureAgeToneClasses[captureAge.tone]}`}
          title={
            capturedAt
              ? t("livePreview.capturedTitle", {
                  date: capturedAt.toLocaleString(formatLocale),
                })
              : undefined
          }
        >
          {captureAge.label}
        </span>
      )}
    </div>
  );
}

function PreviewCaptureDetails({
  preview,
  playerVersion,
  capturedAt,
  formatLocale,
}: {
  preview?: WireScreenPreview;
  playerVersion?: string;
  capturedAt: Date | null;
  formatLocale: string;
}) {
  const { t } = useTranslation("screens");
  return (
    <dl className="grid gap-3 border-y border-border py-3 text-xs sm:grid-cols-3">
      <div className="grid gap-1">
        <dt>{t("livePreview.lastCapture")}</dt>
        <dd className="m-0 break-words text-muted-foreground">
          {capturedAt
            ? capturedAt.toLocaleString(formatLocale)
            : t("livePreview.notCaptured")}
        </dd>
      </div>
      <div className="grid gap-1">
        <dt>{t("livePreview.player")}</dt>
        <dd className="m-0 break-words text-muted-foreground">
          {preview?.playerVersion || playerVersion || t("shared.unknown")}
        </dd>
      </div>
      <div className="grid gap-1">
        <dt>{t("livePreview.image")}</dt>
        <dd className="m-0 break-words text-muted-foreground">
          {preview?.width && preview?.height
            ? `${preview.width}×${preview.height} · ${formatBytes(
                preview.fileSize,
                formatLocale,
              )}`
            : t("livePreview.noImage")}
        </dd>
      </div>
    </dl>
  );
}

const stateLabelKeys = {
  loading: "livePreview.states.loading.label",
  live: "livePreview.states.live.label",
  offline: "livePreview.states.offline.label",
  stale: "livePreview.states.stale.label",
  unavailable: "livePreview.states.unavailable.label",
  "capture-error": "livePreview.states.captureError.label",
  "image-error": "livePreview.states.imageError.label",
} as const;

const stateDescriptionKeys = {
  loading: "livePreview.states.loading.description",
  live: "livePreview.states.live.description",
  offline: "livePreview.states.offline.description",
  stale: "livePreview.states.stale.description",
  unavailable: "livePreview.states.unavailable.description",
  "capture-error": "livePreview.states.captureError.description",
  "image-error": "livePreview.states.imageError.description",
} as const;

function PreviewState({
  state,
  failureStatus,
  failureLabel,
}: {
  state: LivePreviewDisplayState;
  failureStatus?: string;
  failureLabel?: string;
}) {
  const { t } = useTranslation("screens");
  const content = {
    loading: [Clock3, "livePreview.overlay.loading"],
    offline: [WifiOff, "livePreview.overlay.offline"],
    stale: [Clock3, "livePreview.overlay.stale"],
    unavailable: [ShieldAlert, null],
    "capture-error": [AlertTriangle, "livePreview.overlay.captureError"],
    "image-error": [ImageOff, "livePreview.overlay.imageError"],
    live: [Monitor, "livePreview.overlay.live"],
  } as const;
  const [Icon, messageKey] = content[state] ?? [
    ImageOff,
    "livePreview.overlay.unknown",
  ];
  const stateClasses =
    state === "capture-error" || state === "image-error"
      ? "bg-destructive/10 text-destructive"
      : state === "offline" || state === "unavailable"
        ? "bg-muted"
        : "";
  return (
    <div
      className={`grid place-content-center justify-items-center gap-2 p-4 text-center text-muted-foreground ${stateClasses}`}
    >
      <Icon className="size-7" aria-hidden="true" />
      <span>
        {failureLabel ??
          (messageKey
            ? t(messageKey)
            : previewUnavailableMessage(failureStatus, t))}
      </span>
    </div>
  );
}

function stateDescription(
  state: LivePreviewDisplayState,
  renewalError: string | null,
  t: TFunction<["screens", "common"]>,
) {
  if (renewalError) return renewalError;
  return t(stateDescriptionKeys[state]);
}
