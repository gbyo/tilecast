import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PlayerCompatibilityHelp,
  type CompatibilityProfile,
} from "../../guidance/PlayerCompatibilityHelp";
import { playlistQueries } from "../../data/playlists";
import { apiErrorMessage } from "../../i18n";
import type { PackagePlaylist } from "../../api/domains/playlists";
import {
  presentationPath,
  useNativePresentationResultsAvailable,
  useOpenNativePresentationForResult,
} from "../../native-presentation/openNativePresentation";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import {
  PlaylistPickerBody,
  usePlaylistPickerState,
  type PickerChoice,
  type PlaylistPickerChoice,
  type PlaylistPickerKind,
} from "./PlaylistPickerBody";
import {
  resolvePlaylistSelection,
  SelectionUnavailableError,
  type PlaylistPickerInput,
} from "./playlistPickerSelection";

export type { PlaylistPickerChoice, PlaylistPickerKind };

export type PlaylistPickerProps = {
  open: boolean;
  title?: string;
  description?: string;
  compatibilityProfile?: CompatibilityProfile;
  confirmLabel?: string;
  confirming?: boolean;
  confirmError?: string;
  /**
   * Also offer published Layouts. Schedules can target either, while a playlist zone
   * inside a Layout can only hold a playlist.
   */
  includeLayouts?: boolean;
  /** Narrow the picker to one kind when a caller has separate content tabs. */
  allowedKinds?: readonly PlaylistPickerKind[];
  /** Highlighted on open, so reopening the picker shows the current choice. */
  selectedId?: string;
  onConfirm: (choice: PlaylistPickerChoice) => void;
  /** Include managed presentations as ordinary playback references. */
  includeManaged?: boolean;
  /** Browse managed presentations only (for composition into a Playlist). */
  managedOnly?: boolean;
  /** Assignment callers may consume the package identity without loading the playlist. */
  onConfirmPackagePlaylist?: (playlist: PackagePlaylist) => void;
  onClose: () => void;
  onCloseComplete?: () => void;
};

/** web: the dialog. native: a native sheet shows the picker. resolving: the
 * sheet returned a selection that is loading. */
type Frame = "web" | "native" | "resolving";

/**
 * Browses the whole playlist library rather than a fixed shelf: search runs server-side
 * so entries past the first page are still reachable.
 *
 * In the iOS app, a caller that only needs the selection gets a native sheet
 * that returns it. A caller that keeps the picker open while it works
 * (confirming, confirmError), shows compatibility guidance, or takes package
 * identities directly keeps the web dialog, which is also the browser path.
 */
