import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, Copy, Monitor, Package, Play } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";
import { api } from "../api/client";
import type { PackagePlaylist } from "../api/domains/playlists";
import { useAuth } from "../auth/AuthProvider";
import { hasCapability } from "../auth/capabilities";
import { useMyAccess } from "../content/mediaPermissions";
import { contentKeys } from "../data/content";
import { playlistQueries } from "../data/playlists";
import { apiErrorMessage } from "../i18n";
import { useOpenPlaylistPreview } from "./playlist-editor/playlistEditorModel";
import { Alert, AlertDescription } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button, buttonVariants } from "./ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "./ui/item";
import { Skeleton } from "./ui/skeleton";
import { toast } from "./ui/toast";

export function ManagedPresentation({
  presentation,
}: {
  presentation: PackagePlaylist;
}) {
  const { t } = useTranslation([
    "content",
    "playlists",
    "screens",
    "schedules",
  ]);
  const auth = useAuth();
  const preview = useOpenPlaylistPreview();
  const canAssign =
    hasCapability(auth.status, "screen.manage") &&
    hasCapability(auth.status, "screen.assign");
  const canSchedule =
    hasCapability(auth.status, "schedule.read") &&
    hasCapability(auth.status, "schedule.edit");
  const encodedId = encodeURIComponent(presentation.playlistId);
  const canEditWidgets = hasCapability(auth.status, "widget.edit");
  // The copy is a new library Widget, which the Server creates only for an
  // account with the whole library, as it does for any Widget duplicate.
  const access = useMyAccess(presentation.adopted && canEditWidgets);
  const canCopy =
    presentation.adopted &&
    canEditWidgets &&
    access.data?.content.libraryMode === "all";
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const copy = useMutation({
    mutationFn: () =>
      api.createEditableWidgetCopy(
        presentation.widgetId,
        auth.status?.csrfToken ?? "",
      ),
    onSuccess: (widget) => {
      void queryClient.invalidateQueries({ queryKey: contentKeys.assets });
      void navigate(`/widgets/${widget.id}`);
    },
    onError: (error) => {
      toast.add({
        title: t("picker.playlist.editableCopyFailed"),
        description: apiErrorMessage(error),
        type: "error",
      });
    },
  });
  return (
    <Item variant="outline" className="flex-wrap">
      <ItemMedia variant="icon">
        <Package aria-hidden="true" />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          {presentation.name}
          <Badge variant="secondary">{t("picker.playlist.managedBadge")}</Badge>
        </ItemTitle>
        <ItemDescription>
          {t("picker.playlist.packagePlaylistSource", {
            name: presentation.packageName,
          })}
        </ItemDescription>
        {presentation.adopted && (
          <ItemDescription className="line-clamp-none">
            {t("picker.playlist.adoptedDescription")}
          </ItemDescription>
        )}
      </ItemContent>
      <ItemActions className="flex-wrap">
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            preview({ id: presentation.playlistId, name: presentation.name })
          }
        >
          <Play aria-hidden="true" />
          {t("playlists:header.preview")}
        </Button>
        {canCopy && (
          <Button
            size="sm"
            variant="outline"
            disabled={copy.isPending}
            onClick={() => copy.mutate()}
          >
            <Copy aria-hidden="true" />
            {t("picker.playlist.editableCopy")}
          </Button>
        )}
        {canAssign && (
          <Link
            className={buttonVariants({ variant: "outline", size: "sm" })}
            to={`/screens/bulk?playlist=${encodedId}`}
          >
            <Monitor aria-hidden="true" />
            {t("screens:grid.assignContent")}
          </Link>
        )}
        {canSchedule && (
          <Link
            className={buttonVariants({ variant: "outline", size: "sm" })}
            to={`/schedules/new?playlist=${encodedId}`}
          >
            <CalendarPlus aria-hidden="true" />
            {t("schedules:page.create")}
          </Link>
        )}
      </ItemActions>
    </Item>
  );
}

export function ManagedPresentationLoading() {
  return <Skeleton className="h-20" />;
}

export function ManagedPresentationError({ retry }: { retry: () => void }) {
  const { t } = useTranslation(["content", "common"]);
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        {t("picker.playlist.packagePlaylistsLoadError")}
        <Button variant="outline" size="sm" onClick={retry}>
          {t("common:actions.retry")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** The package creates its presentation asynchronously on its first job. */
/**
 * Whether the installation still has a legacy managed presentation. Studio
 * offers the managed presentation actions only while one remains.
 */
export function useHasManagedPresentations(enabled = true): boolean {
  const query = useQuery({ ...playlistQueries.packages(), enabled });
  // After a failed load the action stays, so the picker can show the error
  // and its retry.
  return enabled && (query.isError || (query.data?.length ?? 0) > 0);
}

/** Whether one installed package still has a legacy managed presentation. */
export function useHasManagedPresentationOf(
  packageId: string,
  enabled = true,
): boolean {
  const auth = useAuth();
  const allowed = enabled && hasCapability(auth.status, "playlist.read");
  const query = useQuery({ ...playlistQueries.packages(), enabled: allowed });
  return (
    allowed && (query.data ?? []).some((item) => item.packageId === packageId)
  );
}

/**
 * The legacy managed presentation of one installed package. A version that
 * still requests managed-presentations.manage creates it on its first job,
 * so the section waits for it. After a feed took over the data, the section
 * stays while the presentation exists, for Create editable copy.
 */
export function InstalledManagedPresentation({
  packageId,
  requested,
}: {
  packageId: string;
  /** The installed version requests managed-presentations.manage. */
  requested: boolean;
}) {
  const { t } = useTranslation("content");
  const auth = useAuth();
  const allowed = hasCapability(auth.status, "playlist.read");
  const query = useQuery({
    ...playlistQueries.packages(),
    enabled: allowed,
    refetchInterval: (query) =>
      !requested ||
      query.state.data?.some((item) => item.packageId === packageId)
        ? false
        : 5000,
  });
  if (!allowed) return null;
  const presentation = query.data?.find((item) => item.packageId === packageId);
  if (!requested && !presentation) return null;
  return (
    <section className="grid gap-3">
      <div className="grid gap-1">
        <h2 className="text-lg font-semibold">
          {t("picker.playlist.managedTitle")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("picker.playlist.managedDescription")}
        </p>
      </div>
      {query.isError ? (
        <ManagedPresentationError retry={() => void query.refetch()} />
      ) : presentation ? (
        <ManagedPresentation presentation={presentation} />
      ) : query.isLoading ? (
        <ManagedPresentationLoading />
      ) : (
        <Alert>
          <AlertDescription>
            {t("picker.playlist.managedPending")}
          </AlertDescription>
        </Alert>
      )}
    </section>
  );
}
