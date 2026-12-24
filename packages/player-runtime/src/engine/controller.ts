/**
 * The playback engine's single entry point.
 *
 * Takes host presentation messages, projects widget and layout references when
 * the host sent a projection context, hands synchronized presentations to the
 * shared timeline, and runs everything else through the player machine. It
 * publishes a small view state (which surface, which stage entry) that the
 * Lit views render; views send surface events back through `surface()`.
 *
 * Nothing here touches the DOM, and nothing here reads a timer except through
 * the injected clock.
 */
import { createActor, type Actor } from "xstate";
import type { InteractionPage } from "@tilecast/presentation-model";
import type {
  ActivationRefV1,
  EvidenceKind,
  InteractionEndReason,
  InteractionSessionReportV1,
  PresentationMessage,
  PresentationResultV1,
  RuntimeItem,
  RuntimePresentation,
} from "../host/contract";
import { TimerGroup, type RuntimeClock } from "../clock/scheduler";
import {
  createProjector,
  presentationNeedsProjection,
  PROJECTION_INTERVAL_MS,
  type Projector,
} from "../compat/projector";
import { ExpiredPublications } from "../compat/projection/expiry";
import {
  VisitorInteraction,
  type InteractionInput,
  type InteractionView,
  type WidgetMessage,
} from "./interaction";
import {
  contentKey,
  layoutPayload,
  type EngineReporter,
  type StageEntry,
} from "./model";
import {
  PRESENTATION_ACTOR_ID,
  playerMachine,
  type PlayMode,
  type StageMemory,
} from "./player-machine";
import type { SurfaceEvent } from "./presentation-machine";
import { PlaybackDiagnostics } from "./diagnostics";
import {
  SynchronizedTimeline,
  type PresentKind,
  type SyncPosition,
} from "./timeline";

export type RuntimeViewState =
  | { mode: "waiting" }
  | { mode: "status"; presentation: RuntimePresentation; key: number }
  | {
      mode: "sleep";
      presentation: Extract<RuntimePresentation, { state: "sleep" }>;
      key: number;
    }
  | { mode: "playing"; stage: StageEntry | null; key: number };

/** What the engine tells the host. Activation tagging happens here. */
export interface HostReports {
  evidence(
    activation: ActivationRefV1 | null,
    kind: EvidenceKind,
    itemId: string | null,
    zoneId?: string,
  ): void;
  playbackError(
    activation: ActivationRefV1 | null,
    itemId: string | null,
    message: string,
  ): void;
  presentationResult(result: PresentationResultV1): void;
  websiteRecovered(): void;
  interactionSession?(report: InteractionSessionReportV1): void;
}

export interface ControllerOptions {
  clock: RuntimeClock;
  reports: HostReports;
  /** Whether the host supplies synchronized timing (a capability). */
  synchronizedPlayback: boolean;
  /**
   * Accept visitor input on interactive Layouts (a host capability), with the
   * source of session IDs. Absent: every Layout is display-only.
   */
  interaction?: { sessionId: () => string };
  /** Shared with the stage so one instance describes the whole engine. */
  diagnostics?: PlaybackDiagnostics;
}

/** Least time between two reports that a linked page keeps playing. */
const PAGE_EVIDENCE_INTERVAL_MS = 10_000;

/** Evidence that shows a prepared item, not that one is on its way. */
const PAGE_PROGRESS: ReadonlySet<EvidenceKind> = new Set([
  "image-shown",
  "video-progress",
  "widget-shown",
  "widget-alive",
  "layout-shown",
  "layout-alive",
  "layout-zone-rendered",
  "website-loaded",
  "website-alive",
]);

/** What each kind of item reports while it plays normally. */
const ALIVE_KIND: Readonly<Record<RuntimeItem["kind"], EvidenceKind>> = {
  image: "image-shown",
  video: "video-progress",
  widget: "widget-alive",
  layout: "layout-alive",
  website: "website-alive",
  youtube: "website-alive",
};

/** The media an item shows, so that media which is no longer valid is noticed. */
function mediaOf(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const entry of value) mediaOf(entry, found);
  } else if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (
        typeof entry === "string" &&
        ["src", "fallbackSrc", "backgroundImage"].includes(key)
      )
        found.add(entry);
      else mediaOf(entry, found);
    }
  }
  return found;
}

