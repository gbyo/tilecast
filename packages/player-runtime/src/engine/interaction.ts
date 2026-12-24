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
  interactionControlBounds,
  interactionPhase,
  PAGE_SETTLE_MS,
  recordInteractionInput,
  resolveInteractionLimits,
  resolveWayBackCorner,
  settleInteractionPage,
  startInteraction,
  type InteractionAction,
  type InteractionLimits,
  type InteractionPage,
  type InteractionPhase,
  type InteractionPlacement,
  type InteractionSession,
  type InteractionTargets,
  type WayBackCorner,
} from "@tilecast/presentation-model";
import {
  MAX_INTERACTION_ACTIONS,
  type InteractionActionCountV1,
  type InteractionEndReason,
  type InteractionSessionReportV1,
  type RuntimeInteractionLimitsV1,
  type RuntimeItem,
  type RuntimeLayoutPayload,
} from "../host/contract";
import { TimerGroup, type RuntimeClock } from "../clock/scheduler";
import { layoutPayload, type StageEntry } from "./model";
import { rotatedBounds } from "../views/layout-effects";

/**
 * How long the previous page stays while the next one prepares. A visitor then
 * gets a message with a way back; the page still replaces it when it is ready.
 */
export const PAGE_PREPARE_LIMIT_MS = 5_000;

/**
 * How long after a tap a Widget can answer with an event. A Widget cannot act
 * without a visitor, and one tap gives one event.
 */
export const WIDGET_EVENT_WINDOW_MS = 1_000;

/** A placement that the visitor can activate, in canvas units. */
export interface InteractionControl {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** The Widget receives the input. Otherwise the placement has one action. */
  widget?: { scroll: boolean };
}

export interface InteractionView {
  /** Changes when another page shows. */
  page: number;
  canvas: { width: number; height: number };
  placements: InteractionPlacement[];
  controls: InteractionControl[];
  /** An attract loop plays: any input opens the start page. */
  attract: boolean;
  /** The control that the Runtime draws because the page has none. */
  wayBack: { back: boolean; corner: WayBackCorner } | null;
  /**
   * The page shows remote web content. The way back takes space beside it,
   * because a host can draw that content above this document.
   */
  remoteWeb: boolean;
  /** The page is the web content itself, which receives its own input. */
  passThrough: boolean;
  /** The page cannot show. */
  problem: boolean;
  keyboard: InteractionKeyboard | null;
  /** Seconds until an unused session ends, while the warning shows. */
  warningSeconds: number | null;
}

/** The open keyboard. The text that the visitor enters is not known here. */
export interface InteractionKeyboard {
  /** Another one for each time that it opens. */
  id: number;
  controlId: string;
  label: string;
  /** What the field had when the keyboard opened. */
  value: string;
  /** The half of the screen that the field is not in. */
  dock: "top" | "bottom";
}

/** Visitor input, after the view found out what it is for. */
export type InteractionInput =
  /** Input that is not for a control. */
  | { type: "touch" }
  | { type: "activate"; controlId: string }
  /** Input for a Widget. `selects`: the Widget can answer with an event. */
  | { type: "widget"; controlId: string; selects: boolean }
  /** `empty`: the field has no text now. The text itself stays in the page. */
  | { type: "close_keyboard"; empty: boolean }
  | { type: "back" }
  | { type: "home" };

/** What a mounted Widget says to the session. */
export type WidgetMessage =
  | { type: "action"; event: string; recordId?: string }
  | { type: "view"; view: unknown }
  /** Open the keyboard. `y` is the middle of the field, in canvas units. */
  | { type: "text"; value: string; label: string; y: number };

/** A session report without the activation, which the controller adds. */
export type VisitReport = InteractionSessionReportV1 extends infer Report
  ? Report extends unknown
    ? Omit<Report, "activation">
    : never
  : never;

export interface InteractionPorts {
  clock: RuntimeClock;
  sessionId: () => string;
  targets: () => InteractionTargets;
  hasRecord(layoutId: string, recordId: string): boolean;
  /** What the start page is, so that a link to it is the same as Home. */
  startPage: (item: RuntimeItem) => InteractionPage;
  /**
   * The start page of the attract loop that plays, or null when the content is
   * not one. A loop takes no input while its start page cannot show.
   */
  attract: () => {
    layoutId: string;
    available: boolean;
    interaction: RuntimeInteractionLimitsV1 | undefined;
  } | null;
  /** Present a page; null is the start page. False when it cannot show. */
  show(page: InteractionPage | null): boolean;
  /** Hold what is on screen: a session starts. */
  started(): void;
  /** Sent before the page that it describes is presented. */
  report(report: VisitReport): void;
  /** The session is over. The controller presents the start page again. */
  ended(reason: InteractionEndReason): void;
  changed(view: InteractionView | null): void;
}

