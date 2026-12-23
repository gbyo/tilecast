/**
 * A visitor session on an interactive Layout: what the visitor can activate,
 * which page shows, and when the session ends.
 *
 * The rules are pure and shared (`@tilecast/presentation-model`). This module
 * gives them time and tells the playback controller which page to present. It
 * does not touch the DOM: the view renders `InteractionView` and returns
 * input. Input never carries a position or a key past the view.
 */
import {
  applyInteractionAction,
  completeInteractionPlaylist,
  currentInteractionPage,
  interactionPhase,
  PAGE_SETTLE_MS,
  recordInteractionInput,
  resolveInteractionLimits,
  settleInteractionPage,
  startInteraction,
  type InteractionAction,
  type InteractionLimits,
  type InteractionPage,
  type InteractionPhase,
  type InteractionPlacement,
  type InteractionSession,
  type InteractionTargets,
} from "@tilecast/presentation-model";
import type {
  InteractionEndReason,
  RuntimeItem,
  RuntimeLayoutPayload,
} from "../host/contract";
import { TimerGroup, type RuntimeClock } from "../clock/scheduler";
import { layoutPayload, type StageEntry } from "./model";

/**
 * How long the previous page stays while the next one prepares. A visitor then
 * gets a message with a way back; the page still replaces it when it is ready.
 */
export const PAGE_PREPARE_LIMIT_MS = 5_000;

/** A placement that the visitor can activate, in canvas units. */
export interface InteractionControl {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface InteractionView {
  /** Changes when another page shows. */
  page: number;
  canvas: { width: number; height: number };
  placements: InteractionPlacement[];
  controls: InteractionControl[];
  /** The control that the Runtime draws because the page has none. */
  wayBack: { back: boolean } | null;
  /**
   * The page shows remote web content. The way back takes space beside it,
   * because a host can draw that content above this document.
   */
  remoteWeb: boolean;
  /** The page is the web content itself, which receives its own input. */
  passThrough: boolean;
  /** The page cannot show. */
  problem: boolean;
  /** Seconds until an unused session ends, while the warning shows. */
  warningSeconds: number | null;
}

/** Visitor input, after the view found out what it is for. */
export type InteractionInput =
  /** Input that is not for a control. */
  | { type: "touch" }
  | { type: "activate"; controlId: string }
  | { type: "back" }
  | { type: "home" };

export interface InteractionPorts {
  clock: RuntimeClock;
  sessionId: () => string;
  targets: () => InteractionTargets;
  /** What the start page is, so that a link to it is the same as Home. */
  startPage: (item: RuntimeItem) => InteractionPage;
  /** Present a page; null is the start page. False when it cannot show. */
  show(page: InteractionPage | null): boolean;
  started(sessionId: string, limits: InteractionLimits): void;
  /** The session is over. The controller presents the start page again. */
  ended(sessionId: string, reason: InteractionEndReason): void;
  changed(view: InteractionView | null): void;
}

interface Shown {
  mount: number;
  item: RuntimeItem;
}

export class VisitorInteraction {
  private readonly timers: TimerGroup;
  private readonly pageTimer: TimerGroup;
  private session: InteractionSession | null = null;
  private limits: InteractionLimits = resolveInteractionLimits();
  private shown: Shown | null = null;
  /** The Playlist item that prepares behind the one on screen. */
  private incoming: number | null = null;
  /** The start page accepts a first input from this time. */
  private readyAtMs: number | null = null;
  private problem = false;
  private wayBack: InteractionView["wayBack"] = null;
  private published = "null";

  constructor(private readonly ports: InteractionPorts) {
    this.timers = new TimerGroup(ports.clock);
    this.pageTimer = new TimerGroup(ports.clock);
  }

  get active(): boolean {
    return this.session !== null;
  }

  /** The linked page the session is on, or null for the start page. */
  get page(): InteractionPage | null {
    return this.session && this.session.history.length > 1
      ? currentInteractionPage(this.session)
      : null;
  }

  describe(): Record<string, unknown> {
    return {
      active: this.active,
      depth: this.session?.history.length ?? 0,
      page: this.page?.kind ?? null,
      problem: this.problem,
    };
  }

  /** The occurrence on screen. Null when a Tilecast surface owns the screen. */
  stageChanged(stage: StageEntry | null): void {
    if (stage && stage.mount === this.shown?.mount) return;
    this.readyAtMs = null;
    if (stage?.phase === "shown") {
      this.shown = { mount: stage.mount, item: stage.item };
    } else if (!stage || !this.session) {
      // What is still on screen is about to be replaced.
      this.shown = null;
    }
    this.watchPlaylistItem(stage);
    this.publish();
  }

