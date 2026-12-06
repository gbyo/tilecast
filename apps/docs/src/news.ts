import { getCollection } from "astro:content";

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
  return posts.sort(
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