/** What a visitor left on a page that Back can open again. */
interface PageView {
  /** What each Widget keeps, such as its scroll position. */
  readonly views: Map<string, unknown>;
  /** The Widgets that can show text that the visitor entered. */
  readonly texts: Set<string>;
}

const pageView = (): PageView => ({ views: new Map(), texts: new Set() });

interface Shown {
  mount: number;
  item: RuntimeItem;
}

export class VisitorInteraction {
  private readonly timers: TimerGroup;
  private readonly pageTimer: TimerGroup;
  private session: InteractionSession | null = null;
  /** The session started from an attract loop, so its start page is linked. */
  private fromLoop = false;
  private loopMount: number | null = null;
  private startCorner: WayBackCorner | null | undefined;
  private limits: InteractionLimits = resolveInteractionLimits();
  private shown: Shown | null = null;
  /** The Playlist item that prepares behind the one on screen. */
  private incoming: number | null = null;
  /** The start page accepts a first input from this time. */
  private readyAtMs: number | null = null;
  private problem = false;
  private wayBack: InteractionView["wayBack"] = null;
  private published = "null";
  private pages = 0;
  /** The page that the visitor opened did not show yet. */
  private arriving = false;
  private readonly actions = new Map<string, InteractionActionCountV1>();
  private reported = "";
  /** The Widget that can answer, after a visitor selected something in it. */
  private asked: { controlId: string; untilMs: number } | null = null;
  private keyboard: InteractionKeyboard | null = null;
  private keyboards = 0;
  /** What Widgets keep for the visitor's way back, for each history entry. */
  private widgetViews: PageView[] = [];

  constructor(private readonly ports: InteractionPorts) {
    this.timers = new TimerGroup(ports.clock);
    this.pageTimer = new TimerGroup(ports.clock);
  }

  get active(): boolean {
    return this.session !== null;
  }

  /** The linked page the session is on, or null for the root presentation. */
  get page(): InteractionPage | null {
    return this.session && (this.fromLoop || this.session.history.length > 1)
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

  /** True when input for a Widget can go to it. */
  input(input: InteractionInput): boolean {
    const now = this.ports.clock.monotonicNow();
    this.asked = null;
    if (!this.session) {
      if (!this.begin(now)) return false;
      // The input that opens the start page is not for a control on it.
      if (this.fromLoop) {
        this.navigate();
        this.schedule();
        this.publish();
        return false;
      }
    }
    const session = this.session!;
    const phase = this.phase(session, now);
    if (phase.phase === "ended") {
      this.end(phase.reason);
      return false;
    }
    if (input.type === "widget") {
      const takes =
        phase.phase === "active" &&
        session.acceptsInputAtMs !== null &&
        now >= session.acceptsInputAtMs &&
        this.widgetInput(input.controlId) !== null;
      if (takes && input.selects)
        this.asked = {
          controlId: input.controlId,
          untilMs: now + WIDGET_EVENT_WINDOW_MS,
        };
      this.session = recordInteractionInput(session, this.limits, now);
      this.schedule();
      this.publish();
      return takes;
    }
    if (input.type === "close_keyboard") this.closeKeyboard(input.empty);
    const from = currentInteractionPage(session);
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
      if (result.result === "navigated") {
        if (input.type === "activate") this.count(from, input.controlId);
        this.opened(action);
      }
    }
    this.schedule();
    this.publish();
    return false;
  }

