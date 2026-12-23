import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";
import type { Playlist } from "@/api/types";
import { useAuth } from "@/auth/AuthProvider";
import { hasCapability } from "@/auth/capabilities";
import { useConfirm } from "@/components/ConfirmDialog";
import {
  PlaylistDetailsDrawer,
  type PlaylistDetailsTab,
} from "@/components/playlist-editor/PlaylistDetailsDrawer";
import { PlaylistTouchPanel } from "@/components/playlist-editor/PlaylistTouchPanel";
import { PlaylistUsagePanel } from "@/components/playlist-editor/PlaylistUsagePanel";
import { usePlaylistDetailsDraft } from "@/components/playlist-editor/usePlaylistDetailsDraft";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { playlistQueries } from "@/data/playlists";
import { contentQueries } from "@/data/content";
import { apiErrorMessage } from "@/i18n";
import {
  useNativePresentation,
  usePresentationChrome,
} from "./presentationContext";

export function PlaylistDetailsPresentation() {
  const { id = "", tab } = useParams();
  const auth = useAuth();
  const { t } = useTranslation("navigation");
  const allowed = hasCapability(auth.status, "playlist.read");
  const playlist = useQuery({
    ...playlistQueries.detail(id),
    enabled: allowed && Boolean(id),
    refetchOnMount: "always",
  });
  if (!allowed || !id) {
    return (
      <div className="p-4">
        <Alert variant="destructive">
          <AlertDescription>{t("access.deniedDescription")}</AlertDescription>
        </Alert>
      </div>
    );
  }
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
    <PlaylistDetailsBody
      key={id}
      playlist={playlist.data}
      initialTab={
        tab === "source" || tab === "touch" || tab === "usage" ? tab : "general"
      }
      canManage={hasCapability(auth.status, "playlist.edit")}
      csrf={auth.status?.csrfToken ?? ""}
    />
  );
}

function PlaylistDetailsBody({
  playlist,
  initialTab,
  canManage,
  csrf,
}: {
  playlist: Playlist;
  initialTab: PlaylistDetailsTab;
  canManage: boolean;
  csrf: string;
}) {
  const { t } = useTranslation(["playlists", "common"]);
  const presentation = useNativePresentation();
  const { confirm, dialog } = useConfirm();
  const confirming = useRef(false);
  const [tab, setTab] = useState(initialTab);
  const tags = useQuery(contentQueries.tags());
  const draft = usePlaylistDetailsDraft({
    id: playlist.id,
    csrf,
    playlist,
  });
  const dirty = draft.metadataDirty || draft.tagRuleDirty;
  const busy =
    draft.save.isPending ||
    draft.saveTagRule.isPending ||
    draft.saveInteraction.isPending;

  const leave = async (path?: string) => {
    if (busy || confirming.current) return;
    if (dirty) {
      confirming.current = true;
      try {
        if (
          !(await confirm({
            title: t("editor.leaveTitle"),
            action: t("common:actions.discardChanges"),
            destructive: true,
          }))
        )
          return;
      } finally {
        confirming.current = false;
      }
    }
    if (path) presentation?.navigate(path);
    else presentation?.close();
  };

  // The native back action is relayed to React instead of dismissing the
  // sheet itself. This also protects drafts on older presentation hosts.
  usePresentationChrome(
    {
      header: {
        title: t("details.title"),
        subtitle: playlist.name,
        navigation: "back",
        navigationLabel: t("common:actions.close"),
      },
      size: "full",
      dismissible: !dirty && !busy,
    },
    (action) => {
      if (action === "back") void leave();
    },
  );

  return (
    <>
      <PlaylistDetailsDrawer
        embedded
        desktop={false}
        open
        tab={tab}
        canManage={canManage && !busy}
        sourceType={draft.sourceType}
        name={draft.name}
        description={draft.description}
        tagMatch={draft.tagMatch}
        tagIds={draft.tagIds}
        tagImageSeconds={draft.tagImageSeconds}
        tags={tags.data ?? []}
        touch={
          <PlaylistTouchPanel
            playlist={playlist}
            canManage={canManage && !busy}
            save={draft.saveInteraction}
            onNavigate={(path) => void leave(path)}
          />
        }
        usage={
          <PlaylistUsagePanel
            playlist={playlist}
            onNavigate={(path) => void leave(path)}
          />
        }
        metadataDirty={draft.metadataDirty}
        tagRuleDirty={draft.tagRuleDirty}
        metadataSaving={draft.save.isPending}
        tagRuleSaving={draft.saveTagRule.isPending}
        metadataError={
          draft.save.error ? apiErrorMessage(draft.save.error) : undefined
        }
        tagRuleError={
          draft.saveTagRule.error
            ? apiErrorMessage(draft.saveTagRule.error)
            : undefined
        }
        onTabChange={setTab}
        onClose={() => void leave()}
        onNameChange={(value) => {
          draft.setName(value);
          draft.setMetadataDirty(true);
        }}
        onDescriptionChange={(value) => {
          draft.setDescription(value);
          draft.setMetadataDirty(true);
        }}
        onSourceTypeChange={(value) => {
          draft.setSourceType(value);
          draft.setTagRuleDirty(true);
        }}
        onTagMatchChange={(value) => {
          draft.setTagMatch(value);
          draft.setTagRuleDirty(true);
        }}
        onTagToggle={(tagId) => {
          draft.setTagIds((current) =>
            current.includes(tagId)
              ? current.filter((id) => id !== tagId)
              : [...current, tagId],
          );
          draft.setTagRuleDirty(true);
        }}
        onTagImageSecondsChange={(value) => {
          draft.setTagImageSeconds(value);
          draft.setTagRuleDirty(true);
        }}
        onSaveMetadata={() => draft.save.mutate()}
        onSaveTagRule={() => draft.saveTagRule.mutate()}
      />
      {dialog}
    </>
  );
}
