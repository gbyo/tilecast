import { screenKeys } from "../data/screens";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "../components/ui/button";
import { useAuth } from "../auth/AuthProvider";
import { api } from "../api/client";
import { PlaylistPreviewPage } from "../pages/PlaylistPreviewPage";
import { PlaylistLayoutPreview } from "../content/PlaylistLayoutPreview";
import { contentQueries } from "../data/content";
import type { PlaybackPlanSelection } from "../screens/detail/screenPlaybackModel";
const ignore = () => undefined;

export function SimulatedPreview({ item }: { item?: PlaybackPlanSelection }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const auth = useAuth();
  const stop = useMutation({
    mutationFn: (id: string) =>
      api.stopPresentationOverride(id, auth.status?.csrfToken ?? ""),
    onSuccess: () => client.invalidateQueries({ queryKey: screenKeys.all }),
  });
  const { data: asset } = useQuery({
    ...contentQueries.asset(item?.contentId ?? ""),
    enabled: item?.contentType === "asset",
  });
  return (
    <section
      className="min-w-0 self-start overflow-hidden rounded-xl border bg-card"
      data-testid="simulated-display"
    >
      <div className="flex items-center gap-3 p-3 text-sm">
        <strong>{t("demo.simulated")}</strong>
        <span className="truncate text-muted-foreground">{item?.name}</span>
        {item?.source === "quick_present" && item.selectionId && (
          <Button
            size="sm"
            variant="outline"
            disabled={stop.isPending}
            onClick={() => stop.mutate(item.selectionId!)}
          >
            {t("demo.stop")}
          </Button>
        )}
      </div>
      <div
        key={item?.contentId + ":" + item?.revision}
        className="relative aspect-video overflow-hidden bg-black"
      >
        {item?.contentType === "playlist" ? (
          <PlaylistPreviewPage publishedId={item.contentId} />
        ) : item?.contentType === "layout" ? (
          <PlaylistLayoutPreview
            item={{ layoutId: item.contentId, fitMode: "contain" }}
            active
            paused={false}
            muted
            className="size-full"
            onReady={ignore}
            onError={ignore}
          />
        ) : asset?.type === "video" ? (
          <video
            muted
            autoPlay
            loop
            playsInline
            src={api.assetPreviewUrl(asset.id)}
            className="size-full"
          />
        ) : asset?.type === "image" ? (
          <img
            alt={asset.name}
            src={api.assetPreviewUrl(asset.id)}
            className="size-full object-contain"
          />
        ) : null}
      </div>
    </section>
  );
}
