import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";
import { api } from "@/api/client";
import { useAuth } from "@/auth/AuthProvider";
import { hasCapability } from "@/auth/capabilities";
import { useMyAccess, useMediaPermissions } from "@/content/mediaPermissions";
import { contentKeys, contentQueries } from "@/data/content";
import {
  CreateOrganizerDialog,
  ManageOrganizationDialog,
} from "@/pages/ContentPage";
import {
  RoleEditorDialog,
  type RoleEditorMode,
} from "@/settings/access/RoleEditorDialog";
import { useRoles } from "@/settings/access/roleNames";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { QuickPresentDialog } from "@/components/QuickPresentDialog";
import { PlaylistCreateDialog } from "@/components/playlist-editor/PlaylistCreateDialog";
import { apiErrorMessage } from "@/i18n";
import { AddCustomRepositoryDialog } from "@/plugins/AddCustomRepositoryDialog";
import { canManage } from "@/plugins/shared";
import { PackageReviewDialog } from "@/plugins/detail/PackageReviewDialog";
import { usePackageLifecycle } from "@/plugins/pluginCatalog";
import { DisplayGroupDialog } from "@/screens/groups/DisplayGroupDialog";
import { canManageGroups, groupPath } from "@/screens/groups/displayGroupModel";
import { GoogleFontDialog } from "@/settings/fonts/GoogleFontDialog";
import { UploadFontDialog } from "@/settings/fonts/UploadFontDialog";
import { screenQueries } from "@/data/screens";
import { releaseUpdateTab, type UpdateFamilyTab } from "@/playerPlatform";
import { DeployUpdateSheet } from "@/settings/player-updates/DeployUpdateSheet";
import { ReleaseSourceDialog } from "@/settings/player-updates/ReleaseSourceDialog";
import { ReleaseUploadDialog } from "@/settings/player-updates/ReleaseUploadDialog";
import { UpdateDeploymentBody } from "@/settings/UpdateDeploymentPresentation";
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
      onUploaded={() => Promise.resolve()}
    />
  ) : (
    <GoogleFontDialog
      embedded
      onClose={() => presentation?.close()}
      onAdded={() => presentation?.close()}
    />
  );
}

function Loading() {
  return (
    <div className="p-4">
      <Spinner />
    </div>
  );
}

function LoadError({ error }: { error: unknown }) {
  return (
    <div className="p-4">
      <Alert variant="destructive">
        <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
      </Alert>
    </div>
  );
}

export function MediaOrganizerCreatePresentation() {
  const { kind } = useParams();
  const auth = useAuth();
  const access = useMyAccess();
  const permissions = useMediaPermissions();
  const presentation = useNativePresentation();
  if (access.isPending) return <Loading />;
  if (access.isError) return <LoadError error={access.error} />;
  if (
    !(kind === "folder" && permissions.createFolders) &&
    !(kind === "collection" && permissions.createCollections) &&
    !(kind === "tag" && permissions.createTags)
  )
    return <Unavailable />;
  if (kind !== "folder" && kind !== "collection" && kind !== "tag") {
    return <Unavailable />;
  }
  return (
    <CreateOrganizerDialog
      embedded
      kind={kind}
      csrf={auth.status?.csrfToken ?? ""}
      onClose={() => presentation?.close()}
      onCreated={() => undefined}
    />
  );
}

export function MediaOrganizerManagePresentation() {
  const auth = useAuth();
  const access = useMyAccess();
  const permissions = useMediaPermissions();
  const presentation = useNativePresentation();
  const client = useQueryClient();
  const folders = useQuery({
    ...contentQueries.folders(),
    enabled: permissions.createFolders,
  });
  const collections = useQuery({
    ...contentQueries.collections(),
    enabled: permissions.createCollections,
  });
  const tags = useQuery({
    ...contentQueries.tags(),
    enabled: permissions.createTags,
  });
  if (access.isPending) return <Loading />;
  const error =
    access.error ?? folders.error ?? collections.error ?? tags.error;
  if (error) return <LoadError error={error} />;
  if (
    !permissions.createFolders &&
    !permissions.createCollections &&
    !permissions.createTags
  ) {
    return <Unavailable />;
  }
  if (
    (permissions.createFolders && !folders.data) ||
    (permissions.createCollections && !collections.data) ||
    (permissions.createTags && !tags.data)
  )
    return <Loading />;
  return (
    <ManageOrganizationDialog
      embedded
      open
      folders={permissions.createFolders ? (folders.data ?? []) : []}
      collections={
        permissions.createCollections ? (collections.data ?? []) : []
      }
      tags={permissions.createTags ? (tags.data ?? []) : []}
      csrf={auth.status?.csrfToken ?? ""}
      onClose={() => presentation?.close()}
      onChanged={() => {
        void client.invalidateQueries({ queryKey: contentKeys.folders });
        void client.invalidateQueries({ queryKey: contentKeys.collections });
        void client.invalidateQueries({ queryKey: contentKeys.tags });
      }}
    />
  );
}

