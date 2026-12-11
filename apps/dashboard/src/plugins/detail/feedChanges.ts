import type { PackageFeed } from "../../api/types";

export type FeedChange = "added" | "changed" | "removed";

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
): { feed: PackageFeed; change?: FeedChange }[] {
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
