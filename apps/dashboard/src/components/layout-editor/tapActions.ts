import {
  interactionControlBounds,
  type InteractionAction,
  type InteractionPlacement,
} from "@tilecast/presentation-model";
import type { LayoutDocument, LayoutPlacement } from "../../api/types";

/** The actions that an author can choose. */
export type TapAction = Extract<
  InteractionAction,
  { action: "open_layout" | "open_playlist" | "back" | "home" }
>;

export type TapKind = "none" | TapAction["action"];

/** The choices for an item, in the order that Studio lists them. */
export const tapActionLabelKeys = {
  none: "tap.none",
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
  const owners = members.filter(tapActionOf);
  return owners.length > 1 ? "separate" : (owners[0] ?? members[0]);
}

/** A name for the control that the author can change. */
export function defaultTapLabel(item: LayoutPlacement, name: string): string {
  const text = item.primitive?.binding ? undefined : item.primitive?.text;
  return (text?.replace(/\s+/g, " ").trim() || name.trim())
    .slice(0, TAP_LABEL_LIMIT)
    .trim();
}

/** What the shared tap rules need to know about the placements of a page. */
export function tapPlacements(
  document: LayoutDocument,
  offers: (action: TapAction) => boolean = () => true,
): InteractionPlacement[] {
  return document.placements
    .filter((item) => !isGroup(item))
    .map((item) => {
      const action = tapActionOf(item);
      return {
        id: item.id,
        x: item.x,
        y: item.y,
        width: item.width,
        height: item.height,
        layer: item.layer,
        visible: item.visible,
        ...(item.groupId ? { groupId: item.groupId } : {}),
        interactive: Boolean(action && offers(action)),
      };
    });
}

export const hasTapActions = (document: LayoutDocument): boolean =>
  document.placements.some((item) => item.visible && tapActionOf(item));

/** True when the area is hard to hit with a finger on a Full HD screen. */
export function tapAreaIsSmall(document: LayoutDocument, id: string): boolean {
  const bounds = interactionControlBounds(tapPlacements(document), id);
  if (!bounds) return false;
  const { width, height } = document.canvas;
  const scale = 1080 / Math.min(width, height);
  return Math.min(bounds.width, bounds.height) * scale < COMFORTABLE_TAP_SIZE;
}

/** Back and Home do nothing on the start page, so it does not offer them. */
export const offeredOnPage = (action: TapAction, depth: number): boolean =>
  depth > 1 || (action.action !== "back" && action.action !== "home");

/** The page has its own control to leave it. */
export const hasWayBack = (document: LayoutDocument): boolean =>
  document.placements.some((item) => {
    const action = item.visible && tapActionOf(item);
    return action && !offeredOnPage(action, 1);
  });
