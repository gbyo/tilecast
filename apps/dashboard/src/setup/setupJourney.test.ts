import { describe, expect, it } from "vitest";
import type { PlaylistAssignment, Screen } from "../api/types";
import type { PlaybackPlan } from "../screens/detail/screenPlaybackModel";
import {
  adoptableTarget,
  intentFromPlan,
  playbackVerified,
  presentationConfirmed,
  resolveSetupTarget,
  screenChoice,
  verificationStages,
  type ScreenStatusEvidence,
  type SetupIntent,
  type VerificationInput,
} from "./setupJourney";

const TARGET = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const PLAYLIST = "33333333-3333-4333-8333-333333333333";
const PREVIOUS = "44444444-4444-4444-8444-444444444444";
const OVERRIDE = "55555555-5555-4555-8555-555555555555";
const ASSET = "66666666-6666-4666-8666-666666666666";

function screen(overrides: Partial<Screen> = {}): Screen {
  return {
    id: TARGET,
    name: "Lobby",
    description: "",
    location: "",
    platform: "android-tv",
    deviceManufacturer: "",
    deviceModel: "",
    androidVersion: "",
    playerVersion: "1.0.0",
    screenWidth: 1920,
    screenHeight: 1080,
    density: 1,
    locale: "en-US",
    timezone: "UTC",
    enabled: true,
    pairedAt: "2026-12-12T10:00:00Z",
    lastContactAt: "2026-12-12T10:00:00Z",
    status: "online",
    hasActiveCredential: true,
    ...overrides,
  };
}

const intent: SetupIntent = {
  screenId: TARGET,
  source: "assignment",
  contentType: "playlist",
  contentId: PLAYLIST,
  presentationType: "playlist",
  presentationId: PLAYLIST,
  name: "First display",
  manifestVersion: 5,
  createdAt: "2026-12-12T10:00:00Z",
};

function plan(
  selected: NonNullable<PlaybackPlan["current"]>["selected"],
): PlaybackPlan {
  return {
    screenId: TARGET,
    at: "2026-12-12T10:01:00Z",
    evaluatedAt: "2026-12-12T10:01:00Z",
    basis: "current_configuration",
    current: {
      selected,
      candidates: [],
      synchronization: { status: "current", manifestVersion: 5 },
      capabilities: { status: "supported", reason: "no_selected_content" },
    },
  };
}

const assigned = plan({
  source: "assignment",
  contentType: "playlist",
  contentId: PLAYLIST,
  reason: "assigned_fallback",
});

function assignment(
  overrides: Partial<PlaylistAssignment> = {},
): PlaylistAssignment {
  return {
    screenId: TARGET,
    playlistId: PLAYLIST,
    manifestVersion: 5,
    synchronizationStatus: "current",
    groups: [],
    relevantSchedules: [],
    clockSkewWarningSeconds: 120,
    playbackDisabled: false,
    ...overrides,
  };
}

function status(
  overrides: Partial<ScreenStatusEvidence> = {},
): ScreenStatusEvidence {
  return {
    health: "healthy",
    healthReason: "playing",
    activeManifestVersion: 5,
    presentationSession: {
      presentationType: "playlist",
      presentationId: PLAYLIST,
      startedAt: "2026-12-12T10:01:00Z",
      manifestVersion: 5,
    },
    ...overrides,
  };
}

function input(overrides: Partial<VerificationInput> = {}): VerificationInput {
  return {
    screen: screen(),
    intent,
    plan: assigned,
    assignment: assignment({ playerActiveManifestVersion: 5 }),
    status: status(),
    activityAvailable: true,
    ...overrides,
  };
}

const stateOf = (stages: ReturnType<typeof verificationStages>, id: string) =>
  stages.find((stage) => stage.id === id);

