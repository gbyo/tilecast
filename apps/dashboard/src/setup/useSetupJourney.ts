import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import type { Screen } from "../api/types";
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
  screenChoice,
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

type OnboardingRecord = ReturnType<typeof useOnboardingState>;
type Can = ReturnType<typeof useCapabilities>["can"];

/** Screen IDs whose approved pairing is waiting for the Player to enroll. */
function approvedScreenIds(
  items: readonly { status: string; existingScreenId?: string }[] = [],
) {
  return new Set(
    items.flatMap((item) =>
      item.status === "approved" && item.existingScreenId
        ? [item.existingScreenId]
        : [],
    ),
  );
}

/**
 * A recorded target the screen list leaves out: an approved screen stays
 * out of the list until its Player enrolls, so it is read on its own.
 */
function useUnlistedTarget({
  id,
  enabled,
  watching,
  can,
}: {
  id: string;
  enabled: boolean;
  watching: boolean;
  can: Can;
}) {
  const pairings = useQuery({
    ...screenQueries.pendingPairings(),
    enabled: enabled && Boolean(id) && can("screen.pair"),
    refetchInterval: watching ? VERIFY_REFRESH_MS : false,
  });
  const approved = approvedScreenIds(pairings.data?.items);
  const detail = useQuery({
    ...screenQueries.detail(id),
    enabled: enabled && Boolean(id),
    retry: false,
    refetchInterval: watching ? VERIFY_REFRESH_MS * 2 : false,
  });
  const waiting =
    detail.data?.status === "awaiting_player" ||
    approved.has(detail.data?.id ?? "");
  return {
    approved,
    loading: Boolean(id) && detail.isPending,
    screen: waiting ? detail.data : undefined,
  };
}

/** The screen setup acts on: the recorded one, or a single suggestion. */
function useTargetScreen({
  enabled,
  record,
  watching,
  can,
}: {
  enabled: boolean;
  record: OnboardingRecord;
  watching: boolean;
  can: Can;
}) {
  const screens = useQuery({
    ...screenQueries.list(),
    enabled,
    refetchInterval: watching ? VERIFY_REFRESH_MS * 2 : false,
  });
  const listed = resolveSetupTarget(record.screenId, screens.data?.items);
  const unlistedId = listed.state === "missing" ? listed.id : "";
  const unlisted = useUnlistedTarget({
    id: unlistedId,
    enabled,
    watching,
    can,
  });
  const items = unlisted.screen
    ? [...(screens.data?.items ?? []), unlisted.screen]
    : screens.data?.items;
  const chosen = unlisted.loading
    ? ({ state: "loading", id: unlistedId } as const)
    : resolveSetupTarget(record.screenId, items, unlisted.approved);
  // With no recorded choice, a single screen is offered, not saved. The
  // first action that affects it records it, so a later screen cannot
  // become the target by being added.
  const suggested =
    chosen.state === "none" && !record.loading
      ? adoptableTarget(items)
      : undefined;
  const target = suggested
    ? resolveSetupTarget(suggested.id, items, unlisted.approved)
    : chosen;
  const screen = "screen" in target ? target.screen : undefined;
  return { screens, target, suggested: Boolean(suggested), screen };
}

/** The assignment, plan, Activity status and Quick Present of the target. */
function useTargetEvidence({
  enabled,
  screen,
  enrolled,
  watching,
  activityAvailable,
}: {
  enabled: boolean;
  screen: Screen | undefined;
  enrolled: boolean;
  watching: boolean;
  activityAvailable: boolean;
}) {
  const screenId = screen?.id ?? "";
  const live = enabled && enrolled;
  const storedIntent = useSetupIntent(screen?.id);
  const assignment = useQuery({
    ...screenQueries.assignment(screenId),
    enabled: live,
    refetchInterval: watching ? VERIFY_REFRESH_MS : false,
  });
  const plan = useQuery({
    ...screenQueries.playbackPlan(screenId),
    enabled: live,
  });
  const status = useScreenEvidence(
    screenId,
    live && activityAvailable,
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
  return { assignment, plan, status, intent, override };
}

/** When `key` last became non-empty, in this page view. */
function useActiveSince(key: string) {
  const [since, setSince] = useState<{ key: string; at: number }>();
  if ((since?.key ?? "") !== key)
    setSince(key ? { key, at: Date.now() } : undefined);
  return since?.at;
}

/**
 * The verification stages. How long the intended manifest has been active
 * without a playback report decides when a Player with limited reporting
 * gets physical confirmation.
 */
function useVerificationStages(
  evidence: Parameters<typeof verificationStages>[0],
) {
  const base = verificationStages(evidence);
  const activated =
    base.find((stage) => stage.id === "activated")?.state === "done";
  const activeSince = useActiveSince(
    activated
      ? `${evidence.screen?.id ?? ""}:${evidence.intent?.presentationId ?? ""}`
      : "",
  );
  if (activeSince === undefined) return base;
  return verificationStages({
    ...evidence,
    activeWithoutReportMs: Date.now() - activeSince,
  });
}

/**
 * Records reported playback once per screen and page view. A failed write
 * is not retried on every refresh; the stages keep showing the evidence.
 */
function useRecordReportedPlayback({
  screen,
  verified,
  recorded,
  canSave,
  save,
}: {
  screen: Screen | undefined;
  verified: boolean;
  recorded: boolean;
  canSave: boolean;
  save: OnboardingRecord["save"];
}) {
  const attempted = useRef("");
  // A new target gets its own attempt, also when setup returns to a screen.
  const targetId = screen?.id;
  useEffect(() => {
    attempted.current = "";
  }, [targetId]);
  useEffect(() => {
    if (!verified || recorded || !canSave || !screen) return;
    if (attempted.current === screen.id) return;
    attempted.current = screen.id;
    void save({
      [FIRST_PLAYBACK_KEY]: "reported",
      [SETUP_SCREEN_KEY]: screen.id,
    });
  }, [verified, recorded, canSave, screen, save]);
}

function confirmOn(screen: Screen | undefined, save: OnboardingRecord["save"]) {
  if (!screen) return Promise.resolve(false);
  return save({
    [FIRST_PLAYBACK_KEY]: "confirmed",
    [SETUP_SCREEN_KEY]: screen.id,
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
  const { screens, target, suggested, screen } = useTargetScreen({
    enabled,
    record,
    watching,
    can,
  });
  const activityAvailable = can("activity.read");
  const { assignment, plan, status, intent, override } = useTargetEvidence({
    enabled,
    screen,
    enrolled: target.state === "ready" || target.state === "disabled",
    watching,
    activityAvailable,
  });
  const stages = useVerificationStages({
    screen,
    intent,
    assignment: assignment.data,
    plan: plan.data,
    status: status.isError ? undefined : status.data,
    activityAvailable: activityAvailable && !status.isError,
    override,
  });
  const verified = playbackVerified(stages);
  const recorded = record.firstPlayback !== "none";
  if (watching === recorded) setWatching(!recorded);

  const canSave = can("settings.manage");
  const save = record.save;
  useRecordReportedPlayback({ screen, verified, recorded, canSave, save });

  return {
    record,
    screens,
    target,
    suggested,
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
    chooseScreen: (id: string) => save(screenChoice(record.screenId, id)),
    /** A person confirmed the presentation on the display itself. */
    confirmPhysically: () => confirmOn(screen, save),
  };
}

export type SetupJourney = ReturnType<typeof useSetupJourney>;
