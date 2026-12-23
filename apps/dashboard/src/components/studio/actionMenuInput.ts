import { z } from "zod";
import type { StudioAction, StudioActionGroup } from "./ActionMenu";

const id = z.string().min(1).max(128);
const label = z.string().min(1).max(200);
const icon = z.string().min(1).max(64).optional();

const command = z
  .object({
    id,
    label,
    icon,
    disabled: z.boolean().optional(),
    role: z.enum(["default", "destructive"]).optional(),
  })
  .strict();

const submenu = z
  .object({
    id,
    label,
    icon,
    disabled: z.boolean().optional(),
    items: z.array(command).min(1).max(40),
  })
  .strict();

/**
 * What the main page sends to the native action menu: the commands as text
 * and identifiers. The commands themselves stay in the main page.
 */
export const actionMenuInput = z
  .object({
    /** The menu's name, for example "Actions for Lobby". */
    title: label,
    groups: z
      .array(
        z
          .object({
            actions: z
              .array(z.union([submenu, command]))
              .min(1)
              .max(40),
          })
          .strict(),
      )
      .min(1)
      .max(12),
  })
  .strict();

export type ActionMenuInput = z.infer<typeof actionMenuInput>;
export type ActionMenuCommand = z.infer<typeof command>;
export type ActionMenuEntry =
  ActionMenuInput["groups"][number]["actions"][number];

function describe(action: StudioAction): ActionMenuCommand {
  return {
    id: action.id,
    label: action.label,
    ...(action.icon ? { icon: action.icon } : {}),
    ...(action.disabled ? { disabled: true } : {}),
    ...(action.role ? { role: action.role } : {}),
  };
}

/** The menu without its handlers, for the native presentation. */
export function actionMenuInputOf(
  title: string,
  groups: StudioActionGroup[],
): ActionMenuInput {
  return {
    title,
    groups: groups.map((group) => ({
      actions: group.actions.map((entry) =>
        "items" in entry
          ? {
              id: entry.id,
              label: entry.label,
              ...(entry.icon ? { icon: entry.icon } : {}),
              ...(entry.disabled ? { disabled: true } : {}),
              items: entry.items.map(describe),
            }
          : describe(entry),
      ),
    })),
  };
}

/**
 * The command a native selection names in the menu as it is now, or null
 * when the menu no longer offers it enabled.
 */
export function chosenAction(
  groups: StudioActionGroup[],
  selection: { id: string; submenuId?: string },
): StudioAction | null {
  for (const group of groups) {
    for (const entry of group.actions) {
      if ("items" in entry) {
        if (entry.id !== selection.submenuId || entry.disabled) continue;
        const action = entry.items.find((item) => item.id === selection.id);
        if (action && !action.disabled) return action;
      } else if (
        selection.submenuId === undefined &&
        entry.id === selection.id &&
        !entry.disabled
      ) {
        return entry;
      }
    }
  }
  return null;
}