  /**
   * A Widget on screen answers. The answer cannot start or extend a session,
   * and it can cause only what the author set for the event.
   */
  widgetMessage(
    mount: number,
    controlId: string,
    message: WidgetMessage,
  ): void {
    const { session } = this;
    if (!session || mount !== this.shown?.mount || this.problem) return;
    // The page that this Widget is on is about to be replaced.
    if (session.acceptsInputAtMs === null) return;
    if (message.type === "view") {
      this.widgetViews[session.history.length - 1]?.views.set(
        controlId,
        message.view,
      );
      return;
    }
    const now = this.ports.clock.monotonicNow();
    const { asked } = this;
    this.asked = null;
    if (!asked || asked.controlId !== controlId || now > asked.untilMs) return;
    const accepted = this.widgetInput(controlId);
    if (message.type === "text") {
      if (
        !accepted?.input.includes("text") ||
        this.phase(session, now).phase !== "active"
      )
        return;
      const { value, label, y } = message;
      const middle = (this.layout()?.canvasHeight ?? 0) / 2;
      this.keyboard = {
        id: ++this.keyboards,
        controlId,
        label,
        value,
        dock: y > middle ? "top" : "bottom",
      };
      this.widgetViews[session.history.length - 1]?.texts.add(controlId);
      // The host protects the screen before the keyboard shows.
      this.announce();
      this.publish();
      return;
    }
    const on = accepted?.on ?? {};
    const action = Object.hasOwn(on, message.event) ? on[message.event] : null;
    if (!action || this.phase(session, now).phase !== "active") return;
    const from = currentInteractionPage(session);
    const { recordId } = message;
    const result = applyInteractionAction(
      session,
      this.limits,
      this.ports.targets(),
      action,
      now,
      action.action === "open_record" &&
        recordId !== undefined &&
        this.ports.hasRecord(action.layoutId, recordId)
        ? recordId
        : undefined,
    );
    if (result.result !== "navigated") return;
    this.session = { ...result.session, lastInputAtMs: session.lastInputAtMs };
    this.count(from, controlId);
    this.opened(action);
    this.schedule();
    this.publish();
  }

  /** What a Widget kept when the visitor left the page that shows now. */
  widgetView(controlId: string): unknown {
    return this.session
      ? this.widgetViews[this.session.history.length - 1]?.views.get(controlId)
      : undefined;
  }

  private closeKeyboard(empty: boolean): void {
    if (!this.keyboard) return;
    if (empty) this.widgetViews.at(-1)?.texts.delete(this.keyboard.controlId);
    this.keyboard = null;
    this.announce();
  }

  /**
   * Another page is on top. The saved views follow the history: Back keeps what
   * the page below it showed, and a visitor who starts again finds nothing.
   */
  private opened(action: InteractionAction): void {
    const depth = this.session!.history.length;
    if (action.action === "back") this.widgetViews.length = depth;
    else if (depth === 1) this.widgetViews = [pageView()];
    else {
      this.widgetViews.push(pageView());
      // A full history drops the page after the start page.
      if (this.widgetViews.length > depth) this.widgetViews.splice(1, 1);
    }
    this.arriving = true;
    this.navigate();
  }

  private widgetInput(controlId: string) {
    const layout = this.layout();
    return (
      (layout &&
        this.offered(layout).find((zone) => zone.id === controlId)
          ?.widgetInput) ??
      null
    );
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
    this.widgetViews.length = this.session.history.length;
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
    this.fromLoop = false;
    this.loopMount = null;
    this.asked = null;
    this.keyboard = null;
    this.widgetViews = [];
    this.incoming = null;
    this.problem = false;
    this.wayBack = null;
    this.shown = null;
    this.readyAtMs = null;
    this.ports.report({
      sessionId: session.id,
      state: "ended",
      reason,
      ...this.visit(false),
    });
    this.ports.ended(reason);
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
    if (!this.shown || this.readyAtMs === null || now < this.readyAtMs)
      return false;
    const loop = this.ports.attract();
    if (loop && !loop.available) return false;
    const layout = loop ?? layoutPayload(this.shown.item);
    if (!layout) return false;
    if (!loop && this.controls(layout as RuntimeLayoutPayload).length === 0)
      return false;
    this.fromLoop = loop !== null;
    this.loopMount = loop ? this.shown.mount : null;
    this.limits = resolveInteractionLimits(layout.interaction);
    this.startCorner = layout.interaction?.wayBack;
    this.session = startInteraction(
      this.ports.sessionId(),
      loop
        ? { kind: "layout", layoutId: loop.layoutId }
        : this.ports.startPage(this.shown.item),
      now,
      this.fromLoop,
    );
    this.widgetViews = [pageView()];
    // A linked page counts when it first shows.
    this.arriving = this.fromLoop;
    this.pages = this.fromLoop ? 0 : 1;
    this.actions.clear();
    this.reported = "";
    this.ports.started();
    // The start page of a loop is a linked page, and `navigate` reports it.
    if (!this.fromLoop) this.announce();
    return true;
  }

