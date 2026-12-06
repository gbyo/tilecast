import { getCollection, type CollectionEntry } from "astro:content";

export const newsCategories = {
  release: "Release",
  announcement: "Announcement",
  "project-update": "Project update",
  story: "Story",
} as const;

export const newsTitle = "Tilecast News";
export const newsDescription =
  "Announcements, project updates and stories from Tilecast.";

export async function getNewsPosts() {
  const posts = await getCollection("news", ({ data }) => !data.draft);
  return posts
    .map((post) => ({
      ...post,
      data: {
        ...post.data,
        category: post.data.category ?? inferCategory(post.id),
      },
    }))
    .sort(
      (a, b) =>
        b.data.publishedAt.getTime() - a.data.publishedAt.getTime() ||
        Number(b.data.category === "release") -
          Number(a.data.category === "release") ||
        a.id.localeCompare(b.id),
    );
}

export function newsPath(id: string) {
  return `/news/${id}/`;
}

export function formatNewsDate(date: Date) {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(date);
}

/** The explanation shown beside a retrospective article's date. */
export function newsDateNote(data: CollectionEntry<"news">["data"]) {
  if (!data.historical) return undefined;
  return (
    data.dateNote ??
    `Retrospective article, dated to the original ${data.category === "release" ? "release" : "milestone"}.`
  );
}

export type NewsPost = CollectionEntry<"news">;

export const newsSections = [
  ["release", "Releases"],
  ["announcement", "Announcements"],
  ["project-update", "Project updates"],
  ["story", "Stories"],
] as const;

export function newsEdition(post: NewsPost) {
  return post.data.edition;
}

export function newsLead(posts: NewsPost[]) {
  return posts.find((post) => post.data.featured) ?? posts[0];
}

export function relatedNews(post: NewsPost, posts: NewsPost[]) {
  const edition = newsEdition(post);
  const score = (candidate: NewsPost) =>
    (edition && newsEdition(candidate) === edition ? 5 : 0) +
    candidate.data.topics.filter((topic) => post.data.topics.includes(topic))
      .length *
      3 +
    (post.data.category && post.data.category === candidate.data.category
      ? 1
      : 0);
  return posts
    .filter((candidate) => candidate.id !== post.id && score(candidate) > 0)
    .sort((a, b) => score(b) - score(a))
    .slice(0, 3);
}

export function readingMinutes(body = "") {
  const words = body
    .replace(/<[^>]*>/g, " ")
    .replace(/https?:\/\/\S+/g, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 225));
}

function inferCategory(id: string): keyof typeof newsCategories {
  if (id.startsWith("release-")) return "release";
  if (
    id.startsWith("introducing-") ||
    id === "tilecast-on-android" ||
    id === "retiring-legacy-linux"
  )
    return "announcement";
  if (id === "signage-without-strings") return "story";
  return "project-update";
}
