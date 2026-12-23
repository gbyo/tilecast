import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { api } from "../../api/client";
import type { Playlist } from "../../api/types";
import { playlistKeys } from "../../data/playlists";
import { apiErrorMessage } from "../../i18n";
import { LayoutTarget } from "../layout-editor/TargetPicker";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { FieldGroup } from "../ui/field";

/** The Layout that the first touch on this playlist opens. */
export function PlaylistTouchPanel({
  playlist,
  canManage,
  csrf,
  onNavigate,
}: {
  playlist: Playlist;
  canManage: boolean;
  csrf: string;
  onNavigate?: (path: string) => void;
}) {
  const { t } = useTranslation("playlists");
  const client = useQueryClient();
  const navigate = useNavigate();
  const save = useMutation({
    mutationFn: (startLayoutId: string | null) =>
      api.setPlaylistInteraction(playlist.id, startLayoutId, csrf),
    onSuccess: (next) =>
      client.setQueryData(playlistKeys.detail(playlist.id), next),
  });
  return (
    <FieldGroup>
      <p className="text-sm text-muted-foreground">{t("details.touch.hint")}</p>
      <LayoutTarget
        label={t("details.touch.label")}
        disabled={!canManage || save.isPending}
        value={playlist.interaction?.startLayoutId}
        onChange={(id) => save.mutate(id)}
        open={onNavigate ?? ((path) => void navigate(path))}
      />
      {playlist.interaction && canManage && (
        <div>
          <Button
            type="button"
            variant="outline"
            disabled={save.isPending}
            onClick={() => save.mutate(null)}
          >
            {t("details.touch.remove")}
          </Button>
        </div>
      )}
      {save.error && (
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(save.error)}</AlertDescription>
        </Alert>
      )}
      <p className="text-sm text-muted-foreground">
        {t("details.touch.limits")}
      </p>
    </FieldGroup>
  );
}