/** The items on screen, with those that play in a zone of a Layout. */
function itemIds(items: readonly RuntimeItem[]): string[] {
  return items.flatMap((item) => [
    item.id,
    ...(layoutPayload(item)?.zones ?? []).flatMap((zone) =>
      (zone.playlistItems ?? []).map(({ id }) => `${item.id}/${zone.id}/${id}`),
    ),
  ]);
}

type Playing = Extract<RuntimePresentation, { state: "playing" }>;

interface Projected {
  projector: Projector;
  message: PresentationMessage;
  key: string;
  /** The start page of an attract loop, once it was asked for. */
  attract?: { layout: ReturnType<typeof layoutPayload> };
}

export class PlaybackController {
  private readonly clock: RuntimeClock;
  private readonly reports: HostReports;
  private readonly player: Actor<typeof playerMachine>;
  private readonly memory: StageMemory = { nextMount: 1, lastItemId: null };
  private readonly timeline: SynchronizedTimeline;
  private readonly projectionTimers: TimerGroup;
  private readonly expiryTimers: TimerGroup;
  /** Wall times at which data that was put on screen expires. */
  private readonly expiries = new Set<number>();
  private readonly expiredPublications = new ExpiredPublications();
  private readonly expiryListeners = new Set<
    (current: ReadonlySet<string>) => void
  >();
  private projected: Projected | null = null;
  private items: RuntimeItem[] = [];
  readonly diagnostics: PlaybackDiagnostics;
  private readonly listeners = new Set<(state: RuntimeViewState) => void>();
  private readonly syncListeners = new Set<(p: SyncPosition | null) => void>();
  private activation: ActivationRefV1 | null = null;
  private generation = 0;
  private presentKey = 0;
  private view: RuntimeViewState = { mode: "waiting" };
  private childSubscription: { unsubscribe(): void } | null = null;
  private childRef: unknown = null;
  private lastSync: SyncPosition | null = null;
  private readonly interaction: VisitorInteraction | null;
  private readonly interactionListeners = new Set<
    (view: InteractionView | null) => void
  >();
  private interactionView: InteractionView | null = null;
  /** The start page's item. A visitor session holds it until it ends. */
  private held: RuntimeItem | null = null;
  /** The linked page that replaces the start page on the stage. */
  private linked: { page: InteractionPage; items: RuntimeItem[] } | null = null;
  private lastPageEvidenceMs = -Infinity;

  constructor(private readonly options: ControllerOptions) {
    this.clock = options.clock;
    this.reports = options.reports;
    this.diagnostics =
      options.diagnostics ?? new PlaybackDiagnostics({ clock: options.clock });
    const reporter: EngineReporter = {
      evidence: (kind, itemId, zoneId) =>
        this.linked
          ? this.pageEvidence(kind)
          : this.reports.evidence(this.activation, kind, itemId, zoneId),
      // The host recovers the root presentation. A linked page that fails is
      // not its fault, and the visitor gets a message instead.
      playbackError: (itemId, message) =>
        this.linked
          ? this.diagnostics.note("page-errors", {
              item: itemId ?? "",
              reason: message.slice(0, 120),
            })
          : this.reports.playbackError(this.activation, itemId, message),
      websiteRecovered: () => this.reports.websiteRecovered(),
    };
    this.player = createActor(playerMachine, {
      input: { clock: this.clock, reporter, memory: this.memory },
    });
    this.timeline = new SynchronizedTimeline(
      this.clock,
      reporter,
      (presentation, kind) => this.runShared(presentation, kind),
      (position) => {
        this.lastSync = position;
        for (const listener of this.syncListeners) listener(position);
      },
      () => ++this.generation,
    );
    this.projectionTimers = new TimerGroup(this.clock);
    this.expiryTimers = new TimerGroup(this.clock);
    this.interaction = options.interaction
      ? this.createInteraction(options.interaction.sessionId)
      : null;
    this.player.subscribe(() => this.onPlayerSnapshot());
    this.player.start();
  }

