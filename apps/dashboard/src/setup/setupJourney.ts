import type { components } from "@tilecast/api-schema/generated/openapi";
import type {
  PlaylistAssignment,
  PresentationOverride,
  Screen,
} from "../api/types";
import type { PlaybackPlan } from "../screens/detail/screenPlaybackModel";

export type ScreenStatusEvidence =
  components["schemas"]["ScreenTimelineStatus"];

/**
 * The stages of guided setup. The wizard and the Overview guide show the same
 * stages, and the operational ones are derived from the Server each time.
 */
export const SETUP_STAGES = [
  "check",
  "network",
  "screen",
  "content",
  "playback",
] as const;
export type SetupStage = (typeof SETUP_STAGES)[number];

export function isSetupStage(value: unknown): value is SetupStage {
  return SETUP_STAGES.some((stage) => stage === value);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string =>
  typeof value === "string" && UUID.test(value);

/** A screen guided setup can assign content to. */
export function isSetupCandidate(screen: Screen) {
  return screen.status !== "revoked" && screen.status !== "disabled";
}

export type SetupTarget =
  | { state: "none" }
  | { state: "loading"; id: string }
  | { state: "missing"; id: string }
  | {
      state: "revoked" | "disabled" | "enrolling" | "ready";
      id: string;
      screen: Screen;
    };

/**
 * The screen setup works on, as the Owner chose it. Setup never picks another
 * screen when this one is deleted, archived, revoked or disabled; it reports
 * that and lets the Owner choose.
 */
export function resolveSetupTarget(
  id: string | undefined,
  screens: readonly Screen[] | undefined,
  approved: ReadonlySet<string> = new Set(),
): SetupTarget {
  if (!isUuid(id)) return { state: "none" };
  if (!screens) return { state: "loading", id };
  const screen = screens.find((item) => item.id === id);
  if (!screen) return { state: "missing", id };
  // Approval creates the screen without a credential. Until its Player
  // enrolls, the screen reads as revoked, and only the approved pairing
  // request tells the two apart.
  if (screen.status === "revoked" || !screen.hasActiveCredential)
    return screen.status === "awaiting_player" || approved.has(id)
      ? { state: "enrolling", id, screen }
      : { state: "revoked", id, screen };
  if (screen.status === "disabled" || !screen.enabled)
    return { state: "disabled", id, screen };
  if (screen.status === "awaiting_player")
    return { state: "enrolling", id, screen };
  return { state: "ready", id, screen };
}

/**
 * When no screen was chosen yet, setup adopts a screen only when exactly one
 * candidate exists. With several it asks, so a new screen or a reordered list
 * can never change the target.
 */
export function adoptableTarget(screens: readonly Screen[] | undefined) {
  const candidates = (screens ?? []).filter(isSetupCandidate);
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * What a setup action put on the screen. `presentationId` is the identity the
 * Player reports for its root session: the playlist or Layout ID, or, for a
 * Quick Present of a single image or video, the session ID the Server uses for
 * the one-item playlist it projects.
 */
export type SetupIntent = {
  screenId: string;
  source: "assignment" | "quick_present";
  contentType: "playlist" | "layout" | "asset";
  contentId: string;
  presentationType: "playlist" | "layout";
  presentationId: string;
  name: string;
  overrideId?: string;
  /** The Server manifest version produced by the action, when known. */
  manifestVersion?: number;
  createdAt: string;
};

/**
 * Reconstructs the intent from what the Server selects now. Used when this
 * browser has no record of the setup action. It never names a takeover or a
 * schedule: those are not what setup assigned.
 */
export function intentFromPlan(
  screenId: string,
  plan: PlaybackPlan | undefined,
): SetupIntent | undefined {
  const selected = plan?.current?.selected;
  if (!selected) return undefined;
  if (selected.source === "assignment" && selected.contentType !== "asset")
    return {
      screenId,
      source: "assignment",
      contentType: selected.contentType,
      contentId: selected.contentId,
      presentationType: selected.contentType,
      presentationId: selected.contentId,
      name: selected.name ?? "",
      createdAt: plan.evaluatedAt,
    };
  if (selected.source === "quick_present" && selected.selectionId)
    return {
      screenId,
      source: "quick_present",
      contentType: selected.contentType,
      contentId: selected.contentId,
      presentationType:
        selected.contentType === "layout" ? "layout" : "playlist",
      presentationId:
        selected.contentType === "asset"
          ? selected.selectionId
          : selected.contentId,
      name: selected.name ?? "",
      overrideId: selected.selectionId,
      createdAt: plan.evaluatedAt,
    };
  return undefined;
}

/** Whether the Server still selects what setup put on the screen. */
export function selectionMatches(
  intent: SetupIntent,
  plan: PlaybackPlan | undefined,
) {
  const selected = plan?.current?.selected;
  if (!selected) return false;
  if (intent.source === "quick_present")
    return (
      selected.source === "quick_present" &&
      selected.selectionId === intent.overrideId
    );
  return (
    selected.source === "assignment" &&
    selected.contentType === intent.contentType &&
    selected.contentId === intent.contentId
  );
}

/**
 * Whether the Player reports the intended presentation on screen.
 *
 * The open root session must name the intended presentation. The Player keeps
 * one root session while a later manifest preserves the same presentation, so
 * the session's own manifest version is not compared. The Player's active
 * manifest must have reached the version the setup action produced: an older
 * active manifest means the report predates the action.
 */
export function presentationConfirmed(
  intent: SetupIntent,
  baseline: number | undefined,
  status: ScreenStatusEvidence | undefined,
) {
  const session = status?.presentationSession;
  if (!session) return false;
  if (
    session.presentationId !== intent.presentationId ||
    session.presentationType !== intent.presentationType
  )
    return false;
  if (baseline === undefined) return true;
  return (status.activeManifestVersion ?? 0) >= baseline;
}

export type StageState =
  "done" | "active" | "waiting" | "problem" | "unavailable";

export type VerificationStageId =
  | "approved"
  | "enrolled"
  | "reporting"
  | "content"
  | "synchronized"
  | "activated"
  | "playing";

export type VerificationStage = {
  id: VerificationStageId;
  state: StageState;
  /** A machine-readable explanation, rendered through localization. */
  reason?: string;
  /** Determinate download progress, only when the Player reports totals. */
  progress?: { downloaded: number; required: number };
};

export type VerificationInput = {
  screen?: Screen;
  intent?: SetupIntent;
  assignment?: PlaylistAssignment;
  plan?: PlaybackPlan;
  status?: ScreenStatusEvidence;
  /** False when this account cannot read Activity. */
  activityAvailable: boolean;
  override?: PresentationOverride;
  /** Milliseconds the intended manifest has been active without a report. */
  activeWithoutReportMs?: number;
  now?: number;
};

const REPORT_GRACE_MS = 120_000;

function reportingStage(screen: Screen | undefined): VerificationStage {
  if (!screen) return { id: "reporting", state: "waiting" };
  if (screen.status === "disabled")
    return { id: "reporting", state: "problem", reason: "disabled" };
  if (screen.status === "online" || screen.status === "recent")
    return { id: "reporting", state: "done" };
  if (screen.status === "stale" || screen.status === "offline")
    return {
      id: "reporting",
      state: "problem",
      reason: screen.lastContactAt ? "stopped_reporting" : "never_reported",
    };
  return { id: "reporting", state: "waiting" };
}

function contentStage(input: VerificationInput): VerificationStage {
  const { intent, plan, override } = input;
  if (!intent) return { id: "content", state: "active", reason: "choose" };
  if (
    intent.source === "quick_present" &&
    override &&
    (override.stoppedAt ||
      (override.expiresAt &&
        Date.parse(override.expiresAt) <= (input.now ?? Date.now())))
  )
    return { id: "content", state: "problem", reason: "test_ended" };
  if (!plan) return { id: "content", state: "waiting" };
  if (selectionMatches(intent, plan)) return { id: "content", state: "done" };
  const source = plan.current?.selected?.source;
  return {
    id: "content",
    state: "problem",
    reason: source ? `superseded_${source}` : "not_selected",
  };
}

/** The manifest version the setup action requires the Player to reach. */
export function baselineVersion(
  intent: SetupIntent | undefined,
  assignment: PlaylistAssignment | undefined,
) {
  return intent?.manifestVersion ?? assignment?.manifestVersion;
}

function activeVersion(input: VerificationInput) {
  return Math.max(
    input.status?.activeManifestVersion ?? 0,
    input.assignment?.playerActiveManifestVersion ?? 0,
  );
}

function syncStage(
  input: VerificationInput,
  baseline: number | undefined,
): VerificationStage {
  const { assignment } = input;
  const active = activeVersion(input);
  if (baseline !== undefined && active >= baseline)
    return { id: "synchronized", state: "done" };
  const error = assignment?.lastSynchronizationError;
  if (error)
    return {
      id: "synchronized",
      state: "problem",
      reason: error.startsWith("activation_trial_failed")
        ? "activation_failed"
        : "sync_error",
    };
  const pending = Math.max(
    input.status?.pendingManifestVersion ?? 0,
    assignment?.playerPendingManifestVersion ?? 0,
  );
  if (baseline !== undefined && pending >= baseline) {
    const required = assignment?.requiredBytes ?? 0;
    return {
      id: "synchronized",
      state: "active",
      reason: "downloading",
      progress:
        required > 0
          ? {
              downloaded: Math.min(assignment?.downloadedBytes ?? 0, required),
              required,
            }
          : undefined,
    };
  }
  return { id: "synchronized", state: "waiting", reason: "not_received" };
}

const impairedReasons = new Set([
  "safe_mode",
  "playback_error",
  "not_in_foreground",
  "storage_pressure",
]);

function playingStage(
  input: VerificationInput,
  baseline: number | undefined,
): VerificationStage {
  const { intent, status, assignment } = input;
  if (!intent) return { id: "playing", state: "waiting" };
  if (assignment?.playbackDisabled)
    return { id: "playing", state: "problem", reason: "playback_disabled" };
  if (!input.activityAvailable)
    return { id: "playing", state: "unavailable", reason: "no_activity" };
  if (presentationConfirmed(intent, baseline, status))
    return { id: "playing", state: "done" };
  if (status && impairedReasons.has(status.healthReason))
    return { id: "playing", state: "problem", reason: status.healthReason };
  if (status?.healthReason === "playback_not_expected")
    return { id: "playing", state: "problem", reason: "not_expected" };
  if (status?.presentationSession)
    return { id: "playing", state: "waiting", reason: "other_presentation" };
  if ((input.activeWithoutReportMs ?? 0) >= REPORT_GRACE_MS)
    return { id: "playing", state: "unavailable", reason: "not_reported" };
  return { id: "playing", state: "waiting" };
}

/**
 * Seven stages of evidence, each from the Server or the Player. A later
 * stage is never done while an earlier one is not, except where the earlier
 * evidence is simply absent: the Player's report of the intended presentation
 * is itself proof of approval, enrollment and activation.
 */
export function verificationStages(
  input: VerificationInput,
): VerificationStage[] {
  const { screen } = input;
  const enrolled =
    Boolean(screen?.hasActiveCredential) &&
    screen?.status !== "awaiting_player";
  const baseline = baselineVersion(input.intent, input.assignment);
  const stages: VerificationStage[] = [
    { id: "approved", state: screen ? "done" : "active" },
    {
      id: "enrolled",
      state: enrolled
        ? "done"
        : screen?.status === "revoked"
          ? "problem"
          : "waiting",
      reason: enrolled
        ? undefined
        : screen?.status === "revoked"
          ? "revoked"
          : screen
            ? "enrollment_pending"
            : undefined,
    },
    enrolled ? reportingStage(screen) : { id: "reporting", state: "waiting" },
    contentStage(input),
  ];
  const prior = stages.every((stage) => stage.state === "done");
  const sync = prior ? syncStage(input, baseline) : undefined;
  const activated =
    sync?.state === "done"
      ? ({ id: "activated", state: "done" } as const)
      : sync?.reason === "activation_failed"
        ? ({
            id: "activated",
            state: "problem",
            reason: "activation_failed",
          } as const)
        : ({ id: "activated", state: "waiting" } as const);
  stages.push(
    sync ?? { id: "synchronized", state: "waiting" },
    activated,
    activated.state === "done"
      ? playingStage(input, baseline)
      : { id: "playing", state: "waiting" },
  );
  return stages;
}

export function playbackVerified(stages: readonly VerificationStage[]) {
  return stages.every((stage) => stage.state === "done");
}

/** The first stage that needs attention or is still in progress. */
export function currentStage(stages: readonly VerificationStage[]) {
  return stages.find((stage) => stage.state !== "done");
}

/**
 * The setup record written when the Owner chooses a screen. A playback
 * result belongs to the screen that produced it, so choosing another screen
 * clears it in the same write.
 */
export function screenChoice(current: string | undefined, id: string) {
  return id === current
    ? { "onboarding.screen_id": id }
    : {
        "onboarding.screen_id": id,
        "onboarding.first_playback": "none" as const,
      };
}
