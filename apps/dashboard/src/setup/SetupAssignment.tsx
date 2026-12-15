import { useRef } from "react";
import { useTranslation } from "react-i18next";
import type { PlaylistAssignment, Screen } from "../api/types";
import { AssignmentErrorAlert } from "../components/AssignmentErrorAlert";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import {
  useDefaultContentChange,
  type DefaultContentChange,
  type DefaultContentChangeState,
} from "../screens/detail/defaultContentChange";
import { saveSetupIntent } from "./setupIntent";
import type { SetupIntent } from "./setupJourney";

function intentFor(
  screenId: string,
  change: DefaultContentChange,
  updated: PlaylistAssignment,
  name: string,
): SetupIntent | undefined {
  const base = {
    screenId,
    source: "assignment" as const,
    manifestVersion: updated.manifestVersion,
    createdAt: new Date().toISOString(),
  };
  if (change.kind === "assignPlaylist")
    return {
      ...base,
      contentType: "playlist",
      contentId: change.playlistId,
      presentationType: "playlist",
      presentationId: change.playlistId,
      name,
    };
  if (change.kind === "assignPackage")
    return {
      ...base,
      contentType: "playlist",
      contentId: change.playlist.playlistId,
      presentationType: "playlist",
      presentationId: change.playlist.playlistId,
      name: change.playlist.name,
    };
  if (change.kind === "assign") {
    const item =
      change.choice.kind === "layout"
        ? change.choice.layout
        : change.choice.playlist;
    return {
      ...base,
      contentType: change.choice.kind,
      contentId: item.id,
      presentationType: change.choice.kind,
      presentationId: item.id,
      name: item.name,
    };
  }
  return undefined;
}

/**
 * Assigns default content to the setup screen through the Screen page's
 * own assignment path, and records what setup assigned so verification
 * compares the Player's report with it.
 */
export function useSetupAssignment({
  screen,
  assignment,
  csrfToken,
  onAssigned,
}: {
  screen: Screen;
  assignment?: PlaylistAssignment;
  csrfToken: string;
  onAssigned?: (intent: SetupIntent) => void;
}) {
  const name = useRef("");
  const change = useDefaultContentChange({
    screenId: screen.id,
    assignment,
    csrfToken,
    onAssigned: (updated, made) => {
      const intent = intentFor(screen.id, made, updated, name.current);
      if (!intent) return;
      saveSetupIntent(intent);
      onAssigned?.(intent);
    },
  });
  return {
    change,
    /** `label` names a playlist that is assigned by ID. */
    assign: (made: DefaultContentChange, label = "") => {
      name.current = label;
      change.request(made);
    },
  };
}

export type SetupAssignmentState = ReturnType<typeof useSetupAssignment>;

/**
 * The Display Group scope confirmation, shown in place instead of as a
 * second dialog, so a setup step never opens a dialog over a dialog.
 */
export function SetupScopeConfirmation({
  change,
  screenName,
}: {
  change: DefaultContentChangeState;
  screenName: string;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const { pending, group, memberCount, commit } = change;
  if (!pending || !group) return null;
  return (
    <Alert>
      <AlertTitle>
        {t("playback.changeGroupTitle", { name: group.name })}
      </AlertTitle>
      <AlertDescription className="grid gap-3">
        <p>
          {typeof memberCount === "number"
            ? t("playback.changeGroupBody", {
                count: memberCount,
                screen: screenName,
              })
            : t("playback.changeGroupBodyUnknown", { screen: screenName })}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={commit.isPending}
            onClick={() => commit.mutate(pending)}
          >
            {commit.isPending ? <Spinner aria-hidden="true" /> : null}
            {typeof memberCount === "number"
              ? t("playback.changeGroupConfirm", { count: memberCount })
              : t("playback.changeDefault")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={commit.isPending}
            onClick={change.cancel}
          >
            {t("common:actions.cancel")}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

export function SetupAssignmentError({
  change,
}: {
  change: DefaultContentChangeState;
}) {
  const { t } = useTranslation("screens");
  if (!change.commit.isError) return null;
  return (
    <AssignmentErrorAlert
      title={t("playback.assignError")}
      error={change.commit.error}
    />
  );
}
