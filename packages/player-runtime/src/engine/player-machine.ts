/**
 * The top-level player lifecycle: which kind of surface owns the display, and,
 * while content plays, which presentation actor runs it.
 *
 * Every new presentation replaces the previous one outright. Re-entering the
 * `playing` state stops the invoked presentation actor (cancelling all of its
 * deadlines) and invokes a fresh one, which is how a takeover, a manifest
 * change or a re-projection interrupts whatever was running. The stage keeps
 * the outgoing frame on screen until the incoming occurrence is ready, so
 * replacement never exposes black.
 *
 * A shared timeline's ordinary occurrence boundary is not a replacement. The
 * presentation is the same one; the group has simply reached its next item. It
 * arrives as `OCCURRENCE`, which the running presentation actor takes itself,
 * so a single video looping on a group does not rebuild the whole actor, and
 * what it renders, once per lap.
 */
import { assign, sendTo, setup } from "xstate";
import type { RuntimePresentation } from "../host/contract";
import type { RuntimeClock } from "../clock/scheduler";
import type { EngineReporter } from "./model";
import {
  presentationMachine,
  type PresentationEvent,
  type SurfaceEvent,
} from "./presentation-machine";

/** Mount numbering and the last shown item survive presentation changes. */
export interface StageMemory {
  nextMount: number;
  lastItemId: string | null;
}

export interface PlayerInput {
  clock: RuntimeClock;
  reporter: EngineReporter;
  memory: StageMemory;
}

/** How a presentation runs when a visitor session shows it. */
export interface PlayMode {
  /** Play the items one time. */
  once?: boolean;
  /** The first item does not complete. */
  held?: boolean;
}

export interface PlayerContext extends PlayerInput {
  presentation: RuntimePresentation | null;
  mode: PlayMode;
}

export type PlayerEvent =
  | { type: "PRESENT"; presentation: RuntimePresentation; mode?: PlayMode }
  | { type: "HOLD" }
  | {
      type: "OCCURRENCE";
      presentation: Extract<RuntimePresentation, { state: "playing" }>;
    }
  | { type: "RETRY" }
  | { type: "SKIP" }
  | SurfaceEvent;

export const PRESENTATION_ACTOR_ID = "presentation";

export const playerMachine = setup({
  types: {
    context: {} as PlayerContext,
    input: {} as PlayerInput,
    events: {} as PlayerEvent,
  },
  actors: { presentation: presentationMachine },
  guards: {
    playing: ({ context }) => context.presentation?.state === "playing",
    sleeping: ({ context }) => context.presentation?.state === "sleep",
    /** A boundary from a timeline that has been replaced is ignored. */
    newerGeneration: ({ context, event }) =>
      event.type === "OCCURRENCE" &&
      context.presentation?.state === "playing" &&
      event.presentation.generation > context.presentation.generation,
  },
  actions: {
    store: assign({
      presentation: ({ event }) =>
        event.type === "PRESENT" ? event.presentation : null,
      mode: ({ event }) => (event.type === "PRESENT" && event.mode) || {},
    }),
    adoptOccurrence: assign({
      presentation: ({ event }) =>
        event.type === "OCCURRENCE" ? event.presentation : null,
    }),
    forwardOccurrence: sendTo(PRESENTATION_ACTOR_ID, ({ event }) => {
      const presentation =
        event.type === "OCCURRENCE" ? event.presentation : null;
      return {
        type: "OCCURRENCE" as const,
        items: presentation?.items ?? [],
        generation: presentation?.generation ?? 0,
      };
    }),
    forward: sendTo(
      PRESENTATION_ACTOR_ID,
      ({ event }) => event as PresentationEvent,
    ),
  },
}).createMachine({
  id: "player",
  context: ({ input }) => ({ ...input, presentation: null, mode: {} }),
  initial: "waiting",
  on: {
    PRESENT: { target: ".routing", reenter: true, actions: "store" },
  },
  states: {
    waiting: {},
    routing: {
      always: [
        { guard: "playing", target: "playing" },
        { guard: "sleeping", target: "sleep" },
        { target: "status" },
      ],
    },
    /** A Tilecast-owned surface: setup, pairing, idle, error, safe mode. */
    status: {},
    /** Outside active hours: true black or the configured overlay. */
    sleep: {},
    playing: {
      // Stopping an invoked actor does not run its exit actions, so the
      // presentation's timers (duration deadlines and liveness heartbeats)
      // would outlive it and report evidence for an item no longer on screen.
      // Ask it to stop itself first; it cancels every deadline it scheduled.
      exit: sendTo(PRESENTATION_ACTOR_ID, { type: "STOP" }),
      invoke: {
        id: PRESENTATION_ACTOR_ID,
        src: "presentation",
        input: ({ context }) => {
          const presentation = context.presentation as Extract<
            RuntimePresentation,
            { state: "playing" }
          >;
          return {
            items: presentation.items,
            generation: presentation.generation,
            synchronized: presentation.synchronized === true,
            previousItemId: context.memory.lastItemId,
            firstMount: context.memory.nextMount,
            once: context.mode.once === true,
            held: context.mode.held === true,
            clock: context.clock,
            reporter: context.reporter,
          };
        },
      },
      on: {
        OCCURRENCE: {
          guard: "newerGeneration",
          actions: ["adoptOccurrence", "forwardOccurrence"],
        },
        HOLD: { actions: "forward" },
        RETRY: { actions: "forward" },
        SKIP: { actions: "forward" },
        SURFACE_READY: { actions: "forward" },
        WIDGET_EMPTY: { actions: "forward" },
        SURFACE_ENDED: { actions: "forward" },
        SURFACE_FAILED: { actions: "forward" },
        SURFACE_RESUMED: { actions: "forward" },
        SURFACE_EVIDENCE: { actions: "forward" },
        WEBSITE_FAILED: { actions: "forward" },
        WEBSITE_RECOVERED: { actions: "forward" },
        FALLBACK_SHOWN: { actions: "forward" },
        ZONE_FAILED: { actions: "forward" },
      },
    },
  },
});