  /** Apply a host presentation message; reports accepted or rejected. */
  present(message: PresentationMessage): void {
    const activation = message.activation ?? null;
    const source = message.presentation;
    let projector: Projector | null = null;
    let projected: RuntimePresentation;
    try {
      projector = createProjector(message.projection, this.expiredPublications);
      if (presentationNeedsProjection(source) && !projector) {
        throw new Error("widget or layout projection is unavailable");
      }
      // Project before accepting: an activation the runtime cannot render is
      // rejected, never shown partially.
      projected = projector
        ? projector.project(source, this.clock.wallNow())
        : source;
    } catch (error) {
      this.reports.presentationResult({
        activation,
        outcome: "rejected",
        code: "runtime_error",
        message: String((error as Error)?.message ?? error).slice(0, 240),
      });
      return;
    }

    // The host waits for the end of a session before an ordinary change, so
    // what arrives during one replaces it.
    this.interaction?.end("replaced");
    this.activation = activation;
    // Accepted before anything plays, so no evidence for this activation can
    // reach the host ahead of its acceptance.
    this.reports.presentationResult({ activation, outcome: "accepted" });
    this.projectionTimers.cancelAll();
    this.timeline.stop();
    this.projected =
      projector && projected.state === "playing"
        ? { projector, message, key: JSON.stringify(projected) }
        : null;
    this.items = projected.state === "playing" ? projected.items : [];
    this.start(projected, message);
    // Re-render on the reference player's selection cadence.
    if (this.projected) {
      this.projectionTimers.every(PROJECTION_INTERVAL_MS, () => this.refresh());
    }
    // The occurrence this one replaces can still be on screen, so an expiry it
    // carries is kept.
    this.watchExpiry();
  }

  /** Project again; only a changed projection restarts playback. */
  private refresh(expired = false): void {
    if (this.interaction?.active) {
      // The content of a session changes only when it is no longer valid. The
      // end of the session projects the start page again.
      if (!this.sessionContentValid(expired)) {
        this.interaction.end("content_ended");
      }
      if (expired) this.releaseExpired();
      return;
    }
    const current = this.projected;
    let next: RuntimePresentation | null = null;
    if (current) {
      delete current.attract;
      next = current.projector.project(
        current.message.presentation,
        this.clock.wallNow(),
      );
      const key = JSON.stringify(next);
      if (key === current.key) {
        next = null;
      } else {
        current.key = key;
        this.items = next.state === "playing" ? next.items : [];
      }
    }
    if (current && next) {
      this.timeline.stop();
      this.start(next, current.message);
    }
    if (expired) this.releaseExpired();
  }

  private releaseExpired(): void {
    // In the same task, so the expired content is never painted again while
    // its replacement prepares.
    const items = this.linked?.items ?? this.items;
    const keys = new Set(items.map(contentKey));
    for (const listener of this.expiryListeners) listener(keys);
  }

  private sessionContentValid(expired: boolean): boolean {
    const projector = this.projected?.projector;
    if (!projector) return true;
    const now = this.clock.wallNow();
    const shown = this.linked?.items ?? (this.held ? [this.held] : []);
    let current: RuntimeItem[] | null;
    if (this.linked) {
      current = projector.page(this.linked.page, now);
    } else {
      const root = projector.project(this.projected!.message.presentation, now);
      current =
        root.state === "playing"
          ? root.items.filter((item) => item.id === this.held?.id)
          : null;
    }
    if (!current || current.length === 0) return shown.length === 0;
    if (expired) {
      const keys = new Set(current.map(contentKey));
      return shown.every((item) => keys.has(contentKey(item)));
    }
    // An item without media, such as a text Widget, is known only by its ID.
    const ids = new Set(itemIds(current));
    if (!itemIds(shown).every((id) => ids.has(id))) return false;
    const media = mediaOf(current);
    return [...mediaOf(shown)].every((uri) => media.has(uri));
  }

  /**
   * Wake at the next expiry. A long wait is split, so a wall clock that is
   * corrected in the meantime is noticed.
   */
  private watchExpiry(): void {
    this.expiryTimers.cancelAll();
    const now = this.clock.wallNow();
    const own = this.projected?.projector.nextExpiry(now) ?? null;
    if (own !== null) this.expiries.add(own);
    if (this.expiries.size === 0) return;
    const wait = Math.max(0, Math.min(...this.expiries) - now);
    this.expiryTimers.after(Math.min(wait, PROJECTION_INTERVAL_MS), () => {
      const at = this.clock.wallNow();
      const due = [...this.expiries].filter((expiry) => expiry <= at);
      for (const expiry of due) this.expiries.delete(expiry);
      if (due.length > 0) this.refresh(true);
      this.watchExpiry();
    });
  }

