/**
 * The playlist lifecycle of one playing presentation, as an explicit state
 * machine.
 *
 * One actor runs per presentation generation. It decides which occurrence is
 * mounted, when it is shown, when it completes, how a failure is isolated and
 * when the rotation advances. It never touches the DOM: it publishes a
 * `StageEntry` that the stage renders, and it receives typed events back from
 * the item surfaces (ready, ended, failed, evidence).
 *
 * Time comes only from the injected `RuntimeClock`. Deadlines (an item's
 * duration, a failure back-off, the one-task advance hand-off) are scheduled
 * through a TimerGroup owned by the current occurrence and arrive as events;
 * mounting the next occurrence cancels the group, so nothing scheduled for a
 * replaced item can act on its successor.
 *
 * Under a shared (synchronized) timeline this machine never changes the
 * occurrence on its own: the group timeline re-presents at each boundary.
 */
import { and, assign, enqueueActions, setup, type ActorRefFrom } from "xstate";
import type { EvidenceKind, RuntimeItem } from "../host/contract";
import { TimerGroup, type RuntimeClock } from "../clock/scheduler";
import { MIN_ITEM_DWELL_MS, positiveDurationMs } from "../clock/duration";
import {
  ItemCompletion,
  playbackAuthorityOf,
  transitionForSwap,
  type CompletionOutcome,
  type CompletionSource,
  type PlaybackAuthority,
} from "./playback-policy";
import { remoteWebSpecOf } from "../remote-web/spec";
import {
  layoutPayload,
  widgetComponent,
  widgetPayload,
  type EngineReporter,
  type StageEntry,
} from "./model";

/** How long a still item stays up when the item has no duration. */
export const IMAGE_DEFAULT_MS = 10_000;
export const WEBSITE_DEFAULT_MS = 60_000;
/** Healthy long-lived content re-reports on this cadence. */
export const ALIVE_INTERVAL_MS = 30_000;
/** A playlist of nothing but empty widgets pauses this long per lap. */
export const EMPTY_LAP_PAUSE_MS = 30_000;

export interface PresentationInput {
  items: RuntimeItem[];
  generation: number;
  synchronized: boolean;
  /** The item on screen when this presentation took over, if any. */
  previousItemId: string | null;
  /** First mount number to use; mounts stay unique across presentations. */
  firstMount: number;
  /** Stop after the last item instead of starting again. */
  once?: boolean;
  /** Start held: see `HOLD`. */
  held?: boolean;
  clock: RuntimeClock;
  reporter: EngineReporter;
}

export interface PresentationContext {
  items: RuntimeItem[];
  generation: number;
  authority: PlaybackAuthority;
  index: number;
  consecutiveFailures: number;
  consecutiveEmptySkips: number;
  nextMount: number;
  /** Monotonic time the current occurrence mounted, for the dwell floor. */
  mountedAtMs: number;
  previousItemId: string | null;
  stage: StageEntry | null;
  /** The next mount starts a shared occurrence boundary. */
  sharedBoundary: boolean;
  once: boolean;
  held: boolean;
  completion: ItemCompletion;
  timers: TimerGroup;
  clock: RuntimeClock;
  reporter: EngineReporter;
}

type OnMount<T extends string, E = object> = { type: T; mount: number } & E;

/** Events a surface sends about the occurrence it renders. */
export type SurfaceEvent =
  | OnMount<"SURFACE_READY", { empty?: boolean; unverifiable?: boolean }>
  | OnMount<"WIDGET_EMPTY">
  | OnMount<"SURFACE_ENDED", { source: "ended" | "end-offset" }>
  | OnMount<"SURFACE_FAILED", { message: string }>
  | OnMount<"SURFACE_RESUMED">
  | OnMount<"SURFACE_EVIDENCE", { kind: EvidenceKind; zoneId?: string }>
  | OnMount<"WEBSITE_FAILED", { reason: string; fallback: boolean }>
  | OnMount<"WEBSITE_RECOVERED", { unverifiable?: boolean }>
  | OnMount<"FALLBACK_SHOWN">
  | OnMount<"ZONE_FAILED", { zoneId: string; message: string }>;

