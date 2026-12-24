/**
 * Playback session tracking for Activity Event Contract v2.
 *
 * Before v2 this player only reported terminal `content.completed` events with
 * no matching start, so the server had nothing to derive a proof-of-play
 * session from and the screen's playback was invisible in Studio. This tracker
 * mirrors the Android player: it opens a root presentation session, opens a
 * child session per item inside it, and closes each with the same stable
 * activity session ID and an explicit terminal reason.
 *
 * Durations are measured from the injected monotonic clock, so a wall-clock
 * correction cannot produce a negative or inflated interval.
 *
 * See docs/activity-event-contract.md.
 */

import type { ActivityEventInput } from "./event.js";

export type TerminalReason =
  | "expected_item_boundary"
  | "completed_duration"
  | "schedule_transition"
  | "manifest_replacement"
  | "direct_assignment_change"
  | "takeover"
  | "player_restart"
  | "process_exit"
  | "heartbeat_gap"
  | "renderer_failure"
  | "decoder_failure"
  | "manual_skip"
  | "empty_content"
  | "recovery_action"
  | "bounded_timeout"
  | "external_presentation"
  | "visitor_navigation"
  | "idle_timeout"
  | "session_limit"
  | "unknown";

export interface PresentationContext {
  /** Stable identity of what is on screen; a change starts a new root session. */
  key: string;
  presentationType: string;
  presentationId: string;
  presentationRevision?: string;
  trigger?: string;
  scheduleId?: string;
  takeoverId?: string;
  manifestVersion?: number;
}

export interface ContentContext {
  contentId: string;
  contentType: string;
  playlistItemId?: string;
  layoutPlacementId?: string;
  expectedDurationMs?: number;
}

/**
 * What a visitor session counted, from the latest Runtime report. It names tap
 * actions of published Layouts, never a position, a time, or a person.
 */
export interface VisitSummary {
  /** A linked page shows instead of the presented content. */
  away: boolean;
  pages: number;
  actions: readonly {
    layoutId: string;
    placementId: string;
    count: number;
  }[];
}

/** The Runtime's session report, without what only the host needs. */
export interface VisitReport extends VisitSummary {
  sessionId: string;
  /** Why the session ended. Absent while it is active. */
  ended?: string;
}

type Emit = (event: ActivityEventInput) => void;

interface OpenSession {
  id: string;
  startedMs: number;
}

/**
 * An expected duration is reported only when the item has a real one. Zero is
 * how stored data spells "no duration", and reporting it as an expectation
 * made every indefinite item look like a play that was cut short at zero.
 */
export function reportableDurationMs(
  value: number | null | undefined,
): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

function sameContent(open: ContentContext, next: ContentContext): boolean {
  return (
    open.contentId === next.contentId &&
    open.playlistItemId === next.playlistItemId &&
    open.layoutPlacementId === next.layoutPlacementId
  );
}

export class PlaybackSessionTracker {
  private root: (OpenSession & { context: PresentationContext }) | null = null;
  private child:
    | (OpenSession & {
        context: ContentContext;
        /** Set by `website-unverifiable` until the content is verified. */
        unverifiable?: boolean;
        verified?: boolean;
      })
    | null = null;
  private visit:
    (OpenSession & { sessionId: string; summary: VisitSummary }) | null = null;

  constructor(
    private readonly emit: Emit,
    private readonly now: () => number,
    private readonly uuid: () => string,
  ) {}

  /** The open root session ID, so a heartbeat can report what is playing. */
  get rootSessionId(): string | null {
    return this.root?.id ?? null;
  }

  /**
   * Opens a root session for what is now on screen. An unchanged presentation
   * is a no-op, so a re-evaluation that resolves to the same content does not
   * churn the session and break its measured duration.
   */
  startPresentation(
    context: PresentationContext,
    replacedReason: TerminalReason = "manifest_replacement",
  ): void {
    if (this.root?.context.key === context.key) {
      // The Runtime starts the content over, so the visitor session is over.
      this.finishVisit(replacedReason);
      return;
    }
    this.stopPresentation(replacedReason);
    const session: OpenSession & { context: PresentationContext } = {
      id: this.uuid(),
      startedMs: this.now(),
      context,
    };
    this.root = session;
    this.emit({
      eventType: "presentation.started",
      category: "manifest",
      result: "playing",
      activitySessionId: session.id,
      sessionType: "presentation",
      presentationType: context.presentationType,
      presentationId: context.presentationId,
      presentationRevision: context.presentationRevision,
      trigger: context.trigger,
      scheduleId: context.scheduleId,
      takeoverId: context.takeoverId,
      manifestVersion: context.manifestVersion,
    });
  }