describe("setup target", () => {
  it("keeps the chosen screen when the inventory reorders or grows", () => {
    const list = [screen({ id: OTHER, name: "Hall" }), screen()];
    expect(resolveSetupTarget(TARGET, list)).toMatchObject({
      state: "ready",
      screen: { name: "Lobby" },
    });
    expect(
      resolveSetupTarget(TARGET, [...list].reverse()).state === "ready" &&
        resolveSetupTarget(TARGET, [...list].reverse()),
    ).toMatchObject({ screen: { id: TARGET } });
  });

  it("reports a deleted, revoked, disabled or enrolling target", () => {
    expect(resolveSetupTarget(TARGET, [screen({ id: OTHER })]).state).toBe(
      "missing",
    );
    expect(
      resolveSetupTarget(TARGET, [
        screen({ status: "revoked", hasActiveCredential: false }),
      ]).state,
    ).toBe("revoked");
    expect(
      resolveSetupTarget(TARGET, [screen({ status: "disabled" })]).state,
    ).toBe("disabled");
    expect(
      resolveSetupTarget(TARGET, [
        screen({ status: "awaiting_player", hasActiveCredential: false }),
      ]).state,
    ).toBe("enrolling");
    // A newly approved native screen reads as revoked until it enrolls;
    // its approved pairing request makes it an enrolling target.
    const approvedOnly = [
      screen({ status: "revoked", hasActiveCredential: false }),
    ];
    expect(
      resolveSetupTarget(TARGET, approvedOnly, new Set([TARGET])).state,
    ).toBe("enrolling");
    expect(
      resolveSetupTarget(TARGET, approvedOnly, new Set([OTHER])).state,
    ).toBe("revoked");
    expect(resolveSetupTarget("not-a-uuid", [screen()]).state).toBe("none");
    expect(resolveSetupTarget(TARGET, undefined).state).toBe("loading");
  });

  it("adopts a screen only when exactly one candidate exists", () => {
    expect(adoptableTarget([screen()])?.id).toBe(TARGET);
    expect(adoptableTarget([screen(), screen({ id: OTHER })])).toBeUndefined();
    expect(
      adoptableTarget([
        screen(),
        screen({ id: OTHER, status: "revoked", hasActiveCredential: false }),
      ])?.id,
    ).toBe(TARGET);
  });
});

