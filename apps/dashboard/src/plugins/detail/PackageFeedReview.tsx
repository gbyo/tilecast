import { useTranslation } from "react-i18next";
import { Database } from "lucide-react";
import type { GitHubInstallReview, InstalledPackage } from "../../api/types";
import { Badge } from "../../components/ui/badge";
import {
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../../components/ui/item";
import { ItemRow } from "@tilecast/catalog/plugins";
import { feedChanges } from "./feedChanges";
import { ReviewSection } from "./ReviewSection";

/**
 * The Data Sources a package publishes and the fields each one carries,
 * before the operator installs or updates it.
 */
export function PackageFeedReview({
  review,
  installed,
}: {
  review: GitHubInstallReview;
  /** Present for an update review: the package being replaced. */
  installed?: InstalledPackage;
}) {
  const { t } = useTranslation("plugins");
  const rows = feedChanges(
    review.feeds ?? [],
    installed ? (installed.feeds ?? []) : undefined,
  );
  if (rows.length === 0) return null;
  const narrows = rows.some(
    (row) => row.change === "changed" || row.change === "removed",
  );
  return (
    <ReviewSection title={t("hosted.feeds.review.title")}>
      <ItemGroup render={<ul />} className="gap-2">
        {rows.map(({ feed, change }) => (
          <ItemRow key={feed.id} variant="muted">
            <ItemMedia variant="icon">
              <Database aria-hidden="true" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {feed.title}
                {change && (
                  <Badge variant="outline">
                    {t(`hosted.feeds.review.${change}`)}
                  </Badge>
                )}
              </ItemTitle>
              {feed.description && (
                <ItemDescription className="line-clamp-none">
                  {feed.description}
                </ItemDescription>
              )}
              <ItemDescription className="line-clamp-none">
                {t("hosted.feeds.review.fields", {
                  fields: feed.fields.map((field) => field.label).join(", "),
                })}
              </ItemDescription>
            </ItemContent>
          </ItemRow>
        ))}
      </ItemGroup>
      <p className="text-sm text-muted-foreground">
        {t("hosted.feeds.review.staff")}
      </p>
      {narrows && (
        <p className="text-sm text-muted-foreground">
          {t("hosted.feeds.review.inUse")}
        </p>
      )}
    </ReviewSection>
  );
}
