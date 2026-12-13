import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import type { Asset, PresentationOverride, Screen } from "../api/types";
import {
  uploadDestination,
  uploadFolders,
  useMediaPermissions,
} from "../content/mediaPermissions";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { contentQueries } from "../data/content";
import { screenKeys } from "../data/screens";
import { apiErrorMessage, useFormatLocale } from "../i18n";
import {
  clearSetupIntent,
  readTestAsset,
  saveSetupIntent,
  saveTestAsset,
} from "./setupIntent";
import type { SetupIntent } from "./setupJourney";
import { renderTestPattern, testPatternSize } from "./testPattern";

/** Minutes a display test lasts before the screen resumes its content. */
export const DISPLAY_TEST_MINUTES = 5;
const CHUNK = 4 * 1024 * 1024;
const POLL_MS = 1_000;
const POLL_ATTEMPTS = 120;

async function uploadFile(
  file: File,
  folderId: string | undefined,
  csrfToken: string,
): Promise<Asset> {
  const session = await api.createUpload(
    {
      filename: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      ...(folderId ? { folderId } : {}),
    },
    csrfToken,
  );
  let offset = session.offset;
  while (offset < file.size)
    offset = await api.uploadChunk(
      session.id,
      offset,
      file.slice(offset, Math.min(file.size, offset + CHUNK)),
      csrfToken,
    );
  return api.completeUpload(session.id, csrfToken);
}

async function waitUntilReady(asset: Asset): Promise<Asset> {
  let current = asset;
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
    if (current.processingStatus === "ready") return current;
    if (
      current.processingStatus === "failed" ||
      current.processingStatus === "deleted"
    )
      throw new Error(current.errorMessage || "processing_failed");
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    current = await api.asset(current.id);
  }
  throw new Error("processing_timeout");
}

/** The test image this browser made for the screen, if it is still usable. */
async function reusableAsset(
  screenId: string,
  size: { width: number; height: number },
) {
  const stored = readTestAsset(screenId);
  if (!stored || stored.width !== size.width || stored.height !== size.height)
    return undefined;
  try {
    const asset = await api.asset(stored.assetId);
    return asset.processingStatus === "ready" ? asset : undefined;
  } catch {
    return undefined;
  }
}

export function testEnded(override: PresentationOverride | undefined) {
  if (!override) return false;
  return Boolean(
    override.stoppedAt ||
    (override.expiresAt && Date.parse(override.expiresAt) <= Date.now()),
  );
}

/**
 * Shows a generated test image on the setup screen through Quick Present
 * for five minutes. It changes no assignment, does not wake the display,
 * and leaves one clearly named image in the media library that the Owner
 * may remove once the test ends.
 */
function useRefreshPlayback(screenId: string) {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["presentation-overrides"] }),
      queryClient.invalidateQueries({
        queryKey: [...screenKeys.detail(screenId), "playback-plan"],
      }),
      queryClient.invalidateQueries({
        queryKey: screenKeys.assignment(screenId),
      }),
    ]);
}

/** Whether the setup display test is the Quick Present showing now. */
export function displayTestRunning(
  intent: SetupIntent | undefined,
  override: PresentationOverride | undefined,
): override is PresentationOverride {
  return (
    intent?.source === "quick_present" &&
    intent.contentType === "asset" &&
    override?.id === intent.overrideId &&
    !testEnded(override)
  );
}

/** When the running display test ends, and the control that stops it. */
export function RunningDisplayTest({
  screenId,
  csrfToken,
  override,
}: {
  screenId: string;
  csrfToken: string;
  override: PresentationOverride;
}) {
  const { t } = useTranslation("setup");
  const locale = useFormatLocale();
  const refresh = useRefreshPlayback(screenId);
  const stop = useMutation({
    mutationFn: (id: string) => api.stopPresentationOverride(id, csrfToken),
    onSuccess: refresh,
  });
  return (
    <div className="grid gap-3">
      <p role="status" className="text-sm">
        {override.expiresAt
          ? t("test.running", {
              time: new Date(override.expiresAt).toLocaleTimeString(locale, {
                hour: "numeric",
                minute: "2-digit",
              }),
            })
          : t("test.runningUntilStopped")}
      </p>
      {stop.isError ? (
        <p role="alert" className="text-sm text-[var(--tc-status-danger)]">
          {apiErrorMessage(stop.error)}
        </p>
      ) : null}
      <Button
        variant="outline"
        className="w-fit"
        disabled={stop.isPending}
        onClick={() => stop.mutate(override.id)}
      >
        {stop.isPending ? <Spinner aria-hidden="true" /> : null}
        {t("test.stop")}
      </Button>
    </div>
  );
}

