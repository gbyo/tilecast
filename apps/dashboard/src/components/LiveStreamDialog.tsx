import { Radio, Video, WifiOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { api } from "../api/client";
import { ApiError } from "../api/errors";
import type { WireLiveStreamSession } from "../api/domains/screens";
import { endLiveStreamSession } from "../api/liveStreams";
import { acceptedProfiles } from "../live-stream/h264Support";
import {
  H264Surface,
  MjpegSurface,
  type SurfaceEvents,
} from "../live-stream/LiveStreamSurface";
import { MJPEG_PROFILE_IDS, profileById } from "../live-stream/protocol";
import { cn } from "../lib/utils";
import { livePreviewFrameStyle } from "./livePreviewFrameStyle";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

const LEASE_RENEWAL_MILLIS = 3_000;
/** Renewal cadence while the Player has not yet chosen a profile. */
const NEGOTIATION_RENEWAL_MILLIS = 500;
const FRAME_STALE_MILLIS = 5_000;
const MAX_TRANSPORT_RETRIES = 4;
const MAX_SESSION_RECOVERIES = 4;
const RETRY_BASE_MILLIS = 750;
const RETRY_MAX_MILLIS = 4_000;

type LiveStreamViewerError = "start" | "renew" | "connection" | "replaced";

function retryDelay(attempt: number) {
  return Math.min(RETRY_BASE_MILLIS * 2 ** attempt, RETRY_MAX_MILLIS);
}

type LiveStreamView = "negotiating" | "mjpeg" | "h264";

/**
 * Which relay a session uses. An older server sends no `transport` and is
 * always MJPEG. A newer server sends no `profile` until the Player first
 * reconciles; a viewer that offered H.264 waits for that choice.
 */
function liveStreamView(
  session: WireLiveStreamSession,
  offered: readonly string[],
): LiveStreamView {
  if (session.transport === undefined) return "mjpeg";
  if (!session.profile) {
    return offered.some((id) => profileById(id)?.transport === "h264")
      ? "negotiating"
      : "mjpeg";
  }
  return session.transport === "h264" ? "h264" : "mjpeg";
}

/**
 * A screen's live stream: it starts an ephemeral session while enabled,
 * renews its lease, shows the frames, and ends the session when it is
 * disabled or unmounts. The browser dialog and the native presentation both
 * render it.
 */
export function LiveStreamViewer({
  enabled = true,
  screenId,
  screenName,
  csrfToken,
  initialWidth,
  initialHeight,
  posterUrl,
}: {
  enabled?: boolean;
  screenId: string;
  screenName: string;
  csrfToken: string;
  initialWidth?: number | null;
  initialHeight?: number | null;
  /**
   * The screen's latest preview capture. It fills the frame while the stream
   * connects, so the window opens on the screen instead of an empty frame,
   * and the first live frame fades in over it.
   */
  posterUrl?: string | null;
}) {
  const [session, setSession] = useState<WireLiveStreamSession | null>(null);
  const [playing, setPlaying] = useState(false);
  const [frameSize, setFrameSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [error, setError] = useState<LiveStreamViewerError | null>(null);
  const [streamAttempt, setStreamAttempt] = useState(0);
  // After a decoder failure this viewer offers MJPEG only, for as long as
  // it stays mounted.
  const [h264Disabled, setH264Disabled] = useState(false);
  const [offered, setOffered] = useState<readonly string[]>(MJPEG_PROFILE_IDS);
  const sessionRef = useRef<WireLiveStreamSession | null>(null);
  const renewNow = useRef<() => void>(() => undefined);
  const transportRetryTimer = useRef<number | null>(null);
  const transportRetryCount = useRef(0);
  const lastTransportReconnect = useRef(0);

  const retryTransport = useCallback((immediate = false) => {
    if (!sessionRef.current) return;
    if (transportRetryTimer.current !== null) {
      if (!immediate) return;
      window.clearTimeout(transportRetryTimer.current);
      transportRetryTimer.current = null;
    }
    const attempt = transportRetryCount.current;
    if (!immediate && attempt >= MAX_TRANSPORT_RETRIES) {
      setPlaying(false);
      setError("connection");
      return;
    }
    const delay = immediate ? 0 : retryDelay(attempt);
    if (!immediate) transportRetryCount.current = attempt + 1;
    setPlaying(false);
    setError(null);
    transportRetryTimer.current = window.setTimeout(() => {
      transportRetryTimer.current = null;
      lastTransportReconnect.current = Date.now();
      setStreamAttempt((value) => value + 1);
    }, delay);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let renewalTimer: number | null = null;
    let recoveryTimer: number | null = null;
    let renewalInFlight = false;
    let sessionRecoveryCount = 0;
    let startedAt = 0;
    let stalled = false;
    let lastFrameSequence = 0;

    const clearRenewal = () => {
      if (renewalTimer !== null) {
        window.clearTimeout(renewalTimer);
        renewalTimer = null;
      }
    };

    const clearRecovery = () => {
      if (recoveryTimer !== null) {
        window.clearTimeout(recoveryTimer);
        recoveryTimer = null;
      }
    };

    let offeredProfiles: readonly string[] = MJPEG_PROFILE_IDS;

    const scheduleRenewal = (renew: () => void) => {
      clearRenewal();
      const current = sessionRef.current;
      if (active && current) {
        renewalTimer = window.setTimeout(
          renew,
          liveStreamView(current, offeredProfiles) === "negotiating"
            ? NEGOTIATION_RENEWAL_MILLIS
            : LEASE_RENEWAL_MILLIS,
        );
      }
    };

    const installSession = (next: WireLiveStreamSession, renew: () => void) => {
      sessionRef.current = next;
      startedAt = Date.now();
      stalled = false;
      lastFrameSequence = next.frameSequence ?? 0;
      sessionRecoveryCount = 0;
      transportRetryCount.current = 0;
      setSession(next);
      setPlaying(false);
      setError(null);
      scheduleRenewal(renew);
    };

    const scheduleSessionRecovery = (start: (recovering: boolean) => void) => {
      clearRenewal();
      if (!active || recoveryTimer !== null) return;
      sessionRef.current = null;
      setSession(null);
      setPlaying(false);
      setError(null);
      if (sessionRecoveryCount >= MAX_SESSION_RECOVERIES) {
        setError("start");
        return;
      }
      const attempt = sessionRecoveryCount;
      sessionRecoveryCount += 1;
      recoveryTimer = window.setTimeout(() => {
        recoveryTimer = null;
        if (active) start(true);
      }, retryDelay(attempt));
    };

    // Mutually recursive session callbacks: each is assigned once, and
    // neither runs before both are initialized.
    const renewSession = (): void => {
      const current = sessionRef.current;
      if (!active || !current || renewalInFlight) return;
      renewalInFlight = true;
      void api
        .renewLiveStream(screenId, current.id, csrfToken)
        .then((renewed) => {
          if (!active || sessionRef.current?.id !== current.id) return;
          const changed =
            liveStreamView(current, offeredProfiles) !==
              liveStreamView(renewed, offeredProfiles) ||
            current.profile !== renewed.profile ||
            current.profileGeneration !== renewed.profileGeneration;
          sessionRef.current = renewed;
          setSession(renewed);
          if (changed) {
            // A negotiated or degraded profile: the surface remounts on
            // the new relay and the stall clock starts over.
            setPlaying(false);
            startedAt = Date.now();
            stalled = false;
            transportRetryCount.current = 0;
          }

          const sequence = renewed.frameSequence ?? 0;
          const lastFrameMillis = renewed.lastFrameAt
            ? Date.parse(renewed.lastFrameAt)
            : startedAt;
          const frameAge = Number.isFinite(lastFrameMillis)
            ? Date.now() - lastFrameMillis
            : Number.POSITIVE_INFINITY;
          if (frameAge >= FRAME_STALE_MILLIS) {
            stalled = true;
            if (
              Date.now() - lastTransportReconnect.current >=
              LEASE_RENEWAL_MILLIS
            ) {
              retryTransport(false);
            }
          } else if (sequence > lastFrameSequence) {
            lastFrameSequence = sequence;
            transportRetryCount.current = 0;
            if (stalled) {
              stalled = false;
              retryTransport(true);
            }
            setError(null);
          }
        })
        .catch((reason: unknown) => {
          if (!active || sessionRef.current?.id !== current.id) return;
          if (
            reason instanceof ApiError &&
            reason.code === "live_stream_replaced"
          ) {
            clearRenewal();
            clearRecovery();
            sessionRef.current = null;
            setSession(null);
            setPlaying(false);
            setError("replaced");
            return;
          }
          if (
            reason instanceof ApiError &&
            reason.code === "live_stream_not_found"
          ) {
            scheduleSessionRecovery(startSession);
            return;
          }
          setPlaying(false);
          setError("renew");
        })
        .finally(() => {
          renewalInFlight = false;
          if (active && sessionRef.current?.id === current.id) {
            scheduleRenewal(renewSession);
          }
        });
    };

    const startSession = (recovering: boolean): void => {
      void (
        h264Disabled
          ? Promise.resolve([...MJPEG_PROFILE_IDS])
          : acceptedProfiles()
      )
        .then((accept) => {
          offeredProfiles = accept;
          setOffered(accept);
          return api.startLiveStream(screenId, csrfToken, accept);
        })
        .then((next) => {
          if (!active) {
            void endLiveStreamSession(screenId, next.id, csrfToken).catch(
              () => undefined,
            );
            return;
          }
          installSession(next, renewSession);
          if (recovering) {
            setStreamAttempt((value) => value + 1);
          }
        })
        .catch(() => {
          if (!active) return;
          scheduleSessionRecovery(startSession);
        });
    };

    renewNow.current = () => {
      clearRenewal();
      renewSession();
    };

    sessionRef.current = null;
    setSession(null);
    setPlaying(false);
    setError(null);
    setStreamAttempt(0);
    startSession(false);

    return () => {
      active = false;
      renewNow.current = () => undefined;
      clearRenewal();
      clearRecovery();
      if (transportRetryTimer.current !== null) {
        window.clearTimeout(transportRetryTimer.current);
        transportRetryTimer.current = null;
      }
      const current = sessionRef.current;
      sessionRef.current = null;
      if (current) {
        void endLiveStreamSession(screenId, current.id, csrfToken).catch(
          () => undefined,
        );
      }
    };
  }, [csrfToken, enabled, h264Disabled, retryTransport, screenId]);

  const surfaceEvents: SurfaceEvents = useMemo(
    () => ({
      onFrameSize: (width, height) => {
        if (width > 0 && height > 0) setFrameSize({ width, height });
      },
      onPlaying: () => {
        if (transportRetryTimer.current !== null) {
          window.clearTimeout(transportRetryTimer.current);
          transportRetryTimer.current = null;
        }
        transportRetryCount.current = 0;
        setPlaying(true);
        setError(null);
      },
      onTransportEnded: () => {
        // The relay ends on a profile change too: learn the new profile
        // before reconnecting.
        renewNow.current();
        retryTransport(false);
      },
      onDecoderFailed: () => {
        // Restart the lease offering MJPEG only.
        setPlaying(false);
        setH264Disabled(true);
      },
    }),
    [retryTransport],
  );

  const view = session ? liveStreamView(session, offered) : null;

  return (
    <>
      <LiveStreamFrame
        session={session}
        view={view}
        playing={playing}
        error={error}
        frameSize={frameSize}
        initialWidth={initialWidth}
        initialHeight={initialHeight}
        posterUrl={posterUrl}
        screenId={screenId}
        screenName={screenName}
        streamAttempt={streamAttempt}
        surfaceEvents={surfaceEvents}
        onRetry={() => {
          transportRetryCount.current = 0;
          retryTransport(true);
        }}
      />
      <LiveStreamDetails session={session} view={view} />
    </>
  );
}

const streamErrorKeys = {
  start: "liveStream.startError",
  renew: "liveStream.leaseRenewError",
  replaced: "liveStream.replaced",
  connection: "liveStream.connectionEnded",
} as const;

function LiveStreamFrame({
  session,
  view,
  playing,
  error,
  frameSize,
  initialWidth,
  initialHeight,
  posterUrl,
  screenId,
  screenName,
  streamAttempt,
  surfaceEvents,
  onRetry,
}: {
  session: WireLiveStreamSession | null;
  view: LiveStreamView | null;
  playing: boolean;
  error: LiveStreamViewerError | null;
  frameSize: { width: number; height: number } | null;
  initialWidth?: number | null;
  initialHeight?: number | null;
  posterUrl?: string | null;
  screenId: string;
  screenName: string;
  streamAttempt: number;
  surfaceEvents: SurfaceEvents;
  onRetry: () => void;
}) {
  const { t } = useTranslation(["alerts", "common"]);
  const errorMessage = error ? t(streamErrorKeys[error]) : null;
  const previewWidth = frameSize?.width ?? initialWidth ?? session?.maxWidth;
  const previewHeight = frameSize?.height ?? initialHeight ?? session?.maxHeight;

  return (
    <div
      className="relative grid w-full place-items-center overflow-hidden rounded-lg border border-border bg-[#080b0f]"
      style={livePreviewFrameStyle(previewWidth, previewHeight)}
    >
      {posterUrl && !errorMessage ? (
        <img
          className="absolute inset-0 size-full object-contain"
          src={posterUrl}
          alt=""
          aria-hidden="true"
        />
      ) : null}
      <StreamSurface
        playing={playing}
        session={session}
        view={view}
        screenId={screenId}
        screenName={screenName}
        streamAttempt={streamAttempt}
        surfaceEvents={surfaceEvents}
      />
      <StreamConnectionOverlay
        playing={playing}
        posterUrl={posterUrl}
        error={error}
        errorMessage={errorMessage}
        canRetry={Boolean(session)}
        view={view}
        onRetry={onRetry}
      />
      {playing && (
        <span className="absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-md border border-white/20 bg-black/80 px-2 py-1 text-xs font-bold uppercase tracking-wide text-white">
          <Radio className="size-3.5 text-red-400" aria-hidden="true" />
          {t("liveStream.liveBadge")}
        </span>
      )}
    </div>
  );
}

function StreamSurface({
  playing,
  session,
  view,
  screenId,
  screenName,
  streamAttempt,
  surfaceEvents,
}: {
  playing: boolean;
  session: WireLiveStreamSession | null;
  view: LiveStreamView | null;
  screenId: string;
  screenName: string;
  streamAttempt: number;
  surfaceEvents: SurfaceEvents;
}) {
  const { t } = useTranslation(["alerts", "common"]);
  return (
    <div
      className={cn(
        "relative size-full transition-opacity duration-500 ease-out motion-reduce:transition-none",
        playing ? "opacity-100" : "opacity-0",
      )}
    >
      {session && view === "h264" ? (
        <H264Surface
          key={`${session.id}:h264:${session.profileGeneration ?? 0}:${streamAttempt}`}
          url={api.screenLiveStreamH264Url(screenId, session.id)}
          sessionId={session.id}
          alt={t("liveStream.imageAlt", { name: screenName })}
          events={surfaceEvents}
        />
      ) : session && view === "mjpeg" ? (
        <MjpegSurface
          key={`${session.id}:mjpeg:${session.profileGeneration ?? 0}:${streamAttempt}`}
          url={`${api.screenLiveStreamUrl(screenId, session.id)}${
            streamAttempt ? `?retry=${streamAttempt}` : ""
          }`}
          alt={t("liveStream.imageAlt", { name: screenName })}
          events={surfaceEvents}
        />
      ) : null}
    </div>
  );
}

function StreamConnectionOverlay({
  playing,
  posterUrl,
  error,
  errorMessage,
  canRetry,
  view,
  onRetry,
}: {
  playing: boolean;
  posterUrl?: string | null;
  error: LiveStreamViewerError | null;
  errorMessage: string | null;
  canRetry: boolean;
  view: LiveStreamView | null;
  onRetry: () => void;
}) {
  const { t } = useTranslation(["alerts", "common"]);
  return (
    <div
      className={cn(
        "absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center text-slate-100 transition-opacity duration-300 motion-reduce:transition-none",
        posterUrl && !errorMessage && "bg-black/55",
        playing && "pointer-events-none opacity-0",
      )}
      aria-live="polite"
      aria-hidden={playing ? true : undefined}
    >
      {errorMessage && !playing ? (
        <>
          <WifiOff className="size-7" aria-hidden="true" />
          <strong>{t("liveStream.unavailable")}</strong>
          <span className="text-sm text-slate-300">{errorMessage}</span>
          {canRetry && error !== "replaced" ? (
            <Button
              className="mt-2"
              variant="outline"
              onClick={onRetry}
            >
              {t("liveStream.retry")}
            </Button>
          ) : null}
        </>
      ) : (
        <>
          <Video className="size-7" aria-hidden="true" />
          <strong>{t("liveStream.connecting")}</strong>
          <span className="text-sm text-slate-300">
            {view === "negotiating"
              ? t("liveStream.negotiating")
              : t("liveStream.waitingFrame")}
          </span>
        </>
      )}
    </div>
  );
}

function LiveStreamDetails({
  session,
  view,
}: {
  session: WireLiveStreamSession | null;
  view: LiveStreamView | null;
}) {
  const { t } = useTranslation(["alerts", "common"]);
  const profile = profileById(session?.profile);
  return (
    <div className="mt-3.5 grid gap-1 text-sm text-muted-foreground">
      <p className="m-0">
        <Trans
          i18nKey="liveStream.targetLine"
          ns="alerts"
          values={{
            target:
              !session || view === "negotiating"
                ? t("liveStream.targetNegotiating")
                : t(
                    view === "h264"
                      ? "liveStream.targetValueH264"
                      : "liveStream.targetValueMjpeg",
                    {
                      fps:
                        profile?.fps ??
                        Math.round(1_000 / session.frameIntervalMillis),
                      width: session.maxWidth,
                      height: session.maxHeight,
                      megabits: (
                        (session.targetBitrate ?? 0) / 1_000_000
                      ).toFixed(1),
                    },
                  ),
          }}
          components={{ strong: <strong /> }}
        />
      </p>
      <p className="m-0">{t("liveStream.privacyNote")}</p>
    </div>
  );
}

export function LiveStreamDialog({
  open,
  screenId,
  screenName,
  csrfToken,
  onClose,
  initialWidth,
  initialHeight,
  posterUrl,
}: {
  open: boolean;
  screenId: string;
  screenName: string;
  csrfToken: string;
  onClose: () => void;
  initialWidth?: number | null;
  initialHeight?: number | null;
  posterUrl?: string | null;
}) {
  const { t } = useTranslation(["alerts", "common"]);
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent className="w-[min(920px,calc(100vw-2rem))] max-w-none">
        <DialogHeader>
          <DialogTitle>
            {t("liveStream.title", { name: screenName })}
          </DialogTitle>
          <DialogDescription>{t("liveStream.description")}</DialogDescription>
        </DialogHeader>
        <LiveStreamViewer
          enabled={open}
          screenId={screenId}
          screenName={screenName}
          csrfToken={csrfToken}
          initialWidth={initialWidth}
          initialHeight={initialHeight}
          posterUrl={posterUrl}
        />
        <DialogFooter>
          <Button onClick={onClose}>{t("liveStream.stopWatching")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
