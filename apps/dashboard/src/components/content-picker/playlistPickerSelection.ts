import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { layoutQueries } from "../../data/layouts";
import { playlistQueries } from "../../data/playlists";
import type { PresentationResultValue } from "../../native-presentation/presentationResults";
import type {
  PlaylistPickerChoice,
  PlaylistPickerKind,
} from "./PlaylistPickerBody";

/**
 * What the main page sends to the native playlist picker. Identifiers and
 * options only; the presentation validates it before use.
 */
export const playlistPickerInput = z
  .object({
    kinds: z
      .array(z.enum(["playlist", "layout"]))
      .min(1)
      .max(2),
    selectedId: z.string().max(128).optional(),
    includeManaged: z.boolean().optional(),
    managedOnly: z.boolean().optional(),
    title: z.string().min(1).max(200).optional(),
    description: z.string().max(1000).optional(),
    confirmLabel: z.string().min(1).max(200).optional(),
  })
  .strict();

export type PlaylistPickerInput = z.infer<typeof playlistPickerInput>;

/** The selection exists but this picker may not hand it over. */
export class SelectionUnavailableError extends Error {}

/**
 * Loads the selection a native picker returned, as the web picker would
 * have handed it over. The result is only an id: the Server decides whether
 * the playlist or Layout still exists and may still be chosen. Throws when it
 * cannot be chosen: SelectionUnavailableError, or the Server's error.
 */
export async function resolvePlaylistSelection(
  client: QueryClient,
  selection: PresentationResultValue<"playlist-selection">,
  options: { kinds: readonly PlaylistPickerKind[]; managedOnly: boolean },
): Promise<PlaylistPickerChoice> {
  if (!options.kinds.includes(selection.kind)) {
    throw new SelectionUnavailableError(
      "The selection is not a kind this picker offers.",
    );
  }
  if (selection.kind === "layout") {
    if (options.managedOnly) {
      throw new SelectionUnavailableError(
        "The selection is not a managed presentation.",
      );
    }
    // A Layout returned for selection is always reloaded: it may have been
    // unpublished while the picker was open.
    const layout = await client.fetchQuery({
      ...layoutQueries.detail(selection.id),
      staleTime: 0,
    });
    if (!layout.publishedRevision) {
      throw new SelectionUnavailableError("The Layout is no longer published.");
    }
    if (layout.draft.interaction?.record) {
      throw new SelectionUnavailableError("The Layout is a details page.");
    }
    return { kind: "layout", layout };
  }
  if (options.managedOnly && !selection.published) {
    throw new SelectionUnavailableError(
      "The selection is not a managed presentation.",
    );
  }
  const playlist = selection.published
    ? await client.fetchQuery(playlistQueries.published(selection.id))
    : await client.fetchQuery({
        ...playlistQueries.detail(selection.id),
        staleTime: 0,
      });
  return { kind: "playlist", playlist };
}
