import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import type { PresentationOverride, Screen } from "../api/types";
import {
  uploadDestination,
  uploadFolders,
  useMediaPermissions,
} from "../content/mediaPermissions";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { contentKeys, contentQueries } from "../data/content";
import { screenKeys } from "../data/screens";
import { apiErrorMessage, useFormatLocale } from "../i18n";
import {
  DISPLAY_TEST_MINUTES,
  displayTestRunning,
  reusableAsset,
  testEnded,
  uploadFile,
  waitUntilReady,
} from "./displayTestModel";
import {
  clearSetupIntent,
  readTestAsset,
  saveSetupIntent,
  saveTestAsset,
} from "./setupIntent";
import type { SetupIntent } from "./setupJourney";
import { renderTestPattern, testPatternSize } from "./testPattern";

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

/** The folder a test image goes into: undefined for the root, null for none. */
function useTestDestination() {
  const media = useMediaPermissions();
  const folders = useQuery({
    ...contentQueries.folders(),
    enabled: !media.libraryAll,
  });
  if (media.libraryAll) return undefined;
  return (
    uploadDestination(media, { folders: folders.data ?? [] }) ??
    uploadFolders(media, folders.data ?? [])[0]?.id ??
    null
  );
}

/** Makes or reuses the test image, then starts it through Quick Present. */
function useStartDisplayTest({
  screen,
  csrfToken,
  destination,
  onStarted,
}: {
  screen: Screen;
  csrfToken: string;
  destination: string | null | undefined;
  onStarted?: (intent: SetupIntent) => void;
}) {
  const { t } = useTranslation("setup");
  const refresh = useRefreshPlayback(screen.id);
  const makeImage = async (size: { width: number; height: number }) => {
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
    const uploaded = await uploadFile(
      file,
      destination ?? undefined,
      csrfToken,
    );
    saveTestAsset(screen.id, { assetId: uploaded.id, ...size });
    await api.updateAsset(
      uploaded.id,
      {
        name: t("test.assetName", { screen: screen.name }),
        description: t("test.assetDescription"),
      },
      csrfToken,
    );
    return waitUntilReady(uploaded);
  };
  return useMutation({
    mutationFn: async () => {
      if (destination === null) throw new Error(t("test.noFolder"));
      const size = testPatternSize(screen);
      const asset =
        (await reusableAsset(screen.id, size)) ?? (await makeImage(size));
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
      const assignment = await api.playlistAssignment(started.targetId);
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
}

/** Offers to remove the test image once its test has ended. */
function RemoveTestImage({
  screenId,
  assetId,
  csrfToken,
}: {
  screenId: string;
  assetId: string;
  csrfToken: string;
}) {
  const { t } = useTranslation(["setup", "common"]);
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.deleteAsset(assetId, csrfToken),
    onSuccess: async () => {
      saveTestAsset(screenId, undefined);
      clearSetupIntent(screenId);
      setConfirming(false);
      await queryClient.invalidateQueries({ queryKey: contentKeys.assets });
    },
  });
  if (!confirming)
    return (
      <Button
        variant="ghost"
        className="w-fit"
        onClick={() => setConfirming(true)}
      >
        {t("test.removeOffer")}
      </Button>
    );
  return (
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
            onClick={() => remove.mutate()}
          >
            {remove.isPending ? <Spinner aria-hidden="true" /> : null}
            {t("test.remove")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={remove.isPending}
            onClick={() => setConfirming(false)}
          >
            {t("common:actions.cancel")}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

/**
 * Shows a generated test image on the setup screen through Quick Present
 * for five minutes. It changes no assignment, does not wake the display,
 * and leaves one clearly named image in the media library that the Owner
 * may remove once the test ends.
 */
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
  const destination = useTestDestination();
  const start = useStartDisplayTest({
    screen,
    csrfToken,
    destination,
    onStarted,
  });

  if (displayTestRunning(intent, override))
    return (
      <RunningDisplayTest
        screenId={screen.id}
        csrfToken={csrfToken}
        override={override}
      />
    );

  const stored = readTestAsset(screen.id);
  const ended = intent?.source === "quick_present" && testEnded(override);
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
      {ended && stored ? (
        <RemoveTestImage
          key={stored.assetId}
          screenId={screen.id}
          assetId={stored.assetId}
          csrfToken={csrfToken}
        />
      ) : null}
    </div>
  );
}
