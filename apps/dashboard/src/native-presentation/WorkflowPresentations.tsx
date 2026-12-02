import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";
import { api } from "@/api/client";
import { useAuth } from "@/auth/AuthProvider";
import { hasCapability } from "@/auth/capabilities";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { PlaylistCreateDialog } from "@/components/playlist-editor/PlaylistCreateDialog";
import { apiErrorMessage } from "@/i18n";
import { AddCustomRepositoryDialog } from "@/plugins/AddCustomRepositoryDialog";
import { canManage } from "@/plugins/shared";
import { DisplayGroupDialog } from "@/screens/groups/DisplayGroupDialog";
import { canManageGroups, groupPath } from "@/screens/groups/displayGroupModel";
import { GoogleFontDialog } from "@/settings/fonts/GoogleFontDialog";
import { UploadFontDialog } from "@/settings/fonts/UploadFontDialog";
import { useNativePresentation } from "./presentationContext";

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

export function PlaylistCreatePresentation() {
  const auth = useAuth();
  const presentation = useNativePresentation();
  if (!hasCapability(auth.status, "playlist.edit")) return <Unavailable />;
  return (
    <PlaylistCreateDialog
      embedded
      open
      csrf={auth.status?.csrfToken ?? ""}
      onClose={() => presentation?.close()}
      onCreated={(id) =>
        presentation?.navigate(`/playlists/${encodeURIComponent(id)}`)
      }
    />
  );
}

export function DisplayGroupPresentation() {
  const { id } = useParams();
  const auth = useAuth();
  const presentation = useNativePresentation();
  const manageable = canManageGroups(auth.status);
  const group = useQuery({
    queryKey: ["screen-groups", id],
    queryFn: () => api.screenGroup(id!),
    enabled: manageable && Boolean(id),
  });
  if (!manageable) return <Unavailable />;
  if (id && group.isError) {
    return (
      <div className="p-4">
        <Alert variant="destructive">
          <AlertDescription>{apiErrorMessage(group.error)}</AlertDescription>
        </Alert>
      </div>
    );
  }
  if (id && !group.data) {
    return (
      <div className="p-4">
        <Spinner />
      </div>
    );
  }
  return (
    <DisplayGroupDialog
      embedded
      open
      group={group.data}
      onOpenChange={(open) => {
        if (!open) presentation?.close();
      }}
      onSaved={(saved) => {
        if (id) presentation?.close();
        else presentation?.navigate(groupPath(saved.id, "members"));
      }}
    />
  );
}

export function AddRepositoryPresentation() {
  const auth = useAuth();
  const presentation = useNativePresentation();
  if (!canManage(auth.status)) return <Unavailable />;
  return (
    <AddCustomRepositoryDialog
      embedded
      open
      csrfToken={auth.status?.csrfToken ?? ""}
      onClose={() => presentation?.close()}
    />
  );
}

export function FontPresentation({ upload = false }: { upload?: boolean }) {
  const auth = useAuth();
  const presentation = useNativePresentation();
  if (!hasCapability(auth.status, "settings.manage")) return <Unavailable />;
  return upload ? (
    <UploadFontDialog
      embedded
      onClose={() => presentation?.close()}
      onUploaded={async () => undefined}
    />
  ) : (
    <GoogleFontDialog
      embedded
      onClose={() => presentation?.close()}
      onAdded={() => presentation?.close()}
    />
  );
}