export function PlaylistPicker({
  open,
  title,
  description,
  compatibilityProfile,
  confirmLabel,
  confirming: callerConfirming,
  confirmError,
  includeLayouts = false,
  allowedKinds,
  selectedId = "",
  onConfirm,
  onConfirmPackagePlaylist,
  includeManaged = false,
  managedOnly = false,
  onClose,
  onCloseComplete,
}: PlaylistPickerProps) {
  const { t } = useTranslation(["content", "common"]);
  const kinds: readonly PlaylistPickerKind[] =
    allowedKinds ?? (includeLayouts ? ["playlist", "layout"] : ["playlist"]);
  const client = useQueryClient();
  const resultsAvailable = useNativePresentationResultsAvailable();
  const openForResult = useOpenNativePresentationForResult();
  const selectionOnly =
    callerConfirming === undefined &&
    confirmError === undefined &&
    !compatibilityProfile &&
    !onConfirmPackagePlaylist;
  const [frame, setFrame] = useState<Frame>("web");
  const [nativeEnded, setNativeEnded] = useState(false);
  const [resolvingPackage, setResolvingPackage] = useState(false);
  const [packageError, setPackageError] = useState("");
  const [wasOpen, setWasOpen] = useState(false);
  const resolvingRef = useRef(false);
  const confirming =
    Boolean(callerConfirming) || resolvingPackage || frame === "resolving";
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setPackageError("");
      setNativeEnded(false);
      setFrame(resultsAvailable && selectionOnly ? "native" : "web");
    }
  }
  const webOpen = open && frame === "web";
  const state = usePlaylistPickerState({
    open: webOpen,
    kinds,
    selectedId,
    includeManaged,
    managedOnly,
    takesPackagePlaylists: Boolean(onConfirmPackagePlaylist),
  });
  const heading = title ?? state.copy.title;
  // Focus opens on the search field through the dialog, not `autoFocus`, so
  // closing returns focus to whatever opened the picker.
  const searchRef = useRef<HTMLInputElement>(null);

  const input: PlaylistPickerInput = {
    kinds: [...kinds],
    ...(selectedId ? { selectedId } : {}),
    ...(includeManaged ? { includeManaged } : {}),
    ...(managedOnly ? { managedOnly } : {}),
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(confirmLabel ? { confirmLabel } : {}),
  };
  // What the next native session needs, read when it starts and when it
  // ends, so a re-render does not open a second sheet.
  const session = useRef({
    input,
    heading,
    client,
    openForResult,
    onConfirm,
    onClose,
    unavailable: t("picker.playlist.selectionUnavailable"),
  });
  useEffect(() => {
    session.current = {
      input,
      heading,
      client,
      openForResult,
      onConfirm,
      onClose,
      unavailable: t("picker.playlist.selectionUnavailable"),
    };
  });
  const nativeRequest = open && frame === "native";
  useEffect(() => {
    if (!nativeRequest) return;
    let current = true;
    const { input, heading, openForResult } = session.current;
    void openForResult({
      path: presentationPath("playlist-picker"),
      title: heading,
      size: "full",
      result: "playlist-selection",
      input,
      readOnly: true,
    }).then(async (outcome) => {
      if (!current) return;
      if (outcome.status === "unavailable") {
        setFrame("web");
        return;
      }
      if (outcome.status !== "completed") {
        setNativeEnded(true);
        session.current.onClose();
        return;
      }
      setFrame("resolving");
      try {
        const choice = await resolvePlaylistSelection(
          session.current.client,
          outcome.value,
          { kinds: input.kinds, managedOnly: input.managedOnly ?? false },
        );
        if (!current) return;
        setNativeEnded(true);
        session.current.onConfirm(choice);
      } catch (error) {
        if (!current) return;
        // The choice is gone or no longer offerable: say so in the picker
        // instead of applying nothing without a word.
        setPackageError(
          error instanceof SelectionUnavailableError
            ? session.current.unavailable
            : apiErrorMessage(error),
        );
        setFrame("web");
      }
    });
    return () => {
      current = false;
    };
  }, [nativeRequest]);

  // The web dialog reports its own close completion. A native sheet is
  // already gone when the caller closes the picker.
  useEffect(() => {
    if (!open && nativeEnded) {
      setNativeEnded(false);
      onCloseComplete?.();
    }
  }, [open, nativeEnded, onCloseComplete]);

  const confirm = (choice: PickerChoice) => {
    if (choice.kind === "package") {
      if (onConfirmPackagePlaylist) {
        onConfirmPackagePlaylist(choice.packagePlaylist);
      } else if (!resolvingRef.current) {
        resolvingRef.current = true;
        setResolvingPackage(true);
        setPackageError("");
        void client
          .fetchQuery(
            playlistQueries.published(choice.packagePlaylist.playlistId),
          )
          .then((playlist) => onConfirm({ kind: "playlist", playlist }))
          .catch((error: unknown) => setPackageError(apiErrorMessage(error)))
          .finally(() => {
            resolvingRef.current = false;
            setResolvingPackage(false);
          });
      }
    } else {
      onConfirm(choice);
    }
  };
  const selected = state.selected;

  return (
    <Dialog
      open={webOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !confirming) onClose();
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) onCloseComplete?.();
      }}
    >
      <DialogContent
        initialFocus={searchRef}
        showCloseButton={!confirming}
        className="flex max-h-[min(90dvh,45rem)] max-w-xl flex-col gap-3 overflow-hidden"
      >
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {compatibilityProfile && (
          <PlayerCompatibilityHelp
            profile={compatibilityProfile}
            hasUnsupportedWeb={
              selected?.kind === "playlist" &&
              (selected.playlist.items ?? []).some(
                (item) =>
                  item.widgetProvider === "website" ||
                  item.widgetProvider === "youtube",
              )
            }
          />
        )}
        <PlaylistPickerBody
          state={state}
          confirming={confirming}
          searchRef={searchRef}
          onConfirm={confirm}
        />
        {(confirmError || packageError) && (
          <Alert variant="destructive">
            <AlertDescription>{confirmError || packageError}</AlertDescription>
          </Alert>
        )}
        <DialogFooter className="border-t border-border pt-3">
          <Button variant="outline" disabled={confirming} onClick={onClose}>
            {t("common:actions.cancel")}
          </Button>
          <Button
            variant="default"
            disabled={!selected || confirming}
            aria-busy={confirming || undefined}
            onClick={() => selected && confirm(selected)}
          >
            {confirming
              ? t("common:status.loading")
              : (confirmLabel ?? t("picker.playlist.addPlaylist"))}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