export function DisplayTest({
  screen,
  csrfToken,
  intent,
  override,
  onStarted,
}: {
  screen: Screen;
  csrfToken: string;
  intent?: SetupIntent;
  override?: PresentationOverride;
  onStarted?: (intent: SetupIntent) => void;
}) {
  const { t } = useTranslation(["setup", "common"]);
  const media = useMediaPermissions();
  const folders = useQuery({
    ...contentQueries.folders(),
    enabled: !media.libraryAll,
  });
  const destination = media.libraryAll
    ? undefined
    : (uploadDestination(media, { folders: folders.data ?? [] }) ??
      uploadFolders(media, folders.data ?? [])[0]?.id ??
      null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const refresh = useRefreshPlayback(screen.id);

  const start = useMutation({
    mutationFn: async () => {
      if (destination === null) throw new Error(t("test.noFolder"));
      const size = testPatternSize(screen);
      let asset = await reusableAsset(screen.id, size);
      if (!asset) {
        const file = await renderTestPattern(
          size,
          {
            title: t("test.patternTitle"),
            screen: screen.name,
            resolution: t("test.patternResolution", {
              width: size.width,
              height: size.height,
            }),
            safeArea: t("test.patternSafeArea"),
          },
          `tilecast-display-test-${size.width}x${size.height}.png`,
        );
        const uploaded = await uploadFile(file, destination, csrfToken);
        saveTestAsset(screen.id, { assetId: uploaded.id, ...size });
        await api.updateAsset(
          uploaded.id,
          {
            name: t("test.assetName", { screen: screen.name }),
            description: t("test.assetDescription"),
          },
          csrfToken,
        );
        asset = await waitUntilReady(uploaded);
      }
      const started = await api.createPresentationOverride(
        {
          targetType: "screen",
          targetId: screen.id,
          contentType: "asset",
          contentId: asset.id,
          durationMinutes: DISPLAY_TEST_MINUTES,
          afterAction: "resume",
          wakeDisplay: false,
        },
        csrfToken,
      );
      // The manifest version after the test starts is the baseline the
      // Player must reach before its report counts.
      const assignment = await api.playlistAssignment(screen.id);
      const next: SetupIntent = {
        screenId: screen.id,
        source: "quick_present",
        contentType: "asset",
        contentId: asset.id,
        presentationType: "playlist",
        presentationId: started.id,
        overrideId: started.id,
        name: asset.name,
        manifestVersion: assignment.manifestVersion,
        createdAt: new Date().toISOString(),
      };
      saveSetupIntent(next);
      return next;
    },
    onSuccess: async (next) => {
      await refresh();
      onStarted?.(next);
    },
  });
  const remove = useMutation({
    mutationFn: (assetId: string) => api.deleteAsset(assetId, csrfToken),
    onSuccess: () => {
      saveTestAsset(screen.id, undefined);
      clearSetupIntent(screen.id);
      setConfirmRemove(false);
    },
  });

  const running = displayTestRunning(intent, override);
  const stored = readTestAsset(screen.id);
  const ended =
    intent?.source === "quick_present" && testEnded(override) && stored;

  if (running)
    return (
      <RunningDisplayTest
        screenId={screen.id}
        csrfToken={csrfToken}
        override={override}
      />
    );

  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">
        {t("test.body", { minutes: DISPLAY_TEST_MINUTES })}
      </p>
      {start.isError ? (
        <Alert variant="destructive">
          <AlertTitle>{t("test.failed")}</AlertTitle>
          <AlertDescription>{apiErrorMessage(start.error)}</AlertDescription>
        </Alert>
      ) : null}
      <Button
        className="w-fit"
        disabled={start.isPending || destination === null}
        onClick={() => start.mutate()}
      >
        {start.isPending ? <Spinner aria-hidden="true" /> : null}
        {start.isPending
          ? t("test.preparing")
          : start.isError
            ? t("common:actions.retry")
            : t("test.start", { screen: screen.name })}
      </Button>
      {destination === null ? (
        <p className="text-sm text-muted-foreground">{t("test.noFolder")}</p>
      ) : null}
      {ended ? (
        confirmRemove ? (
          <Alert>
            <AlertDescription className="grid gap-2">
              <p>{t("test.removeConfirm")}</p>
              {remove.isError ? (
                <p role="alert">{apiErrorMessage(remove.error)}</p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(ended.assetId)}
                >
                  {remove.isPending ? <Spinner aria-hidden="true" /> : null}
                  {t("test.remove")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={remove.isPending}
                  onClick={() => setConfirmRemove(false)}
                >
                  {t("common:actions.cancel")}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : (
          <Button
            variant="ghost"
            className="w-fit"
            onClick={() => setConfirmRemove(true)}
          >
            {t("test.removeOffer")}
          </Button>
        )
      ) : null}
    </div>
  );
}