  /** Count an action by where it is. The visitor's position is not known here. */
  private count(page: InteractionPage, placementId: string): void {
    if (page.kind !== "layout" || !page.layoutId) return;
    const key = `${page.layoutId}/${placementId}`;
    const known = this.actions.get(key);
    if (known) known.count += 1;
    else if (this.actions.size < MAX_INTERACTION_ACTIONS)
      this.actions.set(key, { layoutId: page.layoutId, placementId, count: 1 });
  }

  private visit(away: boolean) {
    return {
      away,
      pages: this.pages,
      actions: [...this.actions.values()].map((action) => ({ ...action })),
    };
  }

  private announce(): void {
    const visit = this.visit(this.page !== null);
    // The text stays on the page after the keyboard closes, and Back shows it
    // again.
    const privateInput = (this.widgetViews.at(-1)?.texts.size ?? 0) > 0;
    const key = JSON.stringify([visit, privateInput]);
    if (key === this.reported) return;
    this.reported = key;
    this.ports.report({
      sessionId: this.session!.id,
      state: "active",
      maxSessionSeconds: this.limits.maxSessionSeconds,
      privateInput,
      ...visit,
    });
  }

  private navigate(): void {
    this.problem = false;
    this.keyboard = null;
    this.incoming = null;
    this.pageTimer.cancelAll();
    this.announce();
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
    if (this.arriving) {
      this.arriving = false;
      this.pages += 1;
      this.announce();
    }
    this.schedule();
    this.publish();
  }

  /** Show the message, and accept input so that its way back works. */
  private fail(): void {
    this.pageTimer.cancelAll();
    // Nothing is behind the start page but the loop.
    if (this.session!.history.length === 1) return this.end("content_ended");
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
      case "widget":
      case "close_keyboard":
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
    // While a loop plays, or its start page prepares, the items on screen are
    // the loop's.
    if (
      this.session
        ? this.shown.mount === this.loopMount
        : this.ports.attract() !== null
    )
      return null;
    return layoutPayload(this.shown.item);
  }

  /** Zones that can do something on this page. */
  private offered(layout: RuntimeLayoutPayload) {
    const targets = this.ports.targets();
    const depth = this.session?.history.length ?? 1;
    return layout.zones.filter((zone) => {
      if (zone.widgetInput) return true;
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

  private placements(layout: RuntimeLayoutPayload): InteractionPlacement[] {
    const offered = new Set(this.offered(layout).map((zone) => zone.id));
    return layout.zones.map((zone) => ({
      id: zone.id,
      ...rotatedBounds(zone, zone.rotation),
      layer: zone.layer,
      visible: true,
      ...(zone.groupId ? { groupId: zone.groupId } : {}),
      interactive: offered.has(zone.id),
    }));
  }

  private controls(layout: RuntimeLayoutPayload): InteractionControl[] {
    const placements = this.placements(layout);
    return this.offered(layout).map((zone) => ({
      id: zone.id,
      label: (zone.widgetInput ?? zone.interaction)!.label,
      ...interactionControlBounds(placements, zone.id)!,
      ...(zone.widgetInput
        ? { widget: { scroll: zone.widgetInput.input.includes("scroll") } }
        : {}),
    }));
  }

  private view(): InteractionView | null {
    const { session, shown } = this;
    if (!shown) return null;
    const layout = this.layout();
    const controls = layout ? this.controls(layout) : [];
    const attract = !session && (this.ports.attract()?.available ?? false);
    if (!session && !attract && controls.length === 0) return null;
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
      this.wayBack =
        depth > 1 && !authored
          ? {
              // From the second page, Home does the same, unless a Widget on
              // the first page keeps a search or a scroll position.
              back: depth > 2 || Boolean(this.widgetViews[0]?.views.size),
              corner: resolveWayBackCorner(
                layout?.interaction?.wayBack,
                this.startCorner,
              ),
            }
          : null;
    }
    const web = shown.item.kind === "website" || shown.item.kind === "youtube";
    return {
      page: shown.mount,
      canvas: {
        width: layout?.canvasWidth || 1920,
        height: layout?.canvasHeight || 1080,
      },
      placements: layout ? this.placements(layout) : [],
      controls,
      attract,
      wayBack: this.wayBack,
      // Read from what is on screen: a Layout in an opened Playlist offers no
      // controls, but its web content can still cover the way back.
      remoteWeb:
        web ||
        (layoutPayload(shown.item)?.zones.some((zone) => zone.remoteWeb) ??
          false),
      passThrough: web && !this.problem && !attract,
      problem: this.problem,
      keyboard: this.keyboard,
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
