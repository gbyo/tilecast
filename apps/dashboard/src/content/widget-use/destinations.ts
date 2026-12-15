import type { TFunction } from "i18next";
import type { Screen, ScreenGroup } from "@/api/types";

/** Where a Widget can go. */
export type Destination = {
  readonly type: "screen" | "group";
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  /** Lower-cased text the search matches, including a group's members. */
  readonly search: string;
};

export type DestinationGroup = {
  readonly value: "groups" | "screens";
  readonly label: string;
  readonly items: readonly Destination[];
};

/** Display Groups first, then the screens that belong to none. */
export function destinations(
  screens: readonly Screen[] | undefined,
  groups: readonly ScreenGroup[] | undefined,
  t: TFunction<["content", "schedules"]>,
): DestinationGroup[] {
  const grouped = new Set(
    (groups ?? []).flatMap((group) => group.screens.map(({ id }) => id)),
  );
  const all: DestinationGroup[] = [
    {
      value: "groups",
      label: t("schedules:targets.groups"),
      // A group without screens has nowhere to show anything.
      items: (groups ?? [])
        .filter((group) => group.screens.length > 0)
        .map((group) => ({
          type: "group",
          id: group.id,
          name: group.name,
          detail: t("schedules:targets.groupDetail", {
            count: group.membershipCount,
          }),
          search: [group.name, ...group.screens.map(({ name }) => name)]
            .join(" ")
            .toLowerCase(),
        })),
    },
    {
      value: "screens",
      label: t("schedules:targets.screens"),
      items: (screens ?? [])
        .filter((screen) => !grouped.has(screen.id))
        .map((screen) => ({
          type: "screen",
          id: screen.id,
          name: screen.name,
          detail: screen.location
            ? t("schedules:targets.screenDetail", { location: screen.location })
            : t("schedules:targets.kindScreen"),
          search: `${screen.name} ${screen.location}`.toLowerCase(),
        })),
    },
  ];
  return all.filter((group) => group.items.length > 0);
}
