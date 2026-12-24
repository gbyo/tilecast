import { useTranslation } from "react-i18next";
import type { Playlist } from "../../api/types";
import { UsedByPanel } from "../../content/UsedByPanel";

export function PlaylistUsagePanel({
  playlist,
  onNavigate,
}: {
  playlist: Playlist;
  onNavigate?: (path: string) => void;
}) {
  const { t } = useTranslation(["playlists", "layouts"]);
  return (
    <UsedByPanel
      onNavigate={onNavigate}
      emptyMessage={t("editor.usage.empty")}
      groups={[
        {
          label: t("editor.usage.groups.layouts"),
          items: (playlist.layoutUsage ?? []).map((layout) => ({
            id: layout.id,
            name: layout.name,
            hint: layout.published
              ? t("editor.usage.publishedHint")
              : t("editor.usage.draftHint"),
          })),
          to: (layoutId) => `/layouts/${layoutId}`,
        },
        {
          label: t("editor.usage.groups.screens"),
          items: playlist.usage?.screens ?? [],
          to: (screenId) => `/screens/${screenId}`,
        },
        {
          label: t("editor.usage.groups.schedules"),
          items: playlist.usage?.schedules ?? [],
          to: (scheduleId) => `/schedules/${scheduleId}`,
        },
        {
          label: t("editor.usage.groups.campaigns"),
          items: playlist.usage?.campaigns ?? [],
          to: (campaignId) => `/campaigns/${campaignId}`,
        },
        {
          label: t("layouts:tap.linkedFrom"),
          items: playlist.usage?.linkedFrom ?? [],
          to: (layoutId) => `/layouts/${layoutId}`,
        },
      ]}
    />
  );
}
