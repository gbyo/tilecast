import { useInfiniteQuery } from "@tanstack/react-query";
import { useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { Asset, LayoutRevision, Playlist } from "../../api/types";
import { layoutQueries } from "../../data/layouts";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { cn } from "../../lib/utils";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { LayoutPreviewCanvas } from "./LayoutPreviewCanvas";
import { useLayoutPreviewData } from "./layoutPreviewData";

/**
 * Draws a version with its own content, which can be outside what the editor
 * has loaded. The editor's content stands in while that loads.
 */
function VersionThumbnail({
  revision,
  assets,
  playlists,
}: {
  revision: LayoutRevision;
  assets: Asset[];
  playlists: Playlist[];
}) {
  const { width, height } = revision.document.canvas;
  const preview = useLayoutPreviewData(revision.document);
  return (
    <span
      aria-hidden="true"
      className="flex h-14 w-24 shrink-0 items-center justify-center overflow-hidden rounded-sm border bg-muted"
    >
      <LayoutPreviewCanvas
        document={revision.document}
        data={preview.data ?? { assets, playlists, sources: {}, failures: 0 }}
        still
        style={{ width: Math.min(96, (56 * width) / height) }}
      />
    </span>
  );
}

function VersionPreview({ revision }: { revision: LayoutRevision }) {
  const { t } = useTranslation("layouts");
  const preview = useLayoutPreviewData(revision.document);
  const { width, height } = revision.document.canvas;
  const failed = preview.isError || Boolean(preview.data?.failures);
  return (
    <div className="grid min-w-0 content-start gap-3">
      <div className="grid h-[min(46dvh,26rem)] place-items-center overflow-hidden rounded-lg bg-muted [container-type:size]">
        {preview.isPending ? (
          <Spinner aria-label={t("editor.previewLoading")} />
        ) : (
          <LayoutPreviewCanvas
            document={revision.document}
            data={preview.data}
            muted
            style={{ width: `min(100cqw, calc(100cqh * ${width / height}))` }}
          />
        )}
      </div>
      {failed && (
        <Alert>
          <AlertDescription>{t("editor.historyMissing")}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

export function VersionHistoryDialog({
  open,
  layoutId,
  publishedRevisionId,
  assets,
  playlists,
  canRestore,
  restoring,
  finalFocus,
  onRestore,
  onClose,
}: {
  open: boolean;
  layoutId: string;
  publishedRevisionId?: string;
  assets: Asset[];
  playlists: Playlist[];
  canRestore: boolean;
  restoring: boolean;
  finalFocus: RefObject<HTMLElement | null>;
  onRestore: (revision: LayoutRevision) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["layouts", "common"]);
  const formatLocale = useFormatLocale();
  const history = useInfiniteQuery({
    ...layoutQueries.history(layoutId),
    enabled: open,
  });
  const [selectedId, setSelectedId] = useState<string>();
  const revisions = history.data?.pages.flatMap((page) => page.items) ?? [];
  const selected =
    revisions.find((revision) => revision.id === selectedId) ?? revisions[0];
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        finalFocus={finalFocus}
        className="max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-4xl"
      >
        <DialogHeader>
          <DialogTitle>{t("editor.historyTitle")}</DialogTitle>
          <DialogDescription>
            {t("editor.historyDescription")}
          </DialogDescription>
        </DialogHeader>
        {history.isPending ? (
          <div className="grid content-start gap-2" aria-busy="true">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        ) : history.isError && !revisions.length ? (
          <Alert variant="destructive">
            <AlertDescription>
              {apiErrorMessage(history.error)}
            </AlertDescription>
          </Alert>
        ) : !selected ? (
          <Empty className="border-0 py-6">
            <EmptyHeader>
              <EmptyTitle>{t("editor.historyEmpty")}</EmptyTitle>
              <EmptyDescription>
                {t("editor.historyEmptyDescription")}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="grid min-h-0 grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto md:grid-cols-[minmax(0,1fr)_19rem] md:overflow-hidden">
            <VersionPreview key={selected.id} revision={selected} />
            <div className="min-h-0 md:overflow-y-auto">
              <ul
                aria-label={t("editor.historyList")}
                className="grid gap-1 p-0.5"
              >
                {revisions.map((revision) => (
                  <li key={revision.id}>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-pressed={revision.id === selected.id}
                      className={cn(
                        "h-auto w-full justify-start gap-3 p-2 text-start whitespace-normal",
                        revision.id === selected.id && "bg-muted",
                      )}
                      onClick={() => setSelectedId(revision.id)}
                    >
                      <VersionThumbnail
                        revision={revision}
                        assets={assets}
                        playlists={playlists}
                      />
                      <span className="grid min-w-0 flex-1 gap-0.5 text-sm">
                        <span className="flex flex-wrap items-center gap-x-2 font-medium">
                          {t("editor.historyRevision", {
                            revision: revision.revision,
                          })}
                          {revision.id === publishedRevisionId && (
                            <Badge variant="secondary">
                              {t("editor.historyLive")}
                            </Badge>
                          )}
                        </span>
                        <span className="text-xs font-normal text-muted-foreground">
                          {new Date(revision.publishedAt).toLocaleString(
                            formatLocale,
                            { dateStyle: "medium", timeStyle: "short" },
                          )}
                        </span>
                        {revision.publishedByName && (
                          <span className="truncate text-xs font-normal text-muted-foreground">
                            {revision.publishedByName}
                          </span>
                        )}
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
              {history.hasNextPage && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="m-1"
                  disabled={history.isFetchingNextPage}
                  onClick={() => void history.fetchNextPage()}
                >
                  {t("editor.historyOlder")}
                </Button>
              )}
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("common:actions.close")}
          </Button>
          {selected && canRestore && (
            <Button disabled={restoring} onClick={() => onRestore(selected)}>
              {t("editor.historyRestore")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