  /** Closes the root session, and any child still open inside it. */
  stopPresentation(
    reason: TerminalReason,
    result: "completed" | "partial" | "failed" = "partial",
  ): void {
    const session = this.root;
    if (!session) {
      return;
    }
    // A child cannot outlive its parent; it ends for the same reason.
    this.finishVisit(reason);
    this.finishContent(result === "failed" ? "failed" : "partial", reason);
    this.root = null;
    this.emit({
      eventType:
        result === "failed" ? "presentation.failed" : "presentation.stopped",
      category: "manifest",
      severity: result === "failed" ? "error" : "info",
      result,
      activitySessionId: session.id,
      sessionType: "presentation",
      terminalReason: reason,
      durationMs: this.elapsedMs(session),
      presentationType: session.context.presentationType,
      presentationId: session.context.presentationId,
      presentationRevision: session.context.presentationRevision,
      trigger: session.context.trigger,
      scheduleId: session.context.scheduleId,
      takeoverId: session.context.takeoverId,
      manifestVersion: session.context.manifestVersion,
    });
  }

  /**
   * Records that the manifest version moved while the same presentation stayed
   * on screen. The root session is deliberately not restarted — nothing
   * changed for the viewer — but the version it reports should be current.
   */
  noteManifestVersion(manifestVersion: number | undefined): void {
    const root = this.root;
    if (!root || root.context.manifestVersion === manifestVersion) return;
    root.context.manifestVersion = manifestVersion;
    // The identity ends in the version (see presentationContextFor). Keeping
    // it current means a later re-evaluation of the same content is still
    // recognised as the same presentation instead of restarting the session.
    const base = root.context.key.slice(
      0,
      root.context.key.lastIndexOf(":") + 1,
    );
    root.context.key = `${base}${manifestVersion ?? ""}`;
  }

  /**
   * Opens a child session for the item now rendering, closing the previous one
   * at its expected boundary.
   *
   * A start for the item that is already open, with no boundary in between, is
   * the renderer remounting the same thing — a re-evaluation that resolved to
   * the same content — not a second play. Closing and reopening it would
   * record a zero-length play beside the real one, so it is ignored. A
   * single-item playlist looping is unaffected: the renderer reports the
   * item-transition first, which closes the session.
   */
  startContent(context: ContentContext): void {
    if (this.child && sameContent(this.child.context, context)) {
      return;
    }
    this.finishContent("completed", "expected_item_boundary");
    const session: OpenSession & { context: ContentContext } = {
      id: this.uuid(),
      startedMs: this.now(),
      context,
    };
    this.child = session;
    this.emit({
      eventType: "content.started",
      category: "playback",
      result: "playing",
      activitySessionId: session.id,
      parentActivitySessionId: this.root?.id,
      sessionType: this.sessionTypeFor(context),
      contentType: context.contentType,
      contentId: context.contentId,
      playlistItemId: context.playlistItemId,
      layoutPlacementId: context.layoutPlacementId,
      expectedDurationMs: reportableDurationMs(context.expectedDurationMs),
      presentationType: this.root?.context.presentationType,
      presentationId: this.root?.context.presentationId,
      trigger: this.root?.context.trigger,
      scheduleId: this.root?.context.scheduleId,
      takeoverId: this.root?.context.takeoverId,
      manifestVersion: this.root?.context.manifestVersion,
    });
  }

