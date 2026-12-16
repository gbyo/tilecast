import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";
import { api } from "@/api/client";
import type { Playlist, PlaylistItemInput } from "@/api/types";
import { useAuth } from "@/auth/AuthProvider";
import { hasCapability } from "@/auth/capabilities";
import { PlaylistItemInspectorBody } from "@/components/playlist-editor/PlaylistItemInspector";
import {
  itemInput,
  mergeItemEdit,
  playlistTransition,
} from "@/components/playlist-editor/playlistEditorModel";
import { PlaylistRevisionsPanel } from "@/components/PlaylistRevisionsPanel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { playlistQueries } from "@/data/playlists";
import { apiErrorMessage } from "@/i18n";
import {
  useNativePresentation,
  usePresentationChrome,
} from "./presentationContext";

function Unavailable() {
  const { t } = useTranslation("navigation");
  return (
    <div className="p-4">
      <Alert variant="destructive">
        <AlertDescription>{t("access.deniedDescription")}</AlertDescription>
      </Alert>
    </div>
  );
}

export function PlaylistHistoryPresentation() {
  const { id = "" } = useParams();
  const auth = useAuth();
  if (!id || !hasCapability(auth.status, "playlist.read"))
    return <Unavailable />;
  return (
    <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <PlaylistRevisionsPanel
        playlistId={id}
        canRestore={hasCapability(auth.status, "playlist.publish")}
        embedded
        native
      />
    </div>
  );
}

export function PlaylistItemPresentation() {
  const { id = "", itemId = "" } = useParams();
  const auth = useAuth();
  const allowed = hasCapability(auth.status, "playlist.read");
  const playlist = useQuery({
    ...playlistQueries.detail(id),
    enabled: allowed && Boolean(id && itemId),
    refetchOnMount: "always",
  });
  if (!allowed || !id || !itemId) return <Unavailable />;
  if (playlist.error && (!playlist.data || !playlist.isFetchedAfterMount)) {
    return (
      <div className="p-4">
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(playlist.error)}</AlertDescription>
        </Alert>
      </div>
    );
  }
  if (!playlist.data || !playlist.isFetchedAfterMount) {
    return (
      <div className="p-4">
        <Spinner />
      </div>
    );
  }
  return (
    <PlaylistItemBody
      key={itemId}
      playlist={playlist.data}
      itemId={itemId}
      canManage={hasCapability(auth.status, "playlist.edit")}
      csrf={auth.status?.csrfToken ?? ""}
    />
  );
}

function PlaylistItemBody({
  playlist,
  itemId,
  canManage,
  csrf,
}: {
  playlist: Playlist;
  itemId: string;
  canManage: boolean;
  csrf: string;
}) {
  const { t } = useTranslation(["playlists", "common"]);
  const presentation = useNativePresentation();
  const client = useQueryClient();
  const items = playlist.items ?? [];
  const item = items.find((entry) => entry.id === itemId);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef<PlaylistItemInput | undefined>(undefined);
  const [queued, setQueued] = useState(false);
  const cache = (saved: Playlist) =>
    client.setQueryData(playlistQueries.detail(playlist.id).queryKey, saved);
  const update = useMutation({
    mutationFn: (input: PlaylistItemInput) =>
      api.updatePlaylistItem(playlist.id, itemId, input, csrf),
    onSuccess: cache,
  });
  const remove = useMutation({
    mutationFn: () => api.deletePlaylistItem(playlist.id, itemId, csrf),
    onSuccess: (saved) => {
      cache(saved);
      toast.add({ title: t("editor.toasts.itemRemoved"), type: "success" });
      presentation?.close();
    },
  });
  const busy = queued || update.isPending || remove.isPending;
  // A text field keeps its draft until it loses focus. While one has focus the
  // sheet cannot be swiped away, so the draft is never dropped unsaved.
  const body = useRef<HTMLDivElement>(null);
  const [typing, setTyping] = useState(false);
  const close = () => {
    if (!latest.current && !busy) presentation?.close();
  };
  usePresentationChrome(
    {
      header: {
        title: item?.assetName ?? t("editor.itemInspectorLabel"),
        navigation: "back",
        navigationLabel: t("common:actions.close"),
      },
      dismissible: !busy && !typing,
    },
    (action) => {
      if (action !== "back") return;
      // Back arrives over the bridge, not as a click on the page, so a focused
      // field has not saved its draft. Blurring it saves the draft first, and
      // the sheet then stays open while that save is in flight.
      const active = document.activeElement;
      if (active instanceof HTMLElement && body.current?.contains(active))
        active.blur();
      close();
    },
  );

  if (!item) return <Unavailable />;
  const editable = canManage && playlist.sourceType !== "tag";
  const change = (edited: PlaylistItemInput) => {
    if (!editable || item.dynamic || remove.isPending) return;
    const input = mergeItemEdit(itemInput(item), edited, latest.current);
    latest.current = input;
    setQueued(true);
    queue.current = queue.current.then(async () => {
      if (latest.current !== input) return;
      try {
        await update.mutateAsync(input);
      } catch {
        // The shared inspector displays the mutation error.
      } finally {
        if (latest.current === input) {
          latest.current = undefined;
          setQueued(false);
        }
      }
    });
  };
  return (
    <div
      ref={body}
      className="grid gap-5 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
      onFocus={(event) =>
        setTyping(
          event.target.matches(
            "input:not([type=checkbox]):not([type=radio]), textarea",
          ),
        )
      }
      onBlur={() => setTyping(false)}
    >
      <PlaylistItemInspectorBody
        item={item}
        index={items.indexOf(item)}
        canManage={editable && !remove.isPending}
        playlistTransition={playlistTransition(items)}
        saving={busy}
        error={
          update.error
            ? apiErrorMessage(update.error)
            : remove.error
              ? apiErrorMessage(remove.error)
              : undefined
        }
        onClose={close}
        onChange={change}
        onDelete={() => {
          if (!latest.current && !busy && editable && !item.dynamic)
            remove.mutate();
        }}
      />
      <Button variant="outline" disabled={busy} onClick={close}>
        {t("inspector.done")}
      </Button>
    </div>
  );
}