  /** The transition to an occurrence is over. */
  settled(mount: number): void {
    if (mount !== this.shown?.mount) return;
    if (this.incoming === mount) {
      this.incoming = null;
      this.pageTimer.cancelAll();
    }
    const now = this.ports.clock.monotonicNow();
    this.readyAtMs = now + PAGE_SETTLE_MS;
    // A page that was late replaces the message that stood in for it.
    if (
      this.session &&
      (this.session.acceptsInputAtMs === null || this.problem)
    )
      this.pageReady(now);
  }

  input(input: InteractionInput): void {
    const now = this.ports.clock.monotonicNow();
    if (!this.session && !this.begin(now)) return;
    const session = this.session!;
    const phase = this.phase(session, now);
    if (phase.phase === "ended") return this.end(phase.reason);
    const action =
      // Input during the warning means "I am still here", and nothing more: the
      // message covers the control below it.
      phase.phase === "warning" ? null : this.actionOf(input);
    if (!action) {
      this.session = recordInteractionInput(session, this.limits, now);
    } else {
      const result = applyInteractionAction(
        session,
        this.limits,
        this.ports.targets(),
        action,
        now,
      );
      this.session = result.session;
      if (result.result === "navigated") this.navigate();
    }
    this.schedule();
    this.publish();
  }

  /** The page on screen failed after it was presented. */
  pageFailed(): void {
    if (!this.page || this.problem) return;
    this.fail();
    this.schedule();
    this.publish();
  }

  /** An opened Playlist played its last item. */
  playlistEnded(): void {
    if (this.page?.kind !== "playlist") return;
    // Nothing of it was on screen. Going back without a word would look as if
    // the control did nothing.
    if (this.problem || this.session!.acceptsInputAtMs === null) {
      return this.pageFailed();
    }
    this.session = completeInteractionPlaylist(
      this.session!,
      this.ports.clock.monotonicNow(),
    );
    this.navigate();
    this.schedule();
    this.publish();
  }

  end(reason: InteractionEndReason): void {
    const session = this.session;
    if (!session) return;
    this.timers.cancelAll();
    this.pageTimer.cancelAll();
    this.session = null;
    this.incoming = null;
    this.problem = false;
    this.wayBack = null;
    this.shown = null;
    this.readyAtMs = null;
    this.ports.ended(session.id, reason);
    this.publish();
  }

  stop(): void {
    this.timers.cancelAll();
    this.pageTimer.cancelAll();
  }

  /** Nobody watches a Playlist that cannot show, so its idle time runs. */
  private phase(session: InteractionSession, now: number): InteractionPhase {
    return interactionPhase(
      this.problem
        ? { ...session, history: session.history.slice(0, 1) }
        : session,
      this.limits,
      now,
    );
  }

  private begin(now: number): boolean {
    const layout = this.shown ? layoutPayload(this.shown.item) : null;
    if (!layout || this.controls(layout).length === 0) return false;
    if (this.readyAtMs === null || now < this.readyAtMs) return false;
    this.limits = resolveInteractionLimits(layout.interaction);
    this.session = startInteraction(
      this.ports.sessionId(),
      this.ports.startPage(this.shown!.item),
      now,
    );
    this.ports.started(this.session.id, this.limits);
    return true;
  }

  private navigate(): void {
    this.problem = false;
    this.incoming = null;
    this.pageTimer.cancelAll();
    if (!this.ports.show(this.page)) return this.fail();
    // The start page is the root presentation, which recovers on its own.
    if (!this.page) return;
    this.limitPreparation();
  }

  /**
   * Each later item of an opened Playlist also has a limited time to prepare.
   * Until the first one shows, the limit of the page applies to all of them.
   */
  private watchPlaylistItem(stage: StageEntry | null): void {
    if (
      stage?.phase !== "preparing" ||
      stage.mount === this.incoming ||
      this.page?.kind !== "playlist" ||
      this.problem ||
      this.session!.acceptsInputAtMs === null
    )
      return;
    this.incoming = stage.mount;
    this.limitPreparation();
  }

  private limitPreparation(): void {
    this.pageTimer.cancelAll();
    this.pageTimer.after(PAGE_PREPARE_LIMIT_MS, () => {
      this.fail();
      this.schedule();
      this.publish();
    });
  }

  private pageReady(now: number): void {
    this.pageTimer.cancelAll();
    this.problem = false;
    this.session = settleInteractionPage(this.session!, now);
    this.schedule();
    this.publish();
  }

  /** Show the message, and accept input so that its way back works. */
  private fail(): void {
    this.pageTimer.cancelAll();
    this.problem = true;
    const now = this.ports.clock.monotonicNow();
    this.session = settleInteractionPage(this.session!, now);
    // The idle time did not run while the Playlist played.
    if (this.page?.kind === "playlist")
      this.session = { ...this.session, lastInputAtMs: now };
  }

