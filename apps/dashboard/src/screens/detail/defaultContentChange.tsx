import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import type { PackagePlaylist } from "../../api/domains/playlists";
import type { PlaylistAssignment } from "../../api/types";
import type { PlaylistPickerChoice } from "../../components/content-picker/PlaylistPicker";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Spinner } from "../../components/ui/spinner";
import { toast } from "../../components/ui/toast";
import { screenKeys } from "../../data/screens";
import { defaultContent } from "./screenPlaybackModel";

export type DefaultContentChange =
  | { kind: "assign"; choice: PlaylistPickerChoice }
  | { kind: "assignPackage"; playlist: PackagePlaylist }
  | { kind: "assignPlaylist"; playlistId: string }
  | { kind: "remove" };

/** Writes one default-content change through the screen assignment routes. */
function commitDefaultChange(
  screenId: string,
  change: DefaultContentChange,
  csrfToken: string,
): Promise<PlaylistAssignment> {
  if (change.kind === "remove") {
    return api.unassignPlaylist(screenId, csrfToken);
  }
  if (change.kind === "assignPackage") {
    return api.assignPlaylist(screenId, change.playlist.playlistId, csrfToken);
  }
  if (change.kind === "assignPlaylist") {
    return api.assignPlaylist(screenId, change.playlistId, csrfToken);
  }
  if (change.choice.kind === "layout") {
    return api.assignLayout(screenId, change.choice.layout.id, csrfToken);
  }
  return api.assignPlaylist(screenId, change.choice.playlist.id, csrfToken);
}

/**
 * A screen's default content change. A screen whose default comes from a
 * Display Group changes every member screen, so the change waits for an
 * explicit scope confirmation; a standalone screen commits immediately.
 * Group membership decides, not whether a default exists.
 * The Screen page and guided setup both use this, so neither can assign to
 * more screens than the Owner confirmed.
 */
export function useDefaultContentChange({
  screenId,
  assignment,
  csrfToken,
  onAssigned,
  onFailed,
}: {
  screenId: string;
  assignment?: PlaylistAssignment;
  csrfToken: string;
  onAssigned?: (
    updated: PlaylistAssignment,
    change: DefaultContentChange,
  ) => void | Promise<void>;
  onFailed?: () => void;
}) {
  const { t } = useTranslation("screens");
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<DefaultContentChange | null>(null);
  const content = defaultContent(assignment);
  // The Server writes a default to every member of the screen's Display
  // Group, also when the screen has no default yet, so membership alone
  // decides the scope.
  const group = assignment?.groups?.[0];
  const groupDetail = useQuery({
    queryKey: ["screen-groups", group?.id ?? ""],
    queryFn: () => api.screenGroup(group?.id ?? ""),
    enabled: Boolean(group?.id),
  });
  const commit = useMutation({
    mutationFn: (change: DefaultContentChange) =>
      commitDefaultChange(screenId, change, csrfToken),
    // The previous default stays selected until an explicit retry succeeds.
    onError: () => {
      setPending(null);
      onFailed?.();
    },
    onSuccess: async (updated, change) => {
      toast.add({ title: t("playback.assignmentUpdated"), type: "success" });
      setPending(null);
      queryClient.setQueryData(screenKeys.assignment(screenId), updated);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: screenKeys.assignment(screenId),
        }),
        queryClient.invalidateQueries({ queryKey: screenKeys.list() }),
        // Expected now, Default, and Next stay coherent: the prefix covers
        // both the polling current-state key and specified-instant keys.
        queryClient.invalidateQueries({
          queryKey: [...screenKeys.detail(screenId), "playback-plan"],
        }),
      ]);
      await onAssigned?.(updated, change);
    },
  });
  const request = (change: DefaultContentChange) => {
    // Until the assignment loads, the scope is unknown.
    if (commit.isPending || !assignment) return;
    if (!group) {
      commit.mutate(change);
      return;
    }
    setPending(change);
  };
  return {
    content,
    group,
    memberCount: groupDetail.data?.membershipCount,
    pending,
    commit,
    request,
    cancel: () => {
      if (!commit.isPending) setPending(null);
    },
  };
}

export type DefaultContentChangeState = ReturnType<
  typeof useDefaultContentChange
>;

/** Confirms a default change that applies to a whole Display Group. */
export function AssignmentScopeDialog({
  change,
  screenName,
}: {
  change: DefaultContentChangeState;
  screenName: string;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const { pending, group, memberCount, commit } = change;
  return (
    <AlertDialog
      open={pending !== null && group != null}
      onOpenChange={(open) => {
        if (!open) change.cancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {pending?.kind === "remove"
              ? t("playback.removeGroupTitle", { name: group?.name })
              : t("playback.changeGroupTitle", { name: group?.name })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {typeof memberCount === "number"
              ? t("playback.changeGroupBody", {
                  count: memberCount,
                  screen: screenName,
                })
              : t("playback.changeGroupBodyUnknown", { screen: screenName })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={commit.isPending}>
            {t("common:actions.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            variant={pending?.kind === "remove" ? "destructive" : "default"}
            disabled={commit.isPending}
            onClick={(event) => {
              event.preventDefault();
              if (pending) commit.mutate(pending);
            }}
          >
            {commit.isPending && <Spinner aria-hidden="true" />}
            {pending?.kind === "remove"
              ? typeof memberCount === "number"
                ? t("playback.removeGroupConfirm", { count: memberCount })
                : t("playback.removeDefault")
              : typeof memberCount === "number"
                ? t("playback.changeGroupConfirm", { count: memberCount })
                : t("playback.changeDefault")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
