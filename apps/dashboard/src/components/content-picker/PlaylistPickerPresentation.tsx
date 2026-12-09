import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "../ui/alert";
import {
  useNativePresentation,
  usePresentationChrome,
} from "../../native-presentation/presentationContext";
import type { PresentationResultValue } from "../../native-presentation/presentationResults";
import {
  PlaylistPickerBody,
  usePlaylistPickerState,
  type PickerChoice,
} from "./PlaylistPickerBody";
import {
  playlistPickerInput,
  type PlaylistPickerInput,
} from "./playlistPickerSelection";

const CONFIRM = "confirm";

/** The id the main page reloads. A package playlist is its published revision. */
function selectionOf(
  choice: PickerChoice,
): PresentationResultValue<"playlist-selection"> {
  if (choice.kind === "layout") return { kind: "layout", id: choice.layout.id };
  if (choice.kind === "playlist") {
    return { kind: "playlist", id: choice.playlist.id };
  }
  return {
    kind: "playlist",
    id: choice.packagePlaylist.playlistId,
    published: true,
  };
}

/**
 * The playlist picker in a native sheet. It returns the selection to the
 * main page, which loads and applies it; it changes nothing itself.
 */
export function PlaylistPickerPresentation() {
  const { t } = useTranslation(["content", "common"]);
  const presentation = useNativePresentation();
  const parsed = playlistPickerInput.safeParse(presentation?.input ?? null);
  // Input is untrusted: the route also opens without one, from a link.
  if (presentation?.resultType !== "playlist-selection" || !parsed.success) {
    return <Unavailable message={t("picker.playlist.pickerUnavailable")} />;
  }
  return <Picker input={parsed.data} />;
}

function Unavailable({ message }: { message: string }) {
  return (
    <div className="p-4">
      <Alert variant="destructive">
        <AlertDescription>{message}</AlertDescription>
      </Alert>
    </div>
  );
}

function Picker({ input }: { input: PlaylistPickerInput }) {
  const { t } = useTranslation(["content", "common"]);
  const presentation = useNativePresentation();
  const [completing, setCompleting] = useState(false);
  const [failed, setFailed] = useState(false);
  const state = usePlaylistPickerState({
    open: true,
    kinds: input.kinds,
    selectedId: input.selectedId ?? "",
    includeManaged: input.includeManaged ?? false,
    managedOnly: input.managedOnly ?? false,
    takesPackagePlaylists: false,
  });
  const selected = state.selected;
  const complete = (choice: PickerChoice) => {
    if (!presentation || completing) return;
    setCompleting(true);
    setFailed(false);
    void presentation
      .complete("playlist-selection", selectionOf(choice))
      .then((accepted) => {
        // An accepted result ends the sheet. A refused one leaves it open,
        // so the person can try again or cancel.
        if (!accepted) {
          setCompleting(false);
          setFailed(true);
        }
      });
  };
  usePresentationChrome(
    {
      header: {
        title: input.title ?? state.copy.title,
        navigation: "cancel",
        navigationLabel: t("common:actions.cancel"),
        actions: [
          {
            id: CONFIRM,
            role: "primary",
            label: input.confirmLabel ?? t("picker.playlist.addPlaylist"),
            icon: "playlists",
            disabled: !selected,
            busy: completing,
          },
        ],
      },
      size: "full",
    },
    (actionId) => {
      if (actionId === CONFIRM && selected) complete(selected);
    },
  );
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4">
      {input.description && (
        <p className="text-sm text-muted-foreground">{input.description}</p>
      )}
      <PlaylistPickerBody
        state={state}
        confirming={completing}
        onConfirm={complete}
      />
      {failed && (
        <Alert variant="destructive">
          <AlertDescription>
            {t("picker.playlist.selectionNotReturned")}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
