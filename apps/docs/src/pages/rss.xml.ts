import rss from "@astrojs/rss";
import type { APIRoute } from "astro";
import { getNewsPosts, newsDescription, newsPath, newsTitle } from "../news";

export const GET: APIRoute = async ({ site }) => {
  if (!site) throw new Error("Tilecast News RSS requires the site URL.");

  return rss({
    title: newsTitle,
    description: newsDescription,
    site: new URL("news/", site),
    xmlns: { atom: "http://www.w3.org/2005/Atom" },
    customData: `<language>en</language><atom:link href="${new URL("rss.xml", site)}" rel="self" type="application/rss+xml"/>`,
    items: (await getNewsPosts()).map(({ id, data }) => ({
      title: data.title,
      description: data.historical
        ? `From the release archive. ${data.description}`
        : data.description,
      pubDate: data.publishedAt,
      link: new URL(newsPath(id), site).href,
    })),
  });
};