export function RolePresentation() {
  const { mode, key } = useParams();
  const auth = useAuth();
  const presentation = useNativePresentation();
  const canManage = hasCapability(auth.status, "roles.manage");
  const canView = canManage || hasCapability(auth.status, "users.manage");
  const roles = useRoles(canView);
  const catalog = useQuery({
    queryKey: ["role-capabilities"],
    queryFn: api.capabilityCatalog,
    enabled: canView,
  });
  if (!canView || (mode !== "view" && !canManage)) return <Unavailable />;
  if (roles.error || catalog.error) {
    return <LoadError error={roles.error ?? catalog.error} />;
  }
  if (!roles.data || !catalog.data) return <Loading />;
  const role = roles.data.find((item) => item.key === key);
  let editor: RoleEditorMode;
  if (mode === "create" && (!key || role)) {
    editor = { kind: "create", from: role };
  } else if (mode === "edit" && role?.editable) {
    editor = { kind: "edit", role };
  } else if (mode === "view" && role) {
    editor = { kind: "view", role };
  } else {
    return <Unavailable />;
  }
  return (
    <RoleEditorDialog
      embedded
      mode={editor}
      catalog={catalog.data}
      roles={roles.data}
      csrf={auth.status?.csrfToken ?? ""}
      onClose={() => presentation?.close()}
      onSaved={() => presentation?.close()}
    />
  );
}

function validFamily(family: string | undefined): family is UpdateFamilyTab {
  return (
    family === "android" ||
    family === "linux" ||
    family === "edge" ||
    family === "windows"
  );
}

export function DeployPlayerUpdatePresentation() {
  const { family, releaseId, screenId } = useParams();
  const auth = useAuth();
  const presentation = useNativePresentation();
  const manageable = hasCapability(auth.status, "screen.manage");
  const enabled = manageable && (family === "all" || validFamily(family));
  const [deploymentId, setDeploymentId] = useState<string>();
  const releases = useQuery({
    queryKey: ["player-releases"],
    queryFn: api.playerReleases,
    enabled,
    refetchInterval: 10000,
  });
  const screens = useQuery({
    ...screenQueries.list(),
    enabled,
    refetchInterval: 10000,
  });
  const groups = useQuery({
    queryKey: ["screen-groups"],
    queryFn: () => api.screenGroups(),
    enabled,
  });
  if (!enabled) return <Unavailable />;
  const error = releases.error ?? screens.error ?? groups.error;
  if (error) return <LoadError error={error} />;
  if (!releases.data || !screens.data || !groups.data) return <Loading />;
  if (deploymentId) {
    return (
      <UpdateDeploymentBody
        deploymentId={deploymentId}
        screens={screens.data.items}
        manageable={manageable}
      />
    );
  }
  return (
    <DeployUpdateSheet
      embedded
      releases={releases.data.items.filter(
        (release) => family === "all" || releaseUpdateTab(release) === family,
      )}
      screens={screens.data.items}
      groups={groups.data.items}
      preselected={releaseId}
      initialScreenIds={screenId ? [screenId] : undefined}
      canPrepare={hasCapability(auth.status, "player.releases")}
      onClose={() => presentation?.close()}
      onCreated={setDeploymentId}
    />
  );
}

export function ReleaseSourcePresentation() {
  const auth = useAuth();
  const presentation = useNativePresentation();
  const close = useCallback(() => presentation?.close(), [presentation]);
  const owner = hasCapability(auth.status, "player.releases");
  const releases = useQuery({
    queryKey: ["player-releases"],
    queryFn: api.playerReleases,
    enabled: owner,
  });
  if (!owner) return <Unavailable />;
  if (releases.error) return <LoadError error={releases.error} />;
  if (!releases.data) return <Loading />;
  return (
    <ReleaseSourceDialog
      embedded
      github={releases.data.githubAuth}
      onClose={close}
    />
  );
}

