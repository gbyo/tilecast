import {
  interactionControlBounds,
  type InteractionAction,
  type InteractionPlacement,
} from "@tilecast/presentation-model";
import type {
  Asset,
  ContentDefinitionCatalog,
  LayoutDocument,
  LayoutPlacement,
  LayoutWidgetAction,
  WidgetDefinition,
} from "../../api/types";

/** The actions that an author can choose. */
export type TapAction = Extract<
  InteractionAction,
  { action: "open_layout" | "open_playlist" | "back" | "home" }
>;

/** `widget`: the visitor uses the Widget itself. */
export type TapKind = "none" | "widget" | "open_record" | TapAction["action"];

/** The choices, in the order that Studio lists them. */
export const tapActionLabelKeys = {
  none: "tap.none",
  widget: "tap.useWidget",
  open_record: "tap.openRecord",
  open_layout: "tap.openLayout",
  open_playlist: "tap.openPlaylist",
  back: "tap.back",
  home: "tap.home",
} as const satisfies Record<TapKind, string>;

/** The Server accepts a label of 1 to 120 characters. */
export const TAP_LABEL_LIMIT = 120;
/** A finger needs about this much on a Full HD screen. */
const COMFORTABLE_TAP_SIZE = 48;

const isGroup = (item: LayoutPlacement) => item.primitive?.kind === "group";

/** The action of a placement, in the form that the shared rules take. */
export function tapActionOf(item?: LayoutPlacement): TapAction | undefined {
  const action = item?.interaction?.on.activate;
  if (action?.action === "back" || action?.action === "home")
    return { action: action.action };
  if (action?.action === "open_layout" && action.layoutId)
    return { action: "open_layout", layoutId: action.layoutId };
  if (action?.action === "open_playlist" && action.playlistId)
    return { action: "open_playlist", playlistId: action.playlistId };
  return undefined;
}

/** A visitor can tap the item, for its action or to use the Widget. */
export const isTapControl = (item?: LayoutPlacement): boolean =>
  Boolean(item?.widgetInput ?? tapActionOf(item));

export const tapKindOf = (item?: LayoutPlacement): TapKind =>
  item?.widgetInput ? "widget" : (tapActionOf(item)?.action ?? "none");

/** What the author chose for a tap or for an event of a Widget. */
export type TapChoice = { kind: TapKind; action?: LayoutWidgetAction };

export const tapChoiceOf = (item: LayoutPlacement): TapChoice => ({
  kind: tapKindOf(item),
  action: item.interaction?.on.activate,
});

export const isSameChoice = (a: TapChoice, b: TapChoice): boolean =>
  a.kind === b.kind &&
  a.action?.layoutId === b.action?.layoutId &&
  a.action?.playlistId === b.action?.playlistId;

export type WidgetInteraction = NonNullable<
  NonNullable<WidgetDefinition["component"]>["interaction"]
>;

/** What visitors can do in the Widget. Undefined when it only shows content. */
export const widgetInteractionOf = (
  definitions: ContentDefinitionCatalog | undefined,
  asset: Asset | undefined,
): WidgetInteraction | undefined =>
  definitions?.widgets.find(
    (definition) => definition.id === asset?.widget?.provider,
  )?.component?.interaction;

/** The source of the item that an event reports, from the Widget's settings. */
export function eventSourceOf(
  asset: Asset | undefined,
  event: NonNullable<WidgetInteraction["events"]>[number],
): string | undefined {
  const widget = asset?.widget;
  const settings = (widget?.authorConfiguration ??
    widget?.configuration ??
    {}) as Record<string, unknown>;
  const id = event.recordSource && settings[event.recordSource];
  return typeof id === "string" && id ? id : undefined;
}

/**
 * The placement that stores a tap action for the selected item. A group is
 * not on the screen itself: the Player applies the only action among its
 * members to all of them, so one member stores it. A group whose members
 * have actions of their own has no single answer.
 */
export function tapActionOwner(
  document: LayoutDocument,
  item: LayoutPlacement,
): LayoutPlacement | "separate" | undefined {
  if (!isGroup(item)) return item;
  const members = document.placements
    .filter((member) => member.groupId === item.id && !isGroup(member))
    .sort((a, b) => Number(b.visible) - Number(a.visible) || b.layer - a.layer);
  const owners = members.filter(isTapControl);
  return owners.length > 1 ? "separate" : (owners[0] ?? members[0]);
}

/** A name for the control that the author can change. */
export function defaultTapLabel(item: LayoutPlacement, name: string): string {
  const text = item.primitive?.binding ? undefined : item.primitive?.text;
  return (text?.replace(/\s+/g, " ").trim() || name.trim())
    .slice(0, TAP_LABEL_LIMIT)
    .trim();
}

const tapPlacements = (document: LayoutDocument): InteractionPlacement[] =>
  document.placements
    .filter((item) => !isGroup(item))
    .map((item) => ({
      id: item.id,
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      layer: item.layer,
      visible: item.visible,
      ...(item.groupId ? { groupId: item.groupId } : {}),
      interactive: isTapControl(item),
    }));

export const hasTapActions = (document: LayoutDocument): boolean =>
  document.placements.some((item) => item.visible && isTapControl(item));

/** True when the area is hard to hit with a finger on a Full HD screen. */
export function tapAreaIsSmall(document: LayoutDocument, id: string): boolean {
  const bounds = interactionControlBounds(tapPlacements(document), id);
  if (!bounds) return false;
  const { width, height } = document.canvas;
  const scale = 1080 / Math.min(width, height);
  return Math.min(bounds.width, bounds.height) * scale < COMFORTABLE_TAP_SIZE;
}