  private schedule(): void {
    this.timers.cancelAll();
    if (!this.session) return;
    const now = this.ports.clock.monotonicNow();
    const phase = this.phase(this.session, now);
    if (phase.phase === "ended") return this.end(phase.reason);
    const wait = Math.max(0, phase.nextChangeAtMs - now);
    // The warning counts down, so it wakes each second.
    const next = phase.phase === "warning" ? wait % 1_000 || 1_000 : wait;
    this.timers.after(Math.min(wait, next), () => {
      this.schedule();
      this.publish();
    });
  }

  private actionOf(input: InteractionInput): InteractionAction | null {
    switch (input.type) {
      case "touch":
        return null;
      case "back":
      case "home":
        return { action: input.type };
      case "activate": {
        const layout = this.layout();
        return (
          (layout &&
            this.offered(layout).find((zone) => zone.id === input.controlId)
              ?.interaction?.action) ||
          null
        );
      }
    }
  }

  /** The interactive Layout on screen. An opened Playlist is display-only. */
  private layout(): RuntimeLayoutPayload | null {
    if (!this.shown || this.problem || this.page?.kind === "playlist")
      return null;
    return layoutPayload(this.shown.item);
  }

  /** Zones with an action that can do something on this page. */
  private offered(layout: RuntimeLayoutPayload) {
    const targets = this.ports.targets();
    const depth = this.session?.history.length ?? 1;
    return layout.zones.filter((zone) => {
      const action = zone.interaction?.action;
      switch (action?.action) {
        case "open_layout":
          return targets.layoutIds.includes(action.layoutId);
        case "open_playlist":
          return targets.playlistIds.includes(action.playlistId);
        case "back":
        case "home":
          return depth > 1;
        default:
          return false;
      }
    });
  }

  private controls(layout: RuntimeLayoutPayload): InteractionControl[] {
    const offered = this.offered(layout);
    return offered.map((zone) => {
      // A single action on a group applies to each member, so its control
      // covers them all.
      const alone =
        zone.groupId !== undefined &&
        offered.filter((other) => other.groupId === zone.groupId).length === 1;
      const parts = alone
        ? layout.zones.filter((other) => other.groupId === zone.groupId)
        : [zone];
      const x = Math.min(...parts.map((part) => part.x));
      const y = Math.min(...parts.map((part) => part.y));
      return {
        id: zone.id,
        label: zone.interaction!.label,
        x,
        y,
        width: Math.max(...parts.map((part) => part.x + part.width)) - x,
        height: Math.max(...parts.map((part) => part.y + part.height)) - y,
      };
    });
  }

  private view(): InteractionView | null {
    const { session, shown } = this;
    if (!shown) return null;
    const layout = this.layout();
    const controls = layout ? this.controls(layout) : [];
    if (!session && controls.length === 0) return null;
    const offered = new Set(controls.map((control) => control.id));
    const now = this.ports.clock.monotonicNow();
    const phase = session
      ? this.phase(session, now)
      : { phase: "active" as const };
    // While a page prepares, the previous one is still on screen; its way back
    // stays as it was.
    if (this.problem || session?.acceptsInputAtMs !== null) {
      const depth = session?.history.length ?? 1;
      const authored = layout?.zones.some(
        (zone) =>
          offered.has(zone.id) &&
          (zone.interaction?.action.action === "back" ||
            zone.interaction?.action.action === "home"),
      );
      this.wayBack = depth > 1 && !authored ? { back: depth > 2 } : null;
    }
    const web = shown.item.kind === "website" || shown.item.kind === "youtube";
    return {
      page: shown.mount,
      canvas: {
        width: layout?.canvasWidth || 1920,
        height: layout?.canvasHeight || 1080,
      },
      placements: (layout?.zones ?? []).map((zone) => ({
        id: zone.id,
        x: zone.x,
        y: zone.y,
        width: zone.width,
        height: zone.height,
        layer: zone.layer,
        visible: true,
        ...(zone.groupId ? { groupId: zone.groupId } : {}),
        interactive: offered.has(zone.id),
      })),
      controls,
      wayBack: this.wayBack,
      // Read from what is on screen: a Layout in an opened Playlist offers no
      // controls, but its web content can still cover the way back.
      remoteWeb:
        web ||
        (layoutPayload(shown.item)?.zones.some((zone) => zone.remoteWeb) ??
          false),
      passThrough: web && !this.problem,
      problem: this.problem,
      warningSeconds:
        phase.phase === "warning"
          ? Math.ceil((phase.nextChangeAtMs - now) / 1_000)
          : null,
    };
  }

  private publish(): void {
    const view = this.view();
    const key = JSON.stringify(view);
    if (key === this.published) return;
    this.published = key;
    this.ports.changed(view);
  }
}
