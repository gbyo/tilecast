import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import type { Asset, WidgetProvider } from "../../api/types";
import { contentQueries } from "../../data/content";
import {
  CONTENT_SELECTION_MAX_IDS,
  type PresentationResultValue,
} from "../../native-presentation/presentationResults";
import { SelectionUnavailableError } from "./playlistPickerSelection";

const assetIds = z
  .array(z.string().min(1).max(128))
  .max(CONTENT_SELECTION_MAX_IDS);

/**
 * What the main page sends to the native content picker. Identifiers and
 * options only; the presentation validates it before use.
 */
export const contentPickerInput = z
  .object({
    mode: z.enum(["single", "multiple"]),
    allowedTypes: z
      .array(z.enum(["image", "video", "widget"]))
      .min(1)
      .max(3),
    allowedProviders: z.array(z.string().min(1).max(64)).max(32).optional(),
    selectedIds: assetIds.optional(),
    disabledItemIds: assetIds.optional(),
    title: z.string().min(1).max(200).optional(),
    description: z.string().max(1000).optional(),
    confirmLabel: z.string().min(1).max(200).optional(),
    /** Offer Create Widget; the main page runs it. */
    createWidget: z.boolean().optional(),
  })
  .strict();

export type ContentPickerInput = z.infer<typeof contentPickerInput>;

/**
 * Loads the assets a native picker returned, as the web picker would have
 * handed them over. The result is only ids: the Server decides whether each
 * asset still exists and may be read, and the picker's own rules decide
 * whether it may still be chosen. Throws when one cannot be chosen:
 * SelectionUnavailableError, or the Server's error.
 */
export async function resolveContentSelection(
  client: QueryClient,
  selection: Extract<
    PresentationResultValue<"content-selection">,
    { kind: "assets" }
  >,
  options: {
    mode: "single" | "multiple";
    allowedTypes: readonly Asset["type"][];
    allowedProviders?: readonly WidgetProvider[];
    disabledItemIds: readonly string[];
  },
): Promise<Asset[]> {
  const ids = [...new Set(selection.ids)];
  if (options.mode === "single" && ids.length !== 1) {
    throw new SelectionUnavailableError("A single picker returns one asset.");
  }
  const disabled = new Set(options.disabledItemIds);
  const providers = options.allowedProviders
    ? new Set<string>(options.allowedProviders)
    : undefined;
  // Always reloaded: an asset may have been deleted or changed while the
  // picker was open.
  const assets = await Promise.all(
    ids.map((id) =>
      client.fetchQuery({ ...contentQueries.asset(id), staleTime: 0 }),
    ),
  );
  for (const asset of assets) {
    const offerable =
      !disabled.has(asset.id) &&
      options.allowedTypes.includes(asset.type) &&
      asset.processingStatus === "ready" &&
      (asset.type !== "widget" ||
        !providers ||
        (asset.widget != null && providers.has(asset.widget.provider)));
    if (!offerable) {
      throw new SelectionUnavailableError(
        "An asset is not one this picker offers.",
      );
    }
  }
  return assets;
}