  /**
   * Data on screen has expired. The listener releases what does not match the
   * keys of the current content at once, without keeping it as a fallback.
   */
  onExpired(listener: (current: ReadonlySet<string>) => void): () => void {
    this.expiryListeners.add(listener);
    return () => this.expiryListeners.delete(listener);
  }

  retry(): void {
    if (this.interaction?.active) {
      // The end of a session mounts the start page again, which is the retry.
      this.interaction.end("command");
      return;
    }
    this.player.send({ type: "RETRY" });
  }

  skip(): void {
    this.interaction?.end("command");
    this.player.send({ type: "SKIP" });
  }

  /** Events from item surfaces. */
  surface(event: SurfaceEvent): void {
    this.player.send(event);
  }

  /** The stage finished the transition to an occurrence. */
  settled(mount: number): void {
    this.interaction?.settled(mount);
  }

  /** Visitor input from the view. */
  interact(input: InteractionInput): boolean {
    return this.interaction?.input(input) ?? false;
  }

  /** An answer of a Widget that is mounted for an occurrence. */
  widgetMessage(
    mount: number,
    controlId: string,
    message: WidgetMessage,
  ): void {
    this.interaction?.widgetMessage(mount, controlId, message);
  }

  /** What a Widget on the page that is being mounted continues with. */
  widgetView(controlId: string): unknown {
    return this.interaction?.widgetView(controlId);
  }

  onInteraction(listener: (view: InteractionView | null) => void): () => void {
    this.interactionListeners.add(listener);
    listener(this.interactionView);
    return () => this.interactionListeners.delete(listener);
  }

  /** The language of the start page's region, for text the Runtime draws. */
  get locale(): string {
    return this.projected?.projector.locale ?? "en-US";
  }

  /**
   * A Tilecast status surface has painted. Status surfaces produce no item
   * evidence of their own, so this is the evidence that the screen is showing
   * what it was told to.
   */
  statusPainted(key: number): void {
    if (
      (this.view.mode === "status" || this.view.mode === "sleep") &&
      this.view.key === key
    ) {
      this.reports.evidence(this.activation, "surface-shown", null);
    }
  }

  /**
   * A presentation provider that the view started stopped without being
   * asked to. The host has already recovered the screen; this reports the
   * failure for the current activation.
   */
  reportProviderFailure(message: string): void {
    this.reports.playbackError(this.activation, null, message.slice(0, 240));
  }

  subscribe(listener: (state: RuntimeViewState) => void): () => void {
    this.listeners.add(listener);
    listener(this.view);
    return () => this.listeners.delete(listener);
  }

  onSyncPosition(
    listener: (position: SyncPosition | null) => void,
  ): () => void {
    this.syncListeners.add(listener);
    listener(this.lastSync);
    return () => this.syncListeners.delete(listener);
  }

  get state(): RuntimeViewState {
    return this.view;
  }

  /** Engine state for diagnostics and the conformance probe. */
  describe(): Record<string, unknown> {
    const snapshot = this.player.getSnapshot();
    const child = snapshot.children[PRESENTATION_ACTOR_ID] as
      | { getSnapshot(): { value: unknown; context: Record<string, unknown> } }
      | undefined;
    const childSnapshot = child?.getSnapshot();
    return {
      player: snapshot.value,
      presentation: childSnapshot?.value ?? null,
      index: childSnapshot?.context["index"] ?? null,
      synchronized: this.timeline.active,
      activation: this.activation,
      ...(this.interaction?.active
        ? { interaction: this.interaction.describe() }
        : {}),
    };
  }

  stop(): void {
    this.projectionTimers.cancelAll();
    this.expiryTimers.cancelAll();
    this.interaction?.stop();
    this.timeline.stop();
    // Stopping the parent does not run the presentation's exit actions;
    // let it cancel its own deadlines and heartbeats first.
    this.player.getSnapshot().children[PRESENTATION_ACTOR_ID]?.send({
      type: "STOP",
    });
    this.player.stop();
  }

