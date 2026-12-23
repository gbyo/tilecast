/**
 * Pure rules for interactive presentations (docs/adr/interactive-presentations.md).
 *
 * The caller supplies monotonic time, session IDs and the pages that are
 * prepared on the Player. A session is a value: each rule returns a new one.
 */

export type InteractionAction =
  | { action: "open_layout"; layoutId: string }
  | { action: "open_playlist"; playlistId: string }
  | { action: "open_record"; layoutId: string }
  | { action: "open_form"; receiverId: string; formId: string }
  | { action: "back" }
  | { action: "home" };

export type InteractionPage =
  | { kind: "layout"; layoutId: string; recordId?: string }
  | { kind: "playlist"; playlistId: string }
  | { kind: "form"; receiverId: string; formId: string };

// ------------------------------------------------------------- hit target

export interface InteractionPlacement {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
  visible: boolean;
  groupId?: string;
  /** The placement has an action, or its Widget accepts input. */
  interactive: boolean;
}

/**
 * The placement that receives input at a point, or null. A display-only
 * placement never blocks the one below it. A member of a group stands for the
 * group's topmost interactive member. Array order breaks a tie between equal
 * layers, as it does when the Runtime draws them.
 */
export function resolveHitTarget(
  placements: readonly InteractionPlacement[],
  point: { x: number; y: number },
): string | null {
  const topFirst = placements
    .filter((placement) => placement.visible)
    .sort((a, b) => a.layer - b.layer)
    .reverse();
  for (const placement of topFirst) {
    if (
      point.x < placement.x ||
      point.y < placement.y ||
      point.x >= placement.x + placement.width ||
      point.y >= placement.y + placement.height
    )
      continue;
    if (placement.interactive) return placement.id;
    if (!placement.groupId) continue;
    const member = topFirst.find(
      (other) => other.interactive && other.groupId === placement.groupId,
    );
    if (member) return member.id;
  }
  return null;
}

/**
 * The area of an interactive placement's control. The only action in a group
 * applies to each member, so its control covers them all.
 */
export function interactionControlBounds(
  placements: readonly InteractionPlacement[],
  id: string,
): { x: number; y: number; width: number; height: number } | null {
  const visible = placements.filter((placement) => placement.visible);
  const control = visible.find((placement) => placement.id === id);
  if (!control) return null;
  const members = control.groupId
    ? visible.filter((placement) => placement.groupId === control.groupId)
    : [];
  const parts =
    members.filter((placement) => placement.interactive).length === 1
      ? members
      : [control];
  const x = Math.min(...parts.map((part) => part.x));
  const y = Math.min(...parts.map((part) => part.y));
  return {
    x,
    y,
    width: Math.max(...parts.map((part) => part.x + part.width)) - x,
    height: Math.max(...parts.map((part) => part.y + part.height)) - y,
  };
}

/** CSS pixels a pointer can move and still be a tap. */
export const TAP_MOVEMENT_LIMIT = 10;

export function isTap(movement: { dx: number; dy: number }): boolean {
  return Math.hypot(movement.dx, movement.dy) <= TAP_MOVEMENT_LIMIT;
}

// ----------------------------------------------------------------- limits

export interface InteractionLimits {
  idleSeconds: number;
  warningSeconds: number;
  maxSessionSeconds: number;
}

/** Time before the warning in which a visitor always sees the page alone. */
const MINIMUM_QUIET_SECONDS = 5;

export function resolveInteractionLimits(
  authored: Partial<Record<keyof InteractionLimits, number | null>> = {},
): InteractionLimits {
  const bounded = (
    value: number | null | undefined,
    fallback: number,
    minimum: number,
    maximum: number,
  ) =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.min(maximum, Math.max(minimum, value))
      : fallback;
  const idleSeconds = bounded(authored.idleSeconds, 60, 15, 600);
  return {
    idleSeconds,
    warningSeconds: Math.min(
      bounded(authored.warningSeconds, 10, 5, 30),
      idleSeconds - MINIMUM_QUIET_SECONDS,
    ),
    maxSessionSeconds: bounded(authored.maxSessionSeconds, 600, 60, 1_800),
  };
}

/** Where the Runtime draws Back and Home on a page without a way back. */
export const WAY_BACK_CORNERS = [
  "bottom_left",
  "bottom_right",
  "top_left",
  "top_right",
] as const;
export type WayBackCorner = (typeof WAY_BACK_CORNERS)[number];

