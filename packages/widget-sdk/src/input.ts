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
  | { readonly type: "activate" }
  /**
   * All the text that the visitor entered so far, after each change. `done`:
   * the keyboard closed.
   */
  | { readonly type: "text"; readonly value: string; readonly done: boolean };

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
  /**
   * The host has a keyboard for the language of the organization. Without it,
   * a Widget must not show a field that nobody can use.
   */
  readonly textInput?: boolean;
}

/** Opens the keyboard of the host for a field of the Widget. */
export interface WidgetTextRequest {
  /** What the field has now. */
  readonly value: string;
  /** What the text is for, for example "Search". */
  readonly label: string;
  /**
   * The middle of the field, in CSS pixels from the top of the Widget. The
   * keyboard opens on the other half of the screen.
   */
  readonly y: number;
}

export interface WidgetAction {
  readonly event: string;
  readonly recordId?: string;
}

export const WIDGET_ACTION_EVENT = "tilecast-widget-action";
export const WIDGET_VIEW_EVENT = "tilecast-widget-view";
export const WIDGET_TEXT_REQUEST_EVENT = "tilecast-widget-text-request";

export const WIDGET_EVENT_NAME = /^[a-z][a-z0-9_]{0,39}$/;
export const MAX_RECORD_ID_LENGTH = 200;
/** The most characters of text that a visitor can enter. */
export const MAX_WIDGET_TEXT_LENGTH = 60;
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

/** The visitor selected a text field. The host answers with `text` input. */
export function announceTextRequest(
  element: EventTarget,
  request: WidgetTextRequest,
): void {
  send(element, WIDGET_TEXT_REQUEST_EVENT, request);
}

/** A text request in its bounded shape, or null. The detail can be hostile. */
export function parseWidgetTextRequest(
  detail: unknown,
): WidgetTextRequest | null {
  if (!detail || typeof detail !== "object") return null;
  const { value, label, y } = detail as Record<string, unknown>;
  return typeof value === "string" &&
    typeof label === "string" &&
    typeof y === "number" &&
    Number.isFinite(y)
    ? {
        value: value.slice(0, MAX_WIDGET_TEXT_LENGTH),
        label: label.slice(0, MAX_WIDGET_TEXT_LENGTH),
        y,
      }
    : null;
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
