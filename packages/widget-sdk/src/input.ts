/**
 * Visitor input for a Widget on an interactive Layout
 * (docs/adr/interactive-presentations.md).
 *
 * The host owns every pointer and key event. It finds out which Widget the
 * input is for and hands the Widget one of these messages, the same ones to a
 * bundled element and to a sandboxed frame. The Widget answers with an event
 * that its manifest declares. The placement decides what that event does.
 */

/** Points and distances are CSS pixels in the Widget's own box. */
export type WidgetInput =
  /** A finger is down: show which item it is on. Nothing is selected yet. */
  | { readonly type: "press"; readonly x: number; readonly y: number }
  /** The finger left without a tap, or the tap follows. */
  | { readonly type: "release" }
  | { readonly type: "tap"; readonly x: number; readonly y: number }
  /** `dx` and `dy` move the visible area over the content. */
  | {
      readonly type: "scroll";
      readonly x: number;
      readonly y: number;
      readonly dx: number;
      readonly dy: number;
    }
  | { readonly type: "focus"; readonly move: WidgetFocusMove }
  /** Select the focused item. */
  | { readonly type: "activate" };

export type WidgetFocusMove =
  "enter" | "up" | "down" | "left" | "right" | "exit";

/** What a visitor can do with this placement. */
export interface WidgetInteraction {
  /** The declared events that do something. A Widget offers no others. */
  readonly events: readonly string[];
  /**
   * What the Widget reported with `announceView` before the visitor opened
   * another page, when they come back to this one.
   */
  readonly view?: unknown;
}

export interface WidgetAction {
  readonly event: string;
  readonly recordId?: string;
}

export const WIDGET_ACTION_EVENT = "tilecast-widget-action";
export const WIDGET_VIEW_EVENT = "tilecast-widget-view";

export const WIDGET_EVENT_NAME = /^[a-z][a-z0-9_]{0,39}$/;
export const MAX_RECORD_ID_LENGTH = 200;
/** The most characters of JSON that a Widget can keep for a visitor. */
export const MAX_WIDGET_VIEW_LENGTH = 4_096;

const send = (element: EventTarget, name: string, detail: unknown) =>
  void element.dispatchEvent(
    new CustomEvent(name, { bubbles: true, composed: true, detail }),
  );

/** The visitor caused a declared event, for example selected a record. */
export function announceAction(
  element: EventTarget,
  event: string,
  recordId?: string,
): void {
  send(element, WIDGET_ACTION_EVENT, {
    event,
    ...(recordId === undefined ? {} : { recordId }),
  });
}

/**
 * How the Widget looks to this visitor, for example how far they scrolled.
 * The host keeps it in memory until the session ends.
 */
export function announceView(element: EventTarget, view: unknown): void {
  send(element, WIDGET_VIEW_EVENT, view);
}

/** An action in its bounded shape, or null. The detail can be hostile. */
export function parseWidgetAction(detail: unknown): WidgetAction | null {
  if (!detail || typeof detail !== "object") return null;
  const { event, recordId } = detail as Record<string, unknown>;
  if (typeof event !== "string" || !WIDGET_EVENT_NAME.test(event)) return null;
  if (recordId === undefined) return { event };
  return typeof recordId === "string" &&
    recordId.length > 0 &&
    recordId.length <= MAX_RECORD_ID_LENGTH
    ? { event, recordId }
    : null;
}

/** A plain copy of a reported view, or undefined when it cannot be kept. */
export function parseWidgetView(detail: unknown): unknown {
  try {
    const text = JSON.stringify(detail);
    return text && text.length <= MAX_WIDGET_VIEW_LENGTH
      ? (JSON.parse(text) as unknown)
      : undefined;
  } catch {
    return undefined;
  }
}