export type PresentationEvent =
  | SurfaceEvent
  | OnMount<"DURATION_DUE">
  | OnMount<"ADVANCE_DUE">
  | OnMount<"BACKOFF_DUE">
  | OnMount<"EMPTY_SKIP_DUE", { exhausted: boolean }>
  | OnMount<"OUTCOME", { outcome: Exclude<CompletionOutcome, "ignore"> }>
  | { type: "RETRY" }
  | { type: "SKIP" }
  | { type: "STOP" }
  /**
   * A visitor uses the item on screen, so it no longer completes. There is no
   * release: the end of the visitor session starts a new presentation.
   */
  | { type: "HOLD" }
  /**
   * The shared timeline reached its next occurrence boundary. The playlist is
   * rotated to the expected item; this actor stays, and mounts it.
   */
  | { type: "OCCURRENCE"; items: RuntimeItem[]; generation: number };

function currentItem(context: PresentationContext): RuntimeItem | null {
  return context.stage?.item ?? null;
}

export function missingPayloadReason(item: RuntimeItem): string | null {
  if (
    item.kind === "widget" &&
    !widgetPayload(item) &&
    !widgetComponent(item)
  ) {
    return "widget payload missing";
  }
  if (item.kind === "layout" && !layoutPayload(item)) {
    return "layout payload missing";
  }
  if (
    (item.kind === "website" || item.kind === "youtube") &&
    !remoteWebSpecOf(item)
  ) {
    return "website configuration missing";
  }
  return null;
}

/** Only a single-video local playlist restarts in place; see ItemCompletion. */
function loopsInPlace(context: PresentationContext): boolean {
  return (
    context.authority === "local" &&
    context.items.length === 1 &&
    !context.once &&
    context.stage?.item.kind === "video"
  );
}

function isAutoSkipWidget(
  item: RuntimeItem,
  authority: PlaybackAuthority,
): boolean {
  return (
    item.kind === "widget" &&
    widgetPayload(item)?.autoSkip === true &&
    authority === "local"
  );
}

function completionSource(event: PresentationEvent): CompletionSource | null {
  switch (event.type) {
    case "SURFACE_ENDED":
      return event.source;
    case "DURATION_DUE":
      return "duration-timer";
    case "WEBSITE_FAILED":
      return "failure";
    default:
      return null;
  }
}