/** The first corner that is set and known: the page's, then the start page's. */
export function resolveWayBackCorner(
  ...authored: readonly unknown[]
): WayBackCorner {
  const known = (value: unknown): value is WayBackCorner =>
    (WAY_BACK_CORNERS as readonly unknown[]).includes(value);
  return authored.find(known) ?? "bottom_left";
}

// ---------------------------------------------------------------- session

export const INTERACTION_HISTORY_LIMIT = 32;
/** Input stays ignored this long after a page transition ends. */
export const PAGE_SETTLE_MS = 300;

export interface InteractionSession {
  id: string;
  startedAtMs: number;
  lastInputAtMs: number;
  /** The first entry is the start page. The last entry is on screen. */
  history: readonly InteractionPage[];
  /** When actions are accepted again. Null while a page transition runs. */
  acceptsInputAtMs: number | null;
}

export type InteractionPhase =
  | { phase: "active" | "warning"; nextChangeAtMs: number }
  | { phase: "ended"; reason: "idle_timeout" | "session_limit" };

/** What the Player has prepared. An action cannot open anything else. */
export interface InteractionTargets {
  layoutIds: readonly string[];
  /** Details pages. Only `open_record` can open them. */
  recordLayoutIds?: readonly string[];
  playlistIds: readonly string[];
  forms?: readonly { receiverId: string; formId: string }[];
}

export type InteractionResult =
  | { result: "navigated"; session: InteractionSession }
  | {
      result: "ignored";
      reason:
        | "session_ended"
        | "page_transition"
        | "target_unavailable"
        | "record_missing"
        | "already_shown";
      session: InteractionSession;
    };

/**
 * `opening` starts a session whose start page is not on screen yet, because the
 * input came while an attract loop played.
 */
export function startInteraction(
  id: string,
  startPage: InteractionPage,
  nowMs: number,
  opening = false,
): InteractionSession {
  return {
    id,
    startedAtMs: nowMs,
    lastInputAtMs: nowMs,
    history: [startPage],
    acceptsInputAtMs: opening ? null : nowMs,
  };
}

export function currentInteractionPage(
  session: InteractionSession,
): InteractionPage {
  return session.history[session.history.length - 1]!;
}

/**
 * The idle time does not run while a visitor watches a Playlist that they
 * opened. The maximum length always applies.
 */
export function interactionPhase(
  session: InteractionSession,
  limits: InteractionLimits,
  nowMs: number,
): InteractionPhase {
  const endsAtMs = session.startedAtMs + limits.maxSessionSeconds * 1_000;
  if (nowMs >= endsAtMs) return { phase: "ended", reason: "session_limit" };
  const watching =
    session.history.length > 1 &&
    currentInteractionPage(session).kind === "playlist";
  if (watching) return { phase: "active", nextChangeAtMs: endsAtMs };
  const idleAtMs = session.lastInputAtMs + limits.idleSeconds * 1_000;
  if (nowMs >= idleAtMs) return { phase: "ended", reason: "idle_timeout" };
  const warnsAtMs = idleAtMs - limits.warningSeconds * 1_000;
  return nowMs < warnsAtMs
    ? { phase: "active", nextChangeAtMs: Math.min(warnsAtMs, endsAtMs) }
    : { phase: "warning", nextChangeAtMs: Math.min(idleAtMs, endsAtMs) };
}

/**
 * Any visitor input extends the idle time. Input after the end does not, so a
 * late timer cannot revive a session.
 */
export function recordInteractionInput(
  session: InteractionSession,
  limits: InteractionLimits,
  nowMs: number,
): InteractionSession {
  return interactionPhase(session, limits, nowMs).phase === "ended"
    ? session
    : { ...session, lastInputAtMs: Math.max(session.lastInputAtMs, nowMs) };
}

/** The page transition ended. Input is accepted after a short pause. */
export function settleInteractionPage(
  session: InteractionSession,
  nowMs: number,
): InteractionSession {
  return { ...session, acceptsInputAtMs: nowMs + PAGE_SETTLE_MS };
}

