import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { useCapabilities } from "../auth/capabilities";
import { activityQueries } from "../data/activity";
import { screenQueries } from "../data/screens";
import {
  FIRST_PLAYBACK_KEY,
  SETUP_SCREEN_KEY,
  useOnboardingState,
} from "../pages/onboardingState";
import { useSetupIntent } from "./setupIntent";
import {
  adoptableTarget,
  intentFromPlan,
  playbackVerified,
  resolveSetupTarget,
  verificationStages,
} from "./setupJourney";

const VERIFY_REFRESH_MS = 5_000;

/** The current screen status, polled faster while setup waits for evidence. */
function useScreenEvidence(screenId: string, enabled: boolean, fast: boolean) {
  return useQuery({
    ...activityQueries.screenStatus(screenId),
    enabled: enabled && Boolean(screenId),
    refetchInterval: fast ? VERIFY_REFRESH_MS : 30_000,
  });
}

/**
 * Everything setup knows about its screen, derived from the Server. The
 * setup record names the screen; the stages come from the screen, its
 * assignment, its playback plan and the Player's Activity reports.
 */
export function useSetupJourney({
  enabled = true,
}: { enabled?: boolean } = {}) {
  const { can } = useCapabilities();
  const record = useOnboardingState(enabled);
  const [watching, setWatching] = useState(true);
  const screens = useQuery({
    ...screenQueries.list(),
    enabled,
    refetchInterval: watching ? VERIFY_REFRESH_MS * 2 : false,
  });
  // The screen list leaves out an approved screen until its Player enrolls,
  // so a recorded target that is not listed is read on its own.
  const listedTarget = resolveSetupTarget(record.screenId, screens.data?.items);
  const unlistedId = listedTarget.state === "missing" ? listedTarget.id : "";
  const pairings = useQuery({
    ...screenQueries.pendingPairings(),
    enabled: enabled && Boolean(unlistedId) && can("screen.pair"),
    refetchInterval: watching ? VERIFY_REFRESH_MS : false,
  });
  const approved = new Set(
    (pairings.data?.items ?? []).flatMap((item) =>
      item.status === "approved" && item.existingScreenId
        ? [item.existingScreenId]
        : [],
    ),
  );
  const unlisted = useQuery({
    ...screenQueries.detail(unlistedId),
    enabled: enabled && Boolean(unlistedId),
    retry: false,
    refetchInterval: watching ? VERIFY_REFRESH_MS * 2 : false,
  });
  const items =
    unlisted.data &&
    (unlisted.data.status === "awaiting_player" ||
      approved.has(unlisted.data.id))
      ? [...(screens.data?.items ?? []), unlisted.data]
      : screens.data?.items;
  const chosen =
    unlistedId && unlisted.isPending
      ? ({ state: "loading", id: unlistedId } as const)
      : resolveSetupTarget(record.screenId, items, approved);
  // With no recorded choice, a single screen is offered, not saved. The
  // first action that affects it records it, so a later screen cannot
  // become the target by being added.
  const suggested =
    chosen.state === "none" && !record.loading
      ? adoptableTarget(items)
      : undefined;
  const target = suggested
    ? resolveSetupTarget(suggested.id, items, approved)
    : chosen;
  const screen = "screen" in target ? target.screen : undefined;
  const screenId = screen?.id ?? "";
  const enrolled = target.state === "ready" || target.state === "disabled";
  const storedIntent = useSetupIntent(screen?.id);
  const assignment = useQuery({
    ...screenQueries.assignment(screenId),
    enabled: enabled && enrolled,
    refetchInterval: watching ? VERIFY_REFRESH_MS : false,
  });
  const plan = useQuery({
    ...screenQueries.playbackPlan(screenId),
    enabled: enabled && enrolled,
  });
  const activityAvailable = can("activity.read");
  const status = useScreenEvidence(
    screenId,
    enabled && enrolled && activityAvailable,
    watching,
  );
  const intent =
    storedIntent ?? (screen ? intentFromPlan(screen.id, plan.data) : undefined);
  const overrides = useQuery({
    queryKey: ["presentation-overrides"],
    queryFn: api.presentationOverrides,
    enabled: enabled && Boolean(intent?.overrideId),
    refetchInterval: watching ? VERIFY_REFRESH_MS * 2 : false,
  });
  const override = overrides.data?.items.find(
    (item) => item.id === intent?.overrideId,
  );
  const [activeSince, setActiveSince] = useState<{
    key: string;
    at: number;
  }>();
  const base = verificationStages({
    screen,
    intent,
    assignment: assignment.data,
    plan: plan.data,
    status: status.isError ? undefined : status.data,
    activityAvailable: activityAvailable && !status.isError,
    override,
  });
  // How long the intended manifest has been active without a playback
  // report. A Player with limited reporting gets physical confirmation.
  const activeKey =
    base.find((stage) => stage.id === "activated")?.state === "done"
      ? `${screenId}:${intent?.presentationId ?? ""}`
      : "";
  if ((activeSince?.key ?? "") !== activeKey)
    setActiveSince(activeKey ? { key: activeKey, at: Date.now() } : undefined);
  const stages = activeSince
    ? verificationStages({
        screen,
        intent,
        assignment: assignment.data,
        plan: plan.data,
        status: status.isError ? undefined : status.data,
        activityAvailable: activityAvailable && !status.isError,
        override,
        activeWithoutReportMs: Date.now() - activeSince.at,
      })
    : base;
  const verified = playbackVerified(stages);
  const recorded = record.firstPlayback !== "none";
  if (watching === recorded) setWatching(!recorded);

  const canSave = can("settings.manage");
  const save = record.save;
  // Recorded once per screen and page view; a failed write is not retried
  // on every refresh, and the stages keep showing the evidence regardless.
  const attempted = useRef("");
  useEffect(() => {
    if (!verified || recorded || !canSave || !screen) return;
    if (attempted.current === screen.id) return;
    attempted.current = screen.id;
    void save({
      [FIRST_PLAYBACK_KEY]: "reported",
      [SETUP_SCREEN_KEY]: screen.id,
    });
  }, [verified, recorded, canSave, screen, save]);

  return {
    record,
    screens,
    target,
    suggested: Boolean(suggested),
    screen,
    intent,
    assignment,
    plan,
    status,
    override,
    stages,
    verified,
    recorded,
    canSave,
    /** Records the screen setup works on; it never changes on its own. */
    chooseScreen: (id: string) => save({ [SETUP_SCREEN_KEY]: id }),
    /** A person confirmed the presentation on the display itself. */
    confirmPhysically: () =>
      screen
        ? save({
            [FIRST_PLAYBACK_KEY]: "confirmed",
            [SETUP_SCREEN_KEY]: screen.id,
          })
        : Promise.resolve(false),
  };
}

export type SetupJourney = ReturnType<typeof useSetupJourney>;
