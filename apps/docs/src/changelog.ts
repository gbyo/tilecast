import { getCollection, type CollectionEntry } from "astro:content";
import { getNewsPosts, formatNewsDate } from "./news";

export type ChangelogEntry = CollectionEntry<"changelog">;

export async function getChangelogEntries() {
  return (await getCollection("changelog")).sort(
    (a, b) =>
      b.data.date.localeCompare(a.data.date) ||
      Number(b.data.channel === "stable") -
        Number(a.data.channel === "stable") ||
      b.id.localeCompare(a.id, "en", { numeric: true }),
  );
}

export function changelogPath(id: string) {
  return `/changelog/${id}/`;
}

export function changelogDate(entry: ChangelogEntry) {
  const end = formatNewsDate(new Date(entry.data.date + "T00:00:00Z"));
  return entry.data.startDate
    ? `${formatNewsDate(new Date(entry.data.startDate + "T00:00:00Z"))} – ${end}`
    : end;
}

export function githubRelease(entry: ChangelogEntry) {
  return entry.data.channel !== "history"
    ? `https://github.com/gbyo/tilecast/releases/tag/v${entry.id}`
    : undefined;
}

export async function getChangelogNews() {
  return new Map(
    (await getNewsPosts())
      .filter((post) => post.data.version && post.data.category === "release")
      .map((post) => [post.data.version, post]),
  );
}

export function changelogSummary(entry: ChangelogEntry) {
  const first = entry.body?.split("\n").find((line) => line.startsWith("- "));
  return (
    first
      ?.slice(2)
      .replace(/\s*\(\[#\d+\]\([^\n]+?\)\)\.?$/, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*`]/g, "")
      .trim() ?? ""
  );
}