  /**
   * A visitor session started, counted something, or ended. A linked page is
   * not a play: while one shows, the content that the visitor left has no open
   * session, and the renderer starts it again when the visitor returns.
   */
  reportVisit(report: VisitReport): void {
    if (!this.root) return;
    if (this.visit?.sessionId !== report.sessionId) {
      this.finishVisit("unknown");
      this.visit = {
        id: this.uuid(),
        startedMs: this.now(),
        sessionId: report.sessionId,
        summary: report,
      };
    }
    this.visit.summary = report;
    if (report.away) this.finishContent("partial", "visitor_navigation");
    if (report.ended !== undefined)
      this.finishVisit(visitTerminalReason(report.ended));
  }

  /** Records the open visitor session. Does nothing when none is open. */
  finishVisit(reason: TerminalReason): void {
    const { visit, root } = this;
    if (!visit || !root) return;
    this.visit = null;
    this.emit({
      eventType: "interaction.completed",
      category: "playback",
      severity: "info",
      result: "completed",
      activitySessionId: visit.id,
      parentActivitySessionId: root.id,
      sessionType: "interaction",
      terminalReason: reason,
      durationMs: this.elapsedMs(visit),
      presentationType: root.context.presentationType,
      presentationId: root.context.presentationId,
      trigger: root.context.trigger,
      scheduleId: root.context.scheduleId,
      takeoverId: root.context.takeoverId,
      manifestVersion: root.context.manifestVersion,
      metadata: {
        pages: visit.summary.pages,
        actions: visit.summary.actions.map(
          ({ layoutId, placementId, count }) => ({
            layoutId,
            placementId,
            count,
          }),
        ),
      },
    });
  }

  /**
   * What the open content's renderer could prove. Once any load of it was
   * verified the session counts as verified; a session that only ever saw
   * unverifiable loads says so on its end event.
   */
  notePresentationEvidence(evidence: "verified" | "unverifiable"): void {
    const session = this.child;
    if (!session) return;
    if (evidence === "verified") {
      session.verified = true;
      session.unverifiable = false;
    } else if (!session.verified) {
      session.unverifiable = true;
    }
  }

  /** Closes the open child session. Does nothing when none is open. */
  finishContent(
    result: "completed" | "partial" | "failed" | "skipped",
    reason: TerminalReason,
    failure?: { code?: string; message?: string },
  ): void {
    const session = this.child;
    if (!session) {
      return;
    }
    this.child = null;
    this.emit({
      eventType:
        result === "failed"
          ? "content.failed"
          : result === "skipped"
            ? "content.skipped"
            : "content.completed",
      category: "playback",
      severity: result === "failed" ? "error" : "info",
      result: result === "partial" ? "partial" : result,
      activitySessionId: session.id,
      sessionType: this.sessionTypeFor(session.context),
      terminalReason: reason,
      durationMs: this.elapsedMs(session),
      contentType: session.context.contentType,
      contentId: session.context.contentId,
      playlistItemId: session.context.playlistItemId,
      layoutPlacementId: session.context.layoutPlacementId,
      expectedDurationMs: reportableDurationMs(
        session.context.expectedDurationMs,
      ),
      presentationType: this.root?.context.presentationType,
      presentationId: this.root?.context.presentationId,
      manifestVersion: this.root?.context.manifestVersion,
      failureCode: failure?.code,
      failureMessage: failure?.message,
      ...(session.unverifiable
        ? { metadata: { presentationEvidence: "unverifiable" } }
        : {}),
    });
  }

  /**
   * Closes everything still open because the process is going away. Callers
   * flush immediately afterwards; anything unsent is retried after restart, so
   * playback is not silently lost to a bounded-timeout guess on the server.
   */
  shutdown(reason: TerminalReason = "process_exit"): void {
    this.stopPresentation(reason);
  }

  /**
   * Whole milliseconds. The clock is monotonic, so it is fractional, and the
   * server refuses a batch that carries a non-integer duration.
   */
  private elapsedMs(session: OpenSession): number {
    return Math.max(0, Math.round(this.now() - session.startedMs));
  }

  private sessionTypeFor(context: ContentContext) {
    if (context.layoutPlacementId) return "layout_placement" as const;
    if (context.playlistItemId) return "playlist_item" as const;
    return "content" as const;
  }
}