export const presentationMachine = setup({
  types: {
    context: {} as PresentationContext,
    input: {} as PresentationInput,
    events: {} as PresentationEvent,
  },
  guards: {
    noItems: ({ context }) => context.items.length === 0,
    hasStage: ({ context }) => context.stage !== null,
    isCurrent: ({ context, event }) =>
      "mount" in event && context.stage?.mount === event.mount,
    missingPayload: ({ context }) => {
      const item = currentItem(context);
      return item !== null && missingPayloadReason(item) !== null;
    },
    autoSkipWidget: ({ context }) => {
      const item = currentItem(context);
      return item !== null && isAutoSkipWidget(item, context.authority);
    },
    skipEmptyComponent: ({ context, event }) => {
      const item = currentItem(context);
      const empty =
        (event.type === "SURFACE_READY" && event.empty === true) ||
        event.type === "WIDGET_EMPTY";
      return (
        empty &&
        context.authority === "local" &&
        item?.kind === "widget" &&
        widgetComponent(item)?.component.empty === "skip-eligible"
      );
    },
    /** The last item of a presentation that plays one time has ended. */
    lapDone: ({ context }) =>
      context.once && context.index + 1 >= context.items.length,
    canSkip: ({ context }) =>
      context.stage !== null && context.authority === "local",
    /**
     * Only a shared presentation takes boundaries, and only forward: a
     * generation that is not newer belongs to a timeline that has been
     * replaced.
     */
    newerSharedOccurrence: ({ context, event }) =>
      event.type === "OCCURRENCE" &&
      context.authority === "shared" &&
      event.items.length > 0 &&
      event.generation > context.generation,
    advances: ({ event }) =>
      event.type === "OUTCOME" && event.outcome === "advance",
    restarts: ({ event }) =>
      event.type === "OUTCOME" && event.outcome === "restart",
    websiteFallback: ({ event }) =>
      event.type === "WEBSITE_FAILED" && event.fallback,
  },
  actions: {
    /** Mount the occurrence at `context.index`. */
    mount: assign(({ context }) => {
      const item = context.items[context.index]!;
      // Decided before the stage moves on: the item leaving the screen is
      // what says whether this swap has anything to dissolve.
      const outgoing = context.stage?.item.id ?? context.previousItemId;
      const stage: StageEntry = {
        mount: context.nextMount,
        generation: context.generation,
        item,
        transition: transitionForSwap(item.transition, outgoing, item.id),
        phase: "preparing",
        restarts: 0,
        ...(context.sharedBoundary ? { sharedBoundary: true as const } : {}),
      };
      return {
        stage,
        sharedBoundary: false,
        nextMount: context.nextMount + 1,
        mountedAtMs: context.clock.monotonicNow(),
        // Exactly one completion may act per occurrence. Only a single-video
        // local playlist restarts in place; everything else advances.
        completion: new ItemCompletion(
          context.authority,
          context.items.length === 1 && !context.once && item.kind === "video",
        ),
        consecutiveEmptySkips:
          isAutoSkipWidget(item, context.authority) ||
          (context.authority === "local" &&
            item.kind === "widget" &&
            widgetComponent(item)?.component.empty === "skip-eligible")
            ? context.consecutiveEmptySkips
            : 0,
      };
    }),
    /**
     * A single local video loops in place. Its authored duration bounds every
     * lap of visible playback, so the deadline starts when a lap starts
     * playing: when the occurrence is first shown and after each restart.
     */
    armLapDuration: ({ context, self }) => {
      const stage = context.stage;
      if (!stage || !loopsInPlace(context)) return;
      const authored = positiveDurationMs(stage.item.durationMs);
      if (!authored) return;
      context.timers.cancelAll();
      // The dwell floor in finish is measured from the mount, which an
      // in-place restart keeps. Apply it per lap here, or a sub-second
      // duration would restart the video as fast as timers fire.
      context.timers.after(Math.max(authored, MIN_ITEM_DWELL_MS), () =>
        self.send({ type: "DURATION_DUE", mount: stage.mount }),
      );
    },
    /** Evidence and deadlines that start with the occurrence itself. */
    startOccurrence: ({ context, self }) => {
      context.timers.cancelAll();
      const stage = context.stage!;
      const item = stage.item;
      // The host opens a child playback session on this signal.
      context.reporter.evidence("item-started", item.id);
      if (context.authority !== "local") return;
      const due = (delayMs: number) =>
        context.timers.after(delayMs, () =>
          self.send({ type: "DURATION_DUE", mount: stage.mount }),
        );
      const authored = positiveDurationMs(item.durationMs);
      if (item.kind === "video" && authored) {
        // A fixed duration (rare for video) also bounds the item.
        due(authored);
      } else if (item.kind === "website" || item.kind === "youtube") {
        // YouTube "play until the video ends" completes on the player's own
        // end signal (SURFACE_ENDED), not on a timer.
        const untilEnd =
          authored == null &&
          remoteWebSpecOf(item)?.presentation.playUntilEnd === true;
        if (!untilEnd) due(authored ?? WEBSITE_DEFAULT_MS);
      }
    },
    /**
     * Take the next shared occurrence. What a freshly started actor would
     * hold, apart from the mount numbering, which continues.
     */
    adoptOccurrence: assign(({ event }) =>
      event.type === "OCCURRENCE"
        ? {
            items: event.items,
            generation: event.generation,
            index: 0,
            consecutiveFailures: 0,
            consecutiveEmptySkips: 0,
            sharedBoundary: true,
          }
        : {},
    ),
    hold: assign({ held: true }),
    nextIndex: assign(({ context }) => ({
      index: (context.index + 1) % context.items.length,
    })),
    showStage: assign(({ context }) => ({
      stage: context.stage
        ? { ...context.stage, phase: "shown" as const }
        : null,
      consecutiveFailures: 0,
      consecutiveEmptySkips: 0,
    })),
    markStageSkipping: assign(({ context }) => ({
      stage: context.stage
        ? { ...context.stage, phase: "skipping" as const }
        : null,
    })),
    /** Evidence, heartbeats and completion once an occurrence is visible. */
    onShown: ({ context, event, self }) => {
      const stage = context.stage!;
      const item = stage.item;
      const report = context.reporter;
      const alive = (kind: EvidenceKind) =>
        context.timers.every(ALIVE_INTERVAL_MS, () =>
          report.evidence(kind, item.id),
        );
      const authored = positiveDurationMs(item.durationMs);
      const complete = (delayMs: number | null) => {
        if (context.authority !== "local" || !delayMs) return;
        context.timers.after(delayMs, () =>
          self.send({ type: "DURATION_DUE", mount: stage.mount }),
        );
      };
      switch (item.kind) {
        case "image":
          report.evidence("image-shown", item.id);
          alive("image-shown");
          // Zero is not a duration. It reads as "unset", so an image stored
          // with 0 gets the default instead of holding the playlist forever.
          complete(authored ?? IMAGE_DEFAULT_MS);
          break;
        case "widget":
          report.evidence("widget-shown", item.id);
          alive("widget-alive");
          complete(authored);
          break;
        case "layout":
          report.evidence("layout-shown", item.id);
          alive("layout-alive");
          complete(authored);
          break;
        case "website":
        case "youtube":
          // A frame load alone proves nothing: the host says when it saw
          // the navigation itself succeed.
          report.evidence(
            event.type === "SURFACE_READY" && event.unverifiable === true
              ? "website-unverifiable"
              : "website-loaded",
            item.id,
          );
          alive("website-alive");
          break;
        case "video":
          break;
      }
    },
    /** Ask the arbiter what a completion signal means for this occurrence. */
    finish: enqueueActions(({ context, event, enqueue, self }) => {
      const source = completionSource(event);
      if (!source || !context.stage || context.held) return;
      // A duration timer never completes an occurrence before it has been on
      // screen for the dwell floor. A zero or one-millisecond duration would
      // otherwise advance, remount the same item and repeat as fast as the
      // renderer can paint. The completion is not dropped: it is delivered
      // again once the floor has passed, before the arbiter settles, so
      // exactly one path still wins the occurrence. Completions the surface
      // reports itself (media ended, end offset) come from the media's own
      // clock, not from a number in the manifest, and are not delayed.
      const remainingDwellMs =
        MIN_ITEM_DWELL_MS -
        (context.clock.monotonicNow() - context.mountedAtMs);
      if (source === "duration-timer" && remainingDwellMs > 0) {
        const timers = context.timers;
        enqueue(() => timers.after(remainingDwellMs, () => self.send(event)));
        return;
      }
      // The arbiter is settled here, while the transition is computed, so a
      // second signal in the same macrostep already sees it settled.
      const outcome = context.completion.complete(source);
      if (outcome === "ignore") return;
      // One completion path won the occurrence; cancel the competing deadline
      // so it cannot fire into the restart or the next item.
      const timers = context.timers;
      enqueue(() => timers.cancelAll());
      enqueue.raise({ type: "OUTCOME", mount: context.stage.mount, outcome });
    }),
    restartInPlace: enqueueActions(({ context, enqueue }) => {
      const stage = context.stage!;
      const reporter = context.reporter;
      enqueue(() => reporter.evidence("item-transition", stage.item.id));
      // Single-item loop: the stage seeks and replays the same element.
      enqueue.assign({ stage: { ...stage, restarts: stage.restarts + 1 } });
    }),
    reportTransition: ({ context }) => {
      context.reporter.evidence(
        "item-transition",
        currentItem(context)?.id ?? null,
      );
    },
    scheduleAdvance: ({ context, self }) => {
      const mount = context.stage!.mount;
      context.timers.cancelAll();
      // The host may activate a pending manifest on this boundary and push a
      // fresh presentation; one task lets that land so the swap is seamless
      // rather than one item late.
      context.timers.soon(() => self.send({ type: "ADVANCE_DUE", mount }));
    },
    recordFailure: enqueueActions(({ context, event, enqueue }) => {
      const item = currentItem(context);
      const message =
        event.type === "SURFACE_FAILED"
          ? event.message
          : ((item && missingPayloadReason(item)) ?? "item failed");
      const reporter = context.reporter;
      enqueue(() => reporter.playbackError(item?.id ?? null, message));
      enqueue.assign({ consecutiveFailures: context.consecutiveFailures + 1 });
    }),
    scheduleBackoff: ({ context, self }) => {
      context.timers.cancelAll();
      if (context.authority === "shared") {
        // The group timeline moves this screen to the next occurrence.
        // Advancing locally would desync the group until the next boundary.
        return;
      }
      const mount = context.stage!.mount;
      // Isolate the failure and keep rotating; the pause grows when
      // everything is failing so a fully broken playlist does not spin.
      const delay = Math.min(
        2_000 *
          Math.max(context.consecutiveFailures - context.items.length, 0) +
          1_000,
        30_000,
      );
      context.timers.after(delay, () =>
        self.send({ type: "BACKOFF_DUE", mount }),
      );
    },
    startEmptySkip: enqueueActions(({ context, enqueue, self }) => {
      context.timers.cancelAll();
      const skips = context.consecutiveEmptySkips + 1;
      enqueue.assign({ consecutiveEmptySkips: skips });
      const stage = context.stage!;
      const { reporter, timers } = context;
      const exhausted = skips >= context.items.length;
      enqueue(() => {
        reporter.evidence("widget-empty", stage.item.id);
        timers.after(exhausted && !context.once ? EMPTY_LAP_PAUSE_MS : 0, () =>
          self.send({ type: "EMPTY_SKIP_DUE", mount: stage.mount, exhausted }),
        );
      });
    }),
    resetEmptySkipsIfExhausted: assign(({ context, event }) => ({
      consecutiveEmptySkips:
        event.type === "EMPTY_SKIP_DUE" && event.exhausted
          ? 0
          : context.consecutiveEmptySkips,
    })),
    reportZoneFailure: ({ context, event }) => {
      if (event.type !== "ZONE_FAILED") return;
      context.reporter.playbackError(
        currentItem(context)?.id ?? null,
        `zone ${event.zoneId}: ${event.message}`,
      );
    },
    reportSurfaceEvidence: ({ context, event }) => {
      if (event.type !== "SURFACE_EVIDENCE") return;
      context.reporter.evidence(
        event.kind,
        currentItem(context)?.id ?? null,
        event.zoneId,
      );
    },
    occurrenceStarted: ({ context }) => context.completion.occurrenceStarted(),
    websiteFailed: ({ context, event }) => {
      if (event.type !== "WEBSITE_FAILED") return;
      context.reporter.playbackError(
        currentItem(context)?.id ?? null,
        "website failed: " + event.reason,
      );
    },
    websiteRecovered: ({ context, event }) => {
      context.reporter.websiteRecovered();
      context.reporter.evidence(
        event.type === "WEBSITE_RECOVERED" && event.unverifiable === true
          ? "website-unverifiable"
          : "website-loaded",
        currentItem(context)?.id ?? null,
      );
    },
    fallbackShown: ({ context, self }) => {
      const stage = context.stage!;
      context.reporter.evidence("image-shown", stage.item.id);
      if (context.authority !== "local") return;
      context.timers.after(
        positiveDurationMs(stage.item.durationMs) ?? WEBSITE_DEFAULT_MS,
        () => self.send({ type: "DURATION_DUE", mount: stage.mount }),
      );
    },
    stopTimers: ({ context }) => context.timers.cancelAll(),
  },
}).createMachine({
  id: "presentation",
  context: ({ input }) => {
    const authority = playbackAuthorityOf(input.synchronized);
    return {
      items: input.items,
      generation: input.generation,
      authority,
      index: 0,
      consecutiveFailures: 0,
      consecutiveEmptySkips: 0,
      nextMount: input.firstMount,
      mountedAtMs: input.clock.monotonicNow(),
      previousItemId: input.previousItemId,
      stage: null,
      sharedBoundary: false,
      once: input.once === true,
      held: input.held === true,
      completion: new ItemCompletion(authority, false),
      timers: new TimerGroup(input.clock),
      clock: input.clock,
      reporter: input.reporter,
    };
  },
  initial: "start",
  on: {
    STOP: { target: ".stopped" },
    HOLD: { actions: "hold" },
    // A retry command re-mounts the current occurrence from scratch.
    RETRY: { guard: "hasStage", target: ".routing", reenter: true },
    // A grouped screen cannot skip on its own: the shared timeline would snap
    // it back within milliseconds.
    SKIP: { guard: "canSkip", target: ".advancing", reenter: true },
    OCCURRENCE: {
      guard: "newerSharedOccurrence",
      target: ".routing",
      reenter: true,
      actions: "adoptOccurrence",
    },
    SURFACE_EVIDENCE: { guard: "isCurrent", actions: "reportSurfaceEvidence" },
    ZONE_FAILED: { guard: "isCurrent", actions: "reportZoneFailure" },
  },
  states: {
    start: {
      always: [{ guard: "noItems", target: "empty" }, { target: "routing" }],
    },
    empty: {},
    /** Every item of a presentation that plays one time has ended. */
    completed: { entry: "stopTimers" },
    stopped: {
      type: "final",
      entry: "stopTimers",
    },
    /** Mount the occurrence at `index` and decide how it is shown. */
    routing: {
      entry: ["mount", "startOccurrence"],
      always: [
        { guard: "missingPayload", target: "failed" },
        { guard: "autoSkipWidget", target: "skipping" },
        { target: "preparing" },
      ],
    },
    /** Staged on the hidden layer; the surface is loading. */
    preparing: {
      on: {
        SURFACE_READY: [
          {
            guard: and(["isCurrent", "skipEmptyComponent"]),
            target: "skipping",
          },
          {
            guard: "isCurrent",
            target: "showing",
            actions: ["showStage", "onShown", "armLapDuration"],
          },
        ],
        WIDGET_EMPTY: {
          guard: and(["isCurrent", "skipEmptyComponent"]),
          target: "skipping",
        },
        FALLBACK_SHOWN: {
          guard: "isCurrent",
          target: "showing",
          actions: ["showStage", "fallbackShown"],
        },
        SURFACE_FAILED: { guard: "isCurrent", target: "failed" },
        DURATION_DUE: { guard: "isCurrent", actions: "finish" },
        WEBSITE_FAILED: [
          {
            guard: and(["isCurrent", "websiteFallback"]),
            actions: "websiteFailed",
          },
          { guard: "isCurrent", actions: ["websiteFailed", "finish"] },
        ],
        OUTCOME: [
          { guard: "advances", target: "advancing" },
          // The mount-time deadline of a looping video passed before its
          // first frame. Nothing has played yet, so there is no lap to
          // restart: reopen the arbiter and let the lap start when shown.
          { guard: "restarts", actions: "occurrenceStarted" },
        ],
      },
    },
    /** On screen. */
    showing: {
      on: {
        WIDGET_EMPTY: {
          guard: and(["isCurrent", "skipEmptyComponent"]),
          target: "skipping",
        },
        SURFACE_ENDED: { guard: "isCurrent", actions: "finish" },
        DURATION_DUE: { guard: "isCurrent", actions: "finish" },
        SURFACE_RESUMED: {
          guard: "isCurrent",
          actions: ["occurrenceStarted", "armLapDuration"],
        },
        SURFACE_FAILED: { guard: "isCurrent", target: "failed" },
        WEBSITE_RECOVERED: { guard: "isCurrent", actions: "websiteRecovered" },
        WEBSITE_FAILED: [
          {
            guard: and(["isCurrent", "websiteFallback"]),
            actions: "websiteFailed",
          },
          { guard: "isCurrent", actions: ["websiteFailed", "finish"] },
        ],
        FALLBACK_SHOWN: { guard: "isCurrent", actions: "fallbackShown" },
        OUTCOME: [
          { guard: "advances", target: "advancing" },
          { guard: "restarts", actions: "restartInPlace" },
        ],
      },
    },
    /** The item-transition is reported; the next occurrence mounts next task. */
    advancing: {
      entry: ["reportTransition", "scheduleAdvance"],
      on: {
        ADVANCE_DUE: [
          { guard: and(["isCurrent", "lapDone"]), target: "completed" },
          { guard: "isCurrent", target: "routing", actions: "nextIndex" },
        ],
      },
    },
    failed: {
      entry: ["recordFailure", "scheduleBackoff"],
      on: {
        SURFACE_FAILED: { guard: "isCurrent", target: "failed", reenter: true },
        BACKOFF_DUE: [
          { guard: and(["isCurrent", "lapDone"]), target: "completed" },
          { guard: "isCurrent", target: "routing", actions: "nextIndex" },
        ],
      },
    },
    skipping: {
      entry: ["markStageSkipping", "startEmptySkip"],
      on: {
        EMPTY_SKIP_DUE: {
          guard: "isCurrent",
          target: "advancing",
          actions: "resetEmptySkipsIfExhausted",
        },
      },
    },
  },
});

export type PresentationActor = ActorRefFrom<typeof presentationMachine>;
