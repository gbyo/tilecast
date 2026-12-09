import {
  CircleCheck,
  CircleDashed,
  CircleDot,
  ExternalLink,
  Send,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Playlist } from "../../api/types";
import { ActionMenuButton } from "../studio/ActionMenu";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { playlistDurationLabel } from "./playlistEditorModel";

export type PlaylistPublicationState =
  "published" | "unpublished-changes" | "draft";

export function playlistPublicationState(
  playlist: Playlist,
): PlaylistPublicationState {
  if (playlist.publishedRevision == null) return "draft";
  return playlist.hasUnpublishedChanges ? "unpublished-changes" : "published";
}

const publicationBadge = {
  published: {
    labelKey: "header.statusPublished",
    Icon: CircleCheck,
    variant: "secondary",
  },
  "unpublished-changes": {
    labelKey: "header.unpublished",
    Icon: CircleDot,
    variant: "outline",
  },
  draft: {
    labelKey: "header.statusDraft",
    Icon: CircleDashed,
    variant: "outline",
  },
} as const;

export function PlaylistEditorHeader({
  playlist,
  sourceType,
  canManage,
  canDelete,
  canSubmit,
  canPublish,
  publishPending,
  savingDraft,
  unsavedDetails,
  unsavedDetailsLabel,
  onResolveDetails,
  onPreview,
  onPublish,
  onOpenHistory,
  onOpenDetails,
  onDuplicate,
  onDelete,
}: {
  playlist: Playlist;
  sourceType: "static" | "tag";
  canManage: boolean;
  canDelete: boolean;
  canSubmit: boolean;
  canPublish: boolean;
  publishPending: boolean;
  savingDraft: boolean;
  unsavedDetails: boolean;
  unsavedDetailsLabel: string;
  onResolveDetails: () => void;
  onPreview: () => void;
  onPublish: () => void;
  onOpenHistory: () => void;
  onOpenDetails: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation("playlists");
  const state = playlistPublicationState(playlist);
  const badge = publicationBadge[state];
  const itemCount = playlist.items?.length ?? playlist.itemCount;

  return (
    <header className="flex flex-col items-start gap-x-4 gap-y-3 sm:flex-row sm:justify-between">
      <div className="grid w-full min-w-0 gap-1.5 sm:flex-1">
        <h1 className="text-2xl font-semibold tracking-tight break-words [overflow-wrap:anywhere]">
          {playlist.name}
        </h1>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          <Badge variant={badge.variant}>
            <badge.Icon aria-hidden="true" />
            {t(badge.labelKey)}
          </Badge>
          <span className="tabular-nums">
            {t("count.items", { count: itemCount })} ·{" "}
            {playlistDurationLabel(playlist.items, t)}
            {sourceType === "tag" && ` · ${t("header.sourceTag")}`}
          </span>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {savingDraft ? (
          <span
            role="status"
            className="flex items-center gap-1.5 text-sm text-muted-foreground"
          >
            <Spinner aria-hidden="true" />
            {t("inspector.saving")}
          </span>
        ) : unsavedDetails ? (
          <Button type="button" variant="secondary" onClick={onResolveDetails}>
            {unsavedDetailsLabel}
          </Button>
        ) : null}
        <Button type="button" variant="outline" onClick={onPreview}>
          <ExternalLink aria-hidden="true" />
          {t("header.preview")}
        </Button>
        {canSubmit && (
          <Button
            type="button"
            disabled={
              state === "published" ||
              publishPending ||
              savingDraft ||
              unsavedDetails
            }
            aria-busy={publishPending || undefined}
            onClick={onPublish}
          >
            {publishPending ? (
              <Spinner aria-hidden="true" />
            ) : (
              <Send aria-hidden="true" />
            )}
            {canPublish ? t("header.publish") : t("header.submitReview")}
          </Button>
        )}
        <ActionMenuButton
          label={t("header.moreActions")}
          actions={[
            {
              actions: [
                {
                  id: "details",
                  label: t("header.details"),
                  icon: "details",
                  onSelect: onOpenDetails,
                },
                {
                  id: "history",
                  label: t("header.history"),
                  icon: "history",
                  onSelect: onOpenHistory,
                },
              ],
            },
            {
              actions: canManage
                ? [
                    {
                      id: "duplicate",
                      label: t("header.menu.duplicate"),
                      icon: "duplicate",
                      onSelect: onDuplicate,
                    },
                    ...(canDelete
                      ? [
                          {
                            id: "delete",
                            label: t("header.menu.delete"),
                            icon: "delete",
                            role: "destructive" as const,
                            onSelect: onDelete,
                          },
                        ]
                      : []),
                  ]
                : [],
            },
          ]}
        />
      </div>
    </header>
  );
}
