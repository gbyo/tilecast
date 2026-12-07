import { useTranslation } from "react-i18next";
import { Database } from "lucide-react";
import type {
  GitHubInstallReview,
  InstalledPackage,
  PackageFeed,
} from "../../api/types";
import { Badge } from "../../components/ui/badge";
import {
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../../components/ui/item";
import { ItemRow } from "@tilecast/catalog/plugins";
import { ReviewSection } from "./ReviewSection";

type Change = "added" | "changed" | "removed";

function fieldsChanged(before: PackageFeed, after: PackageFeed): boolean {
  const signature = (feed: PackageFeed) =>
    feed.fields
      .map((field) => `${field.key}:${field.type}`)
      .sort()
      .join();
  return signature(before) !== signature(after);
}

/** The feeds of a review, with how an update changes each of them. */
export function feedChanges(
  incoming: PackageFeed[],
  installed?: PackageFeed[],
): { feed: PackageFeed; change?: Change }[] {
  if (!installed) return incoming.map((feed) => ({ feed }));
  const before = new Map(installed.map((feed) => [feed.id, feed]));
  const kept = new Set(incoming.map((feed) => feed.id));
  return [
    ...incoming.map((feed) => {
      const previous = before.get(feed.id);
      if (!previous) return { feed, change: "added" as const };
      return fieldsChanged(previous, feed)
        ? { feed, change: "changed" as const }
        : { feed };
    }),
    ...installed
      .filter((feed) => !kept.has(feed.id))
      .map((feed) => ({ feed, change: "removed" as const })),
  ];
}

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
