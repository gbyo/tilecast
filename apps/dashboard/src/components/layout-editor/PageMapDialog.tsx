import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LayoutTemplate, ListVideo } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import type { LayoutMapPage } from "../../api/types";
import { useAuth } from "../../auth/AuthProvider";
import { layoutKeys, layoutQueries } from "../../data/layouts";
import { apiErrorMessage } from "../../i18n";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../ui/item";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toast";

const stateLabelKeys = {
  published: "pageMap.published",
  changed: "pageMap.changed",
  unpublished: "tap.notPublished",
  deleted: "pageMap.deleted",
} as const satisfies Record<LayoutMapPage["state"], string>;

/** Every page that visitors can reach from this Layout. */
export function PageMapDialog({
  layoutId,
  open,
  canPublish,
  onOpenChange,
  openEditor,
}: {
  layoutId: string;
  open: boolean;
  canPublish: boolean;
  onOpenChange: (open: boolean) => void;
  openEditor: (path: string) => void;
}) {
  const { t } = useTranslation(["layouts", "common"]);
  const csrf = useAuth().status?.csrfToken ?? "";
  const queryClient = useQueryClient();
  const map = useQuery({ ...layoutQueries.pageMap(layoutId), enabled: open });
  const pages = map.data?.pages ?? [];
  const linked = pages.slice(1);
  const names = new Map(pages.map((page) => [page.id, page.name]));
  // Publishing a changed page would also publish edits that its author may
  // not have finished, so this covers only the pages that never were.
  const unpublished = linked.filter(
    (page) => page.type === "layout" && page.state === "unpublished",
  );
  const publish = useMutation({
    mutationFn: async () => {
      let waiting = 0;
      for (const page of unpublished) {
        // One at a time: each publication refreshes the same screens.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        const { draftRevision, publishedRevision } = await api.layout(page.id);
        // Another author published it while the map was open, so its draft can
        // hold unfinished edits. The Server refuses the publication when the
        // draft changes after this check.
        if (publishedRevision) continue;
        const result = await api.publishLayout(page.id, draftRevision, csrf);
        const submission = "submission" in result ? result.submission : result;
        if ("status" in submission && submission.status !== "published")
          waiting++;
      }
      return waiting;
    },
    onSuccess: (waiting) =>
      toast.add({
        title: waiting
          ? t("editor.toastSubmitted")
          : t("pageMap.publishedToast"),
        type: "success",
      }),
    onError: (error) =>
      toast.add({
        title: t("editor.toastPublishFailed"),
        description: apiErrorMessage(error),
        type: "error",
      }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: layoutKeys.all }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent scrollable className="max-h-[85dvh] sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("pageMap.title")}</DialogTitle>
          <DialogDescription>{t("pageMap.description")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="grid content-start gap-3">
          {map.isPending && (
            <div
              role="status"
              aria-label={t("common:status.loading")}
              className="grid gap-2"
            >
              <Skeleton className="h-14" />
              <Skeleton className="h-14" />
            </div>
          )}
          {map.isError && (
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>{apiErrorMessage(map.error)}</span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void map.refetch()}
                >
                  {t("common:actions.retry")}
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {map.data?.exceeded && (
            <Alert variant="destructive">
              <AlertDescription>{t("pageMap.exceeded")}</AlertDescription>
            </Alert>
          )}
          {map.data && (
            <ItemGroup>
              {pages.map((page, index) => (
                <PageRow
                  key={`${page.type}:${page.id}`}
                  page={page}
                  start={index === 0}
                  names={names}
                  openEditor={openEditor}
                />
              ))}
            </ItemGroup>
          )}
        </DialogBody>
        {canPublish && unpublished.length > 0 && (
          <DialogFooter>
            <Button
              disabled={publish.isPending}
              onClick={() => publish.mutate()}
            >
              {publish.isPending
                ? t("pageMap.publishing")
                : t("pageMap.publish", { count: unpublished.length })}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PageRow({
  page,
  start,
  names,
  openEditor,
}: {
  page: LayoutMapPage;
  start: boolean;
  names: Map<string, string>;
  openEditor: (path: string) => void;
}) {
  const { t } = useTranslation("layouts");
  const Icon = page.type === "layout" ? LayoutTemplate : ListVideo;
  const name = page.name || t("pageMap.missing");
  const works = page.state === "published" || page.state === "changed";
  const links = [
    ...new Set(
      page.openedFrom.map((link) =>
        t("pageMap.openedFrom", {
          label: link.label,
          page: names.get(link.layoutId),
        }),
      ),
    ),
  ];
  return (
    <Item size="sm" className="px-0">
      <ItemMedia variant="icon">
        <Icon aria-hidden="true" />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none [overflow-wrap:anywhere]">
          {start || page.state === "deleted" ? (
            name
          ) : (
            <Button
              variant="link"
              className="h-auto justify-start border-0 p-0 text-start whitespace-normal underline underline-offset-4"
              onClick={() =>
                openEditor(
                  `/${page.type === "layout" ? "layouts" : "playlists"}/${page.id}`,
                )
              }
            >
              {name}
            </Button>
          )}
        </ItemTitle>
        {start && <ItemDescription>{t("pageMap.start")}</ItemDescription>}
        {page.recordDataSourceId && (
          <ItemDescription>{t("pageMap.details")}</ItemDescription>
        )}
        {links.map((link) => (
          <ItemDescription key={link}>{link}</ItemDescription>
        ))}
        {!start && !works && (
          <ItemDescription>{t("pageMap.noEffect")}</ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        <Badge variant={works ? "outline" : "secondary"}>
          {t(stateLabelKeys[page.state])}
        </Badge>
      </ItemActions>
    </Item>
  );
}