  private start(
    presentation: RuntimePresentation,
    message: PresentationMessage,
  ) {
    if (
      presentation.state === "playing" &&
      presentation.synchronized === true &&
      message.timing &&
      this.options.synchronizedPlayback
    ) {
      this.timeline.activate(presentation, message.timing);
      return;
    }
    if (presentation.state === "playing") {
      this.run({ ...presentation, generation: ++this.generation });
    } else {
      this.run(presentation);
    }
  }

  private run(
    presentation: RuntimePresentation | Playing,
    mode: PlayMode = {},
  ): void {
    this.presentKey += 1;
    this.diagnostics.count("presentation-actors");
    this.player.send({ type: "PRESENT", presentation, mode });
  }

  private createInteraction(sessionId: () => string): VisitorInteraction {
    return new VisitorInteraction({
      clock: this.clock,
      sessionId,
      targets: () =>
        this.projected?.projector.targets ?? { layoutIds: [], playlistIds: [] },
      hasRecord: (layoutId, recordId) =>
        this.projected?.projector.hasRecord(
          layoutId,
          recordId,
          this.clock.wallNow(),
        ) ?? false,
      startPage: (item) => {
        const root = this.projected?.message.presentation;
        const layout =
          root?.state === "playing"
            ? root.items.find((candidate) => candidate.id === item.id)?.layout
            : undefined;
        return {
          kind: "layout",
          layoutId: layout && "layoutId" in layout ? layout.layoutId : "",
        };
      },
      attract: () => this.attractPage(),
      show: (page) => this.showPage(page),
      started: () => {
        this.held = this.view.mode === "playing" ? this.view.stage!.item : null;
        this.player.send({ type: "HOLD" });
      },
      report: (report) =>
        this.reports.interactionSession?.({
          activation: this.activation,
          ...report,
        }),
      ended: (reason) => this.endInteraction(reason),
      changed: (view) => {
        this.interactionView = view;
        for (const listener of this.interactionListeners) listener(view);
      },
    });
  }

  private pageItems(page: InteractionPage): RuntimeItem[] | null {
    try {
      return this.projected?.projector.page(page, this.clock.wallNow()) ?? null;
    } catch (error) {
      this.diagnostics.note("page-errors", {
        item: page.kind,
        reason: String((error as Error)?.message ?? error).slice(0, 120),
      });
      return null;
    }
  }

  /**
   * The start page of the attract loop on screen. The projection is kept with
   * the root presentation, because the view asks for it at every change.
   */
  private attractPage() {
    const current = this.projected;
    const root = current?.message.presentation;
    const layoutId =
      root?.state === "playing" ? root.interaction?.startLayoutId : undefined;
    if (!current || !layoutId) return null;
    if (!current.attract) {
      const page = this.pageItems({ kind: "layout", layoutId })?.[0];
      current.attract = { layout: page ? layoutPayload(page) : null };
    }
    const { layout } = current.attract;
    return {
      layoutId,
      available: layout !== null,
      interaction: layout?.interaction,
    };
  }

  private showPage(page: InteractionPage | null): boolean {
    if (!page) {
      this.presentStartPage({ held: true });
      return true;
    }
    const items = this.pageItems(page);
    if (!items) return false;
    this.linked = { page, items };
    this.lastPageEvidenceMs = -Infinity;
    this.run(
      { state: "playing", items, generation: ++this.generation },
      { once: page.kind === "playlist" },
    );
    return true;
  }

  /**
   * Present the start page from the beginning: the item that the session held,
   * then the rest of its Playlist.
   */
  private presentStartPage(mode: PlayMode): void {
    this.linked = null;
    const current = this.projected;
    if (!current) return;
    const next = current.projector.project(
      current.message.presentation,
      this.clock.wallNow(),
    );
    current.key = JSON.stringify(next);
    this.items = next.state === "playing" ? next.items : [];
    if (next.state !== "playing") return this.run(next);
    const at = next.items.findIndex((item) => item.id === this.held?.id);
    if (at >= 0) this.held = next.items[at]!;
    const items =
      at > 0
        ? [...next.items.slice(at), ...next.items.slice(0, at)]
        : next.items;
    this.run({ ...next, items, generation: ++this.generation }, mode);
  }

