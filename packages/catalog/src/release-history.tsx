import { useTranslation } from "react-i18next";
import { Badge } from "@tilecast/ui/badge";
import {
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@tilecast/ui/item";
import { ItemRow } from "./capability-items";
import { ExternalLinkItem } from "./detail-cards";
import { DetailSection } from "./detail-sections";
import type { PluginRelease } from "./plugin-model";

/** How many versions show before the rest fold away. */
const shownReleases = 5;

/**
 * The versions the publisher released, newest first, each with the Tilecast
 * releases it runs on. Older ones fold into a native disclosure, which also
 * works on a page without scripts.
 */
export function ReleaseHistorySection({
  releases = [],
  installedVersion,
}: {
  releases?: readonly PluginRelease[];
  installedVersion?: string;
}) {
  const { t } = useTranslation("plugins");
  if (releases.length === 0) return null;
  const rows = (some: readonly PluginRelease[]) => (
    <ItemGroup render={<ul />} className="gap-0">
      {some.map((release, index) => (
        <ReleaseItem
          key={release.version}
          release={release}
          installed={release.version === installedVersion}
          separated={index > 0}
        />
      ))}
    </ItemGroup>
  );
  const earlier = releases.slice(shownReleases);
  return (
    <DetailSection id="detail-history" title={t("storeDetail.history.title")}>
      {rows(releases.slice(0, shownReleases))}
      {earlier.length > 0 && (
        <details>
          <summary className="w-fit cursor-pointer rounded-sm py-1 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
            {t("storeDetail.history.earlier")}
          </summary>
          {rows(earlier)}
        </details>
      )}
    </DetailSection>
  );
}

function ReleaseItem({
  release,
  installed,
  separated,
}: {
  release: PluginRelease;
  installed: boolean;
  separated: boolean;
}) {
  const { t, i18n } = useTranslation("plugins");
  const published = release.publishedAt
    ? new Date(release.publishedAt)
    : undefined;
  return (
    <ItemRow separated={separated}>
      <ItemContent>
        <ItemTitle className="flex-wrap tabular-nums">
          {release.version}
          {installed && (
            <Badge variant="secondary">{t("catalog.installed")}</Badge>
          )}
          {release.compatible === false && (
            <Badge variant="outline">
              {t("storeDetail.status.notCompatible")}
            </Badge>
          )}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {published && !Number.isNaN(published.getTime()) && (
            <time dateTime={release.publishedAt} className="block">
              {published.toLocaleDateString(i18n.language, {
                dateStyle: "medium",
              })}
            </time>
          )}
          {t("store.detail.requires", { range: release.tilecastRange })}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <ExternalLinkItem
          href={release.url}
          label={t("storeDetail.history.notes")}
          accessibleLabel={t("storeDetail.history.notesLabel", {
            version: release.version,
          })}
        />
      </ItemActions>
    </ItemRow>
  );
}