describe("first playback verification", () => {
  it("confirms the intended presentation after activation", () => {
    const stages = verificationStages(input());
    expect(stages.map((stage) => stage.state)).toEqual(Array(7).fill("done"));
    expect(playbackVerified(stages)).toBe(true);
  });

  it("does not finish the screen stage on approval alone", () => {
    const stages = verificationStages(
      input({
        screen: screen({
          status: "awaiting_player",
          hasActiveCredential: false,
        }),
      }),
    );
    expect(stateOf(stages, "approved")?.state).toBe("done");
    expect(stateOf(stages, "enrolled")).toMatchObject({
      state: "waiting",
      reason: "enrollment_pending",
    });
    expect(playbackVerified(stages)).toBe(false);
  });

  it("needs content after enrollment", () => {
    const stages = verificationStages(
      input({
        intent: undefined,
        status: status({ presentationSession: undefined }),
      }),
    );
    expect(stateOf(stages, "content")).toMatchObject({
      state: "active",
      reason: "choose",
    });
    expect(playbackVerified(stages)).toBe(false);
  });

  it("treats a retrieved manifest that is not active as synchronizing", () => {
    const stages = verificationStages(
      input({
        assignment: assignment({
          playerActiveManifestVersion: 4,
          playerPendingManifestVersion: 5,
          downloadQueueCount: 1,
          downloadedBytes: 400,
          requiredBytes: 1000,
          synchronizationStatus: "preparing",
        }),
        status: status({ activeManifestVersion: 4, pendingManifestVersion: 5 }),
      }),
    );
    expect(stateOf(stages, "synchronized")).toMatchObject({
      state: "active",
      progress: { downloaded: 400, required: 1000 },
    });
    expect(stateOf(stages, "activated")?.state).toBe("waiting");
    expect(stateOf(stages, "playing")?.state).toBe("waiting");
  });

  it("omits download progress without a reported total", () => {
    const stages = verificationStages(
      input({
        assignment: assignment({
          playerActiveManifestVersion: 4,
          playerPendingManifestVersion: 5,
        }),
        status: status({ activeManifestVersion: 4 }),
      }),
    );
    expect(stateOf(stages, "synchronized")?.progress).toBeUndefined();
  });

  it("rejects stale playback of the previous presentation", () => {
    const stages = verificationStages(
      input({
        status: status({
          presentationSession: {
            presentationType: "playlist",
            presentationId: PREVIOUS,
            startedAt: "2026-12-12T09:00:00Z",
            manifestVersion: 4,
          },
        }),
      }),
    );
    expect(stateOf(stages, "playing")).toMatchObject({
      state: "waiting",
      reason: "other_presentation",
    });
  });

  it("rejects a report from before the setup action took effect", () => {
    expect(
      presentationConfirmed(intent, 5, status({ activeManifestVersion: 4 })),
    ).toBe(false);
  });

  it("keeps matching playback when an unrelated newer manifest preserves it", () => {
    const later = status({
      activeManifestVersion: 7,
      presentationSession: {
        presentationType: "playlist",
        presentationId: PLAYLIST,
        startedAt: "2026-12-12T10:01:00Z",
        manifestVersion: 5,
      },
    });
    expect(presentationConfirmed(intent, 5, later)).toBe(true);
    // The same presentation was already on screen before setup assigned it:
    // the session started at an older manifest and was kept.
    expect(
      presentationConfirmed(intent, 5, {
        ...later,
        presentationSession: {
          ...later.presentationSession!,
          manifestVersion: 2,
        },
      }),
    ).toBe(true);
  });

  it("names what supersedes the setup content", () => {
    const stages = verificationStages(
      input({
        plan: plan({
          source: "takeover",
          contentType: "playlist",
          contentId: PREVIOUS,
          selectionId: OVERRIDE,
          reason: "active_takeover",
        }),
      }),
    );
    expect(stateOf(stages, "content")).toMatchObject({
      state: "problem",
      reason: "superseded_takeover",
    });
    expect(playbackVerified(stages)).toBe(false);
  });

  it("tracks a Quick Present test by its session identity", () => {
    const test = plan({
      source: "quick_present",
      contentType: "asset",
      contentId: ASSET,
      selectionId: OVERRIDE,
      reason: "active_quick_present",
    });
    const quick = intentFromPlan(TARGET, test);
    expect(quick).toMatchObject({
      source: "quick_present",
      presentationType: "playlist",
      presentationId: OVERRIDE,
    });
    const reported = status({
      presentationSession: {
        presentationType: "playlist",
        presentationId: OVERRIDE,
        startedAt: "2026-12-12T10:01:00Z",
        trigger: "quick_present",
      },
    });
    expect(
      playbackVerified(
        verificationStages(
          input({ intent: quick, plan: test, status: reported }),
        ),
      ),
    ).toBe(true);
    const ended = verificationStages(
      input({
        intent: quick,
        plan: assigned,
        status: reported,
        now: Date.parse("2026-12-12T10:20:00Z"),
        override: {
          id: OVERRIDE,
          targetType: "screen",
          targetId: TARGET,
          targetName: "Lobby",
          contentType: "asset",
          contentId: ASSET,
          contentName: "Display test",
          durationSeconds: 300,
          startedAt: "2026-12-12T10:00:00Z",
          expiresAt: "2026-12-12T10:05:00Z",
          afterAction: "resume",
          wakeDisplay: false,
        },
      }),
    );
    expect(stateOf(ended, "content")).toMatchObject({
      state: "problem",
      reason: "test_ended",
    });
  });

  it("does not reconstruct a takeover or schedule as setup content", () => {
    expect(
      intentFromPlan(
        TARGET,
        plan({
          source: "schedule",
          contentType: "playlist",
          contentId: PLAYLIST,
          selectionId: OVERRIDE,
          reason: "schedule_highest_precedence",
        }),
      ),
    ).toBeUndefined();
  });

  it("offers physical confirmation when the Player reports no playback", () => {
    const quiet = input({ status: status({ presentationSession: undefined }) });
    expect(stateOf(verificationStages(quiet), "playing")?.state).toBe(
      "waiting",
    );
    expect(
      stateOf(
        verificationStages({ ...quiet, activeWithoutReportMs: 180_000 }),
        "playing",
      ),
    ).toMatchObject({ state: "unavailable", reason: "not_reported" });
    expect(
      stateOf(
        verificationStages(input({ activityAvailable: false })),
        "playing",
      ),
    ).toMatchObject({ state: "unavailable", reason: "no_activity" });
  });

  it("reports a Player that stopped reporting and an activation failure", () => {
    expect(
      stateOf(
        verificationStages(input({ screen: screen({ status: "offline" }) })),
        "reporting",
      ),
    ).toMatchObject({ state: "problem", reason: "stopped_reporting" });
    const failed = verificationStages(
      input({
        assignment: assignment({
          playerActiveManifestVersion: 4,
          lastSynchronizationError:
            "activation_trial_failed:no_content_evidence",
        }),
        status: status({ activeManifestVersion: 4 }),
      }),
    );
    expect(stateOf(failed, "activated")).toMatchObject({
      state: "problem",
      reason: "activation_failed",
    });
  });
});

describe("choosing the setup screen", () => {
  it("clears the playback result of another screen in the same write", () => {
    expect(screenChoice(TARGET, OTHER)).toEqual({
      "onboarding.screen_id": OTHER,
      "onboarding.first_playback": "none",
    });
  });
  it("keeps the result when the same screen is chosen again", () => {
    expect(screenChoice(TARGET, TARGET)).toEqual({
      "onboarding.screen_id": TARGET,
    });
  });
});