  private endInteraction(reason: InteractionEndReason): void {
    // A new host presentation follows on its own.
    if (reason === "replaced") this.linked = null;
    else this.presentStartPage({});
    this.held = null;
  }

  /**
   * A linked page that plays proves that the renderer is healthy. The host
   * knows only the root presentation, so the report is for the item and the
   * zones that it waits for. Without this, a long visit is a playback stall.
   */
  private pageEvidence(kind: EvidenceKind): void {
    const held = this.held;
    if (!held || !PAGE_PROGRESS.has(kind)) return;
    const now = this.clock.monotonicNow();
    if (now - this.lastPageEvidenceMs < PAGE_EVIDENCE_INTERVAL_MS) return;
    this.lastPageEvidenceMs = now;
    this.reports.evidence(this.activation, ALIVE_KIND[held.kind], held.id);
    for (const zone of layoutPayload(held)?.zones ?? []) {
      this.reports.evidence(
        this.activation,
        "layout-zone-rendered",
        held.id,
        zone.id,
      );
    }
  }

  /**
   * What the shared timeline hands over. An activation replaces the running
   * presentation. A boundary is the same presentation reaching its next
   * occurrence, which the running actor takes itself; the player is replaced
   * only when it is not in a state that can.
   */
  private runShared(presentation: Playing, kind: PresentKind): void {
    if (kind === "boundary" && this.player.getSnapshot().matches("playing")) {
      this.diagnostics.count("occurrence-boundaries");
      this.player.send({ type: "OCCURRENCE", presentation });
      return;
    }
    this.run(presentation);
  }

  private onPlayerSnapshot(): void {
    const snapshot = this.player.getSnapshot();
    const child = snapshot.children[PRESENTATION_ACTOR_ID] as
      | Actor<typeof import("./presentation-machine").presentationMachine>
      | undefined;
    if (child !== this.childRef) {
      this.childSubscription?.unsubscribe();
      this.childSubscription = null;
      this.childRef = child ?? null;
      if (child) {
        this.childSubscription = child.subscribe(() => this.publishPlaying());
      }
    }
    const presentation = snapshot.context.presentation;
    if (!presentation) return;
    if (!snapshot.matches("playing")) this.interaction?.stageChanged(null);
    if (snapshot.matches("playing")) {
      this.publishPlaying();
    } else if (presentation.state === "sleep") {
      this.publish({ mode: "sleep", presentation, key: this.presentKey });
    } else {
      this.publish({ mode: "status", presentation, key: this.presentKey });
    }
  }

  private publishPlaying(): void {
    const child = this.childRef as {
      getSnapshot(): {
        value: unknown;
        context: { stage: StageEntry | null; nextMount: number };
      };
    } | null;
    const snapshot = child?.getSnapshot();
    const context = snapshot?.context;
    if (this.linked) this.watchPage(snapshot?.value);
    const stage = context?.stage ?? null;
    if (context) {
      this.memory.nextMount = Math.max(
        this.memory.nextMount,
        context.nextMount,
      );
    }
    if (stage) this.memory.lastItemId = stage.item.id;
    if (
      this.view.mode === "playing" &&
      this.view.key === this.presentKey &&
      this.view.stage === stage
    ) {
      return;
    }
    this.publish({ mode: "playing", stage, key: this.presentKey });
    this.interaction?.stageChanged(this.interactive() ? stage : null);
  }

  /** One visitor must not move the content of the other screens of a group. */
  private interactive(): boolean {
    const root = this.projected?.message.presentation;
    return root?.state === "playing" && root.synchronized !== true;
  }

  private watchPage(state: unknown): void {
    const { page } = this.linked!;
    if (
      state === "completed" ||
      (state === "failed" && page.kind === "layout")
    ) {
      const key = this.presentKey;
      // In its own task: this runs while the actor that ended still settles.
      this.clock.soon(() => {
        if (key !== this.presentKey) return;
        if (state === "completed") this.interaction?.playlistEnded();
        else this.interaction?.pageFailed();
      });
    }
  }

  private publish(state: RuntimeViewState): void {
    this.view = state;
    for (const listener of this.listeners) listener(state);
  }
}