/**
 * The player's mapping from what it presents to session boundaries. It is
 * exported so the cross-player parity test
 * (`packages/api-schema/activity/player-parity.json`) runs this exact code,
 * and Tilecast Edge's tracker must produce the same events for the same
 * scenario.
 */
export interface SessionSelection {
  source?: string | null;
  playlistId?: string | null;
  layoutId?: string | null;
  scheduleId?: string | null;
  takeoverId?: string | null;
}

export interface SessionItem {
  id: string;
  kind?: string;
  durationMs?: number | null;
}

/** The root session identity: a change starts a new root session. */
export function presentationContextFor(
  selection: SessionSelection | null,
  manifestVersion: number | undefined,
  firstItemId: string | undefined,
): PresentationContext {
  const presentationId =
    selection?.layoutId ?? selection?.playlistId ?? firstItemId ?? "";
  return {
    key: `${selection?.source ?? ""}:${presentationId}:${manifestVersion ?? ""}`,
    presentationType: selection?.layoutId ? "layout" : "playlist",
    presentationId,
    trigger: selection?.source ?? undefined,
    scheduleId: selection?.scheduleId ?? undefined,
    takeoverId: selection?.takeoverId ?? undefined,
    manifestVersion,
  };
}

/** Why the outgoing presentation is replaced, from what selected the new one. */
export function replacementReasonFor(
  selection: SessionSelection | null,
): TerminalReason {
  if (selection?.takeoverId) return "takeover";
  if (selection?.scheduleId) return "schedule_transition";
  if (selection?.source === "direct") return "direct_assignment_change";
  return "manifest_replacement";
}

/** The contract reason for the Runtime's reason that a visitor session ended. */
export function visitTerminalReason(reason: string): TerminalReason {
  switch (reason) {
    case "idle_timeout":
    case "session_limit":
      return reason;
    case "command":
      return "manual_skip";
    case "content_ended":
      return "expected_item_boundary";
    case "replaced":
      return "manifest_replacement";
    default:
      return "unknown";
  }
}

/** How a non-playing state ends the root session. */
export function stopForState(state: string): {
  reason: TerminalReason;
  result: "partial" | "failed";
} {
  return state === "safe-mode"
    ? { reason: "recovery_action", result: "failed" }
    : { reason: "schedule_transition", result: "partial" };
}

/** Describes the item now rendering, so its session carries its identity. */
export function contentContextFor(
  items: readonly SessionItem[],
  itemId: string,
): ContentContext {
  const item = items.find((candidate) => candidate.id === itemId);
  return {
    contentId: itemId,
    contentType: item?.kind ?? "media",
    playlistItemId: itemId,
    expectedDurationMs: reportableDurationMs(item?.durationMs),
  };
}

/** The session boundary a renderer progress signal marks, if any. */
export function applyRendererEvent(
  sessions: PlaybackSessionTracker,
  kind: string,
  itemId: string | null,
  items: readonly SessionItem[],
): void {
  if (kind === "item-started") {
    // An item the player is not presenting is not on screen. The renderer can
    // still report the start of a mount from a presentation that has since
    // been replaced; recording it would invent a play, with a content type the
    // player had to guess ("media"), for content nobody was shown.
    if (itemId && items.some((candidate) => candidate.id === itemId)) {
      sessions.startContent(contentContextFor(items, itemId));
    }
  } else if (kind === "widget-empty") {
    sessions.finishContent("skipped", "empty_content");
  } else if (kind === "item-transition") {
    sessions.finishContent("completed", "expected_item_boundary");
  } else if (kind === "website-loaded") {
    sessions.notePresentationEvidence("verified");
  } else if (kind === "website-unverifiable") {
    // A frame load alone: the content was attempted, not proven.
    sessions.notePresentationEvidence("unverifiable");
  }
}

/** A playback error ends the item and is also reported on its own. */
export function playbackFailureEvent(
  itemId: string | null,
  message: string,
  manifestVersion: number | undefined,
): ActivityEventInput {
  return {
    eventType: "renderer.failure",
    category: "playback",
    severity: "error",
    result: "failed",
    contentId: itemId ?? undefined,
    failureCode: "renderer_failure",
    failureMessage: message,
    manifestVersion,
  };
}
