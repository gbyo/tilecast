import rss from "@astrojs/rss";
import type { APIRoute } from "astro";
import {
  changelogPath,
  changelogSummary,
  getChangelogEntries,
  getChangelogNews,
} from "../../changelog";

export const GET: APIRoute = async ({ site }) => {
  if (!site) throw new Error("Tilecast Changelog RSS requires the site URL.");
  const news = await getChangelogNews();
  return rss({
    title: "Tilecast Changelog",
    description:
      "Features, improvements and fixes in published Tilecast releases.",
    site: new URL("changelog/", site),
    xmlns: { atom: "http://www.w3.org/2005/Atom" },
    customData: `<language>en</language><atom:link href="${new URL("changelog/rss.xml", site)}" rel="self" type="application/rss+xml"/>`,
    items: (await getChangelogEntries())
      .filter((entry) => entry.data.channel !== "history")
      .map((entry) => ({
        title: entry.data.title,
        description:
          news.get(entry.id)?.data.description ?? changelogSummary(entry),
        pubDate: new Date(entry.data.date + "T00:00:00Z"),
        link: new URL(changelogPath(entry.id), site).href,
      })),
  });
};