/** An opened Playlist ended. The idle time starts again on the page before. */
export function completeInteractionPlaylist(
  session: InteractionSession,
  nowMs: number,
): InteractionSession {
  if (
    session.history.length < 2 ||
    currentInteractionPage(session).kind !== "playlist"
  )
    return session;
  return {
    ...session,
    history: session.history.slice(0, -1),
    lastInputAtMs: nowMs,
    acceptsInputAtMs: null,
  };
}

/** Apply one visitor action. The Runtime then shows the last history entry. */
export function applyInteractionAction(
  session: InteractionSession,
  limits: InteractionLimits,
  targets: InteractionTargets,
  action: InteractionAction,
  nowMs: number,
  recordId?: string,
): InteractionResult {
  if (interactionPhase(session, limits, nowMs).phase === "ended")
    return { result: "ignored", reason: "session_ended", session };
  const touched = recordInteractionInput(session, limits, nowMs);
  const ignored = (
    reason: Extract<InteractionResult, { result: "ignored" }>["reason"],
  ): InteractionResult => ({ result: "ignored", reason, session: touched });
  if (session.acceptsInputAtMs === null || nowMs < session.acceptsInputAtMs)
    return ignored("page_transition");
  const show = (history: readonly InteractionPage[]): InteractionResult => ({
    result: "navigated",
    session: { ...touched, history, acceptsInputAtMs: null },
  });

  const { history } = session;
  if (action.action === "back" || action.action === "home") {
    if (history.length === 1) return ignored("already_shown");
    return show(
      action.action === "home" ? history.slice(0, 1) : history.slice(0, -1),
    );
  }

  const page = targetPage(action, targets, recordId);
  if (typeof page === "string") return ignored(page);
  if (samePage(page, currentInteractionPage(session)))
    return ignored("already_shown");
  // A link to the start page is Home, so an authored loop adds no history.
  if (samePage(page, history[0]!)) return show(history.slice(0, 1));
  const next = [...history, page];
  if (next.length > INTERACTION_HISTORY_LIMIT) next.splice(1, 1);
  return show(next);
}

function targetPage(
  action: Exclude<InteractionAction, { action: "back" | "home" }>,
  targets: InteractionTargets,
  recordId: string | undefined,
): InteractionPage | "target_unavailable" | "record_missing" {
  switch (action.action) {
    case "open_layout":
      return targets.layoutIds.includes(action.layoutId)
        ? { kind: "layout", layoutId: action.layoutId }
        : "target_unavailable";
    case "open_record":
      if (!targets.recordLayoutIds?.includes(action.layoutId))
        return "target_unavailable";
      return recordId
        ? { kind: "layout", layoutId: action.layoutId, recordId }
        : "record_missing";
    case "open_playlist":
      return targets.playlistIds.includes(action.playlistId)
        ? { kind: "playlist", playlistId: action.playlistId }
        : "target_unavailable";
    case "open_form":
      return targets.forms?.some(
        (form) =>
          form.receiverId === action.receiverId &&
          form.formId === action.formId,
      )
        ? {
            kind: "form",
            receiverId: action.receiverId,
            formId: action.formId,
          }
        : "target_unavailable";
  }
}

function samePage(a: InteractionPage, b: InteractionPage): boolean {
  if (a.kind === "layout" && b.kind === "layout")
    return a.layoutId === b.layoutId && a.recordId === b.recordId;
  if (a.kind === "playlist" && b.kind === "playlist")
    return a.playlistId === b.playlistId;
  return (
    a.kind === "form" &&
    b.kind === "form" &&
    a.receiverId === b.receiverId &&
    a.formId === b.formId
  );
}

// ------------------------------------------------------------ held change

/**
 * Whether an ordinary content change waits for a visitor. `urgent` is a
 * Takeover, Quick Present, AirPlay, disable, rest, an operator command, or the
 * end of the content's validity. A change that already waited for one session
 * does not wait for the next. Player Core has the same rule in Rust.
 */
export function interactionHoldsChange(input: {
  sessionActive: boolean;
  sessionElapsedMs: number;
  maxSessionSeconds: number;
  urgent: boolean;
  alreadyWaited: boolean;
}): boolean {
  const { maxSessionSeconds } = resolveInteractionLimits(input);
  return (
    input.sessionActive &&
    !input.urgent &&
    !input.alreadyWaited &&
    input.sessionElapsedMs < maxSessionSeconds * 1_000
  );
}
