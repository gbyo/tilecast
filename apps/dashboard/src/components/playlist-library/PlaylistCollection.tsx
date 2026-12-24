import { useTranslation } from "react-i18next";
import { useCompactLayout } from "../../hooks/use-compact-layout";
import {
  PlaylistCard,
  PlaylistCardSkeleton,
  type PlaylistEntryProps,
} from "./PlaylistCard";
import {
  PlaylistItems,
  PlaylistItemsSkeleton,
  PlaylistTable,
  PlaylistTableSkeleton,
} from "./PlaylistList";
import type { PlaylistLibraryView } from "./playlistLibraryModel";

// Container queries follow the space the library actually gets, which shrinks
// with the sidebar, rather than the viewport.
const gridClassName =
  "grid grid-cols-1 gap-4 @md:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4 @7xl:grid-cols-5";

/** The loaded playlists in the chosen view. */
export function PlaylistCollection({
  entries,
  view,
}: {
  entries: PlaylistEntryProps[];
  view: PlaylistLibraryView;
}) {
  const compact = useCompactLayout();
  if (view === "list")
    return compact ? (
      <PlaylistItems entries={entries} />
    ) : (
      <PlaylistTable entries={entries} />
    );
  return (
    <div className="@container">
      <div className={gridClassName}>
        {entries.map((entry) => (
          <PlaylistCard key={entry.playlist.id} {...entry} />
        ))}
      </div>
    </div>
  );
}

/** A placeholder shaped like the selected view, so loading does not reflow. */
export function PlaylistCollectionSkeleton({
  view,
}: {
  view: PlaylistLibraryView;
}) {
  const { t } = useTranslation("common");
  const compact = useCompactLayout();
  return (
    <div role="status" aria-label={t("status.loading")}>
      {view === "grid" ? (
        <div className="@container" aria-hidden="true">
          <div className={gridClassName}>
            {Array.from({ length: 8 }, (_, index) => (
              <PlaylistCardSkeleton key={index} />
            ))}
          </div>
        </div>
      ) : compact ? (
        <PlaylistItemsSkeleton />
      ) : (
        <PlaylistTableSkeleton />
      )}
    </div>
  );
}
