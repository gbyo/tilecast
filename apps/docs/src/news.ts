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
  return posts.map((post) => ({ ...post, data: { ...post.data, category: post.data.category ?? inferCategory(post.id) } })).sort(
    (a, b) =>
      b.data.publishedAt.getTime() - a.data.publishedAt.getTime() ||
      Number(b.data.category === "release") - Number(a.data.category === "release") ||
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

export type NewsPost = CollectionEntry<"news">;

export const newsSections = [
  ["release", "Releases"],
  ["announcement", "Announcements"],
  ["project-update", "Project updates"],
  ["story", "Stories"],
] as const;

// Associate the existing 1.6 coverage without rewriting archived frontmatter.
// Future posts can declare an edition and topics directly in their frontmatter.
const launchEdition = new Set([
  "release-v1-6-0", "introducing-tilecast-managed", "tilecast-managed-availability",
  "plugin-api-v3", "preparing-for-post-quantum-cryptography",
  "setting-up-a-display-from-your-phone", "mosaic-release-health",
  "updating-tilecast-players", "retiring-legacy-linux",
]);

export function newsEdition(post: NewsPost) {
  return post.data.edition ?? (launchEdition.has(post.id) ? "Tilecast 1.6" : undefined);
}

export function newsLead(posts: NewsPost[]) {
  return posts.find((post) => post.data.featured) ?? posts[0];
}

export function relatedNews(post: NewsPost, posts: NewsPost[]) {
  const edition = newsEdition(post);
  const score = (candidate: NewsPost) =>
    (edition && newsEdition(candidate) === edition ? 5 : 0) +
    candidate.data.topics.filter((topic) => post.data.topics.includes(topic)).length * 3 +
    (post.data.category && post.data.category === candidate.data.category ? 1 : 0);
  return posts.filter((candidate) => candidate.id !== post.id && score(candidate) > 0)
    .sort((a, b) => score(b) - score(a)).slice(0, 3);
}

export function readingMinutes(body = "") {
  const words = body.replace(/<[^>]*>/g, " ").replace(/https?:\/\/\S+/g, "").trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 225));
}

function inferCategory(id: string): keyof typeof newsCategories {
  if (id.startsWith("release-")) return "release";
  if (id.startsWith("introducing-") || id === "tilecast-on-android" || id === "retiring-legacy-linux") return "announcement";
  if (id === "signage-without-strings") return "story";
  return "project-update";
}
