import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import type { Playlist } from "../../api/types";
import { apiErrorMessage } from "../../i18n";
import { LayoutTarget } from "../layout-editor/TargetPicker";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { FieldGroup } from "../ui/field";
import type { usePlaylistDetailsDraft } from "./usePlaylistDetailsDraft";

/** The Layout that the first touch on this playlist opens. */
export function PlaylistTouchPanel({
  playlist,
  canManage,
  save,
  onNavigate,
}: {
  playlist: Playlist;
  canManage: boolean;
  /** Owned by the editor, which must not publish while it runs. */
  save: ReturnType<typeof usePlaylistDetailsDraft>["saveInteraction"];
  onNavigate?: (path: string) => void;
}) {
  const { t } = useTranslation("playlists");
  const navigate = useNavigate();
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
