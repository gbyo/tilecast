import type { Asset, LayoutPlacement } from "../../api/types";

const isWeb = (provider?: string) =>
  provider === "website" || provider === "youtube";

/**
 * Gives a layer the content of `next`. It keeps its place, its size and its
 * own settings. A name that the author chose stays too.
 */
export function swapContent(
  item: LayoutPlacement,
  next: LayoutPlacement,
  previousName: string | undefined,
  providers: { before?: string; after?: string } = {},
): void {
  if (item.interaction?.label === item.name && item.name === previousName)
    item.interaction.label = next.name.slice(0, 120);
  if (item.name === previousName) item.name = next.name;
  item.type = next.type;
  for (const key of [
    "assetId",
    "variantId",
    "widgetId",
    "playlistId",
  ] as const) {
    if (next[key]) item[key] = next[key];
    else delete item[key];
  }
  if (next.playback) item.playback = { ...next.playback, ...item.playback };
  // The crop was made for the picture that was here.
  delete item.playback?.crop;
  if (providers.before === providers.after) return;
  // These belong to the Widget that was here.
  delete item.widgetInput;
  delete item.record;
  delete item.overrides;
  // Visitors use a website or a video itself.
  if (isWeb(providers.after)) delete item.interaction;
}

/** The picker that has content of the same kind, when the layer shows any. */
export const swapPicker = (item: LayoutPlacement) =>
  item.type === "asset"
    ? "swapMedia"
    : item.type === "widget"
      ? "swapWidget"
      : item.type === "playlistZone"
        ? "swapPlaylist"
        : undefined;

export const providerOf = (asset?: Asset) => asset?.widget?.provider;
