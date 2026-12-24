import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PlaylistItem } from "../api/types";
import { LayoutPreviewCanvas } from "../components/layout-editor/LayoutPreviewCanvas";
import { useLayoutPreviewData } from "../components/layout-editor/layoutPreviewData";
import { layoutQueries } from "../data/layouts";

/** A Playlist references a published Layout, not its optional draft thumbnail. */
export function PlaylistLayoutPreview({
  item,
  active,
  paused,
  muted,
  className,
  onReady,
  onError,
}: {
  item: Pick<PlaylistItem, "layoutId" | "fitMode">;
  active: boolean;
  paused: boolean;
  muted: boolean;
  className: string;
  onReady: () => void;
  onError: () => void;
}) {
  const layoutId = item.layoutId ?? "";
  const layoutQuery = useQuery({
    ...layoutQueries.detail(layoutId),
    retry: false,
  });
  const layout = layoutQuery.data;
  const revisionQuery = useQuery({
    ...layoutQueries.revisions(layoutId),
    enabled: Boolean(
      layout?.publishedRevisionId && layout.hasUnpublishedChanges,
    ),
    retry: false,
  });
  const document = !layout?.publishedRevisionId
    ? undefined
    : layout.hasUnpublishedChanges
      ? revisionQuery.data?.items.find(
          (revision) => revision.id === layout.publishedRevisionId,
        )?.document
      : layout.draft;
  const preview = useLayoutPreviewData(document);
  const failed =
    !layoutId ||
    layoutQuery.isError ||
    (Boolean(layout?.hasUnpublishedChanges) && revisionQuery.isError) ||
    (Boolean(layout) &&
      (!layout?.publishedRevisionId ||
        (revisionQuery.isSuccess && !document))) ||
    preview.isError ||
    Boolean(preview.data?.failures);
  const ready = Boolean(document && preview.data && !failed);

  useEffect(() => {
    if (!active) return;
    if (failed) onError();
    else if (ready) onReady();
  }, [active, failed, ready, onError, onReady]);

  const aspect = document ? document.canvas.width / document.canvas.height : 1;
  const fitWidth =
    item.fitMode === "stretch"
      ? "100%"
      : `${item.fitMode === "cover" ? "max" : "min"}(100cqw, calc(100cqh * ${aspect}))`;
  return (
    <div
      className={`${className} flex items-center justify-center overflow-hidden bg-black [container-type:size]`}
    >
      {document && preview.data && (
        <LayoutPreviewCanvas
          document={document}
          data={preview.data}
          style={{
            width: fitWidth,
            height: item.fitMode === "stretch" ? "100%" : "auto",
            maxWidth: "none",
            maxHeight: "none",
          }}
          entrances
          paused={paused}
          muted={muted}
        />
      )}
    </div>
  );
}