export function ReleaseUploadPresentation() {
  const { family } = useParams();
  const auth = useAuth();
  const presentation = useNativePresentation();
  if (!hasCapability(auth.status, "player.releases") || !validFamily(family)) {
    return <Unavailable />;
  }
  return (
    <ReleaseUploadDialog
      embedded
      family={family}
      onClose={() => presentation?.close()}
      onImported={() =>
        presentation?.navigate(
          `/settings/player/updates?view=releases&platform=${family}`,
        )
      }
    />
  );
}

export function QuickPresentPresentation() {
  const { targetType, id } = useParams();
  const auth = useAuth();
  const presentation = useNativePresentation();
  const allowed = hasCapability(auth.status, "screen.assign");
  const valid = targetType === "screen" || targetType === "group";
  const target = useQuery({
    queryKey: ["quick-present-target", targetType, id],
    queryFn: async (): Promise<{ name: string }> =>
      targetType === "screen"
        ? api.screen(id ?? "")
        : api.screenGroup(id ?? ""),
    enabled: allowed && valid && Boolean(id),
  });
  if (!allowed || !valid || !id) return <Unavailable />;
  if (target.error) return <LoadError error={target.error} />;
  if (!target.data) return <Loading />;
  return (
    <QuickPresentDialog
      embedded
      open
      targetType={targetType}
      targetId={id}
      destinationName={target.data.name}
      csrfToken={auth.status?.csrfToken ?? ""}
      onClose={() => presentation?.close()}
    />
  );
}

export function PackageReviewPresentation() {
  const { mode, id } = useParams();
  const auth = useAuth();
  const presentation = useNativePresentation();
  const csrf = auth.status?.csrfToken ?? "";
  const allowed = canManage(auth.status);
  const valid = mode === "install" || mode === "update";
  const enabled = allowed && valid && Boolean(id) && Boolean(presentation);
  const packages = usePackageLifecycle(csrf);
  const installReview = useQuery({
    queryKey: [
      "native-package-review",
      presentation?.presentationId,
      id,
      "install",
    ],
    queryFn: () => api.resolveMarketplacePackage(id ?? "", csrf),
    enabled: enabled && mode === "install",
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const updateReview = useQuery({
    queryKey: [
      "native-package-review",
      presentation?.presentationId,
      id,
      "update",
    ],
    queryFn: () => api.checkPackageUpdate(id ?? "", csrf),
    enabled: enabled && mode === "update",
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const { t } = useTranslation("plugins");
  if (!allowed || !valid || !id) return <Unavailable />;
  const error = mode === "install" ? installReview.error : updateReview.error;
  if (error) return <LoadError error={error} />;
  if (mode === "update" && updateReview.data && !updateReview.data.available) {
    return (
      <div className="p-4">
        <Alert>
          <AlertDescription>
            {t("storeDetail.status.upToDate", {
              version: updateReview.data.installed.version,
            })}
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  const review =
    mode === "install" ? installReview.data : updateReview.data?.latest;
  if (!review) return <Loading />;
  if (review.packageId !== id) return <Unavailable />;
  const mutation = mode === "install" ? packages.install : packages.applyUpdate;
  return (
    <PackageReviewDialog
      embedded
      open
      onOpenChange={(open) => {
        if (!open) presentation?.close();
      }}
      review={review}
      installed={mode === "update" ? updateReview.data?.installed : undefined}
      adoption={mode === "update" ? updateReview.data?.adoption : undefined}
      updatePlane={mode === "install" ? "catalog" : undefined}
      canConfirm={allowed}
      confirming={mutation.isPending}
      error={mutation.error}
      onConfirm={(adoptLegacy) => {
        const onSuccess = () => presentation?.close();
        if (mode === "install") {
          packages.install.mutate(
            { packageId: id, digest: review.digest },
            { onSuccess },
          );
        } else {
          packages.applyUpdate.mutate(
            { packageId: id, digest: review.digest, adoptLegacy },
            { onSuccess },
          );
        }
      }}
    />
  );
}
