import type { LayoutEntranceEffect, LayoutPlacement } from "../../api/types";

export function translatedOptions<const T extends string>(
  options: readonly { value: string; labelKey: T }[],
  t: (key: T) => string,
): { value: string; label: string }[] {
  return options.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }));
}

/** A second color that is easy to tell from the first one. */
export function secondColor(from: string): string {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})([\da-f]{2})?$/i.exec(
    from,
  );
  // A blend from nothing makes text on a picture easier to read.
  if (!match || match[4] === "00") return "#000000CC";
  const channels = match.slice(1, 4).map((hex) => parseInt(hex, 16));
  const light =
    0.299 * channels[0]! + 0.587 * channels[1]! + 0.114 * channels[2]! > 110;
  return `#${channels
    .map((value) =>
      Math.round(light ? value * 0.55 : value + (255 - value) * 0.35)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
    .toUpperCase()}`;
}

export const entranceLabelKeys = {
  fade: "effects.entranceFade",
  "slide-up": "effects.entranceSlideUp",
  "slide-down": "effects.entranceSlideDown",
  "slide-left": "effects.entranceSlideLeft",
  "slide-right": "effects.entranceSlideRight",
  zoom: "effects.entranceZoom",
  wipe: "effects.entranceWipe",
  words: "effects.entranceWords",
} as const satisfies Record<LayoutEntranceEffect, string>;

/** Playlists have transitions of their own, and a group has no picture. */
export const canEnter = (item: LayoutPlacement) =>
  item.type !== "playlistZone" && item.primitive?.kind !== "group";
