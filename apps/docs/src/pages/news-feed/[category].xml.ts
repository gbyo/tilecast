import rss from "@astrojs/rss";
import type { APIRoute } from "astro";
import { getNewsPosts, newsPath, newsSections, newsTitle } from "../../news";

export function getStaticPaths() {
  return newsSections.map(([category, label]) => ({
    params: { category },
    props: { category, label },
  }));
}

export const GET: APIRoute = async ({ site, props }) => {
  if (!site) throw new Error("Tilecast News RSS requires the site URL.");
  const { category, label } = props;
  return rss({
    title: newsTitle + " — " + label,
    description: label + " from Tilecast.",
    site: new URL("news/", site),
    xmlns: { atom: "http://www.w3.org/2005/Atom" },
    customData: `<language>en</language><atom:link href="${new URL(`news-feed/${category}.xml`, site)}" rel="self" type="application/rss+xml"/>`,
    items: (await getNewsPosts())
      .filter((post) => post.data.category === category)
      .map(({ id, data }) => ({
        title: data.title,
        description: data.historical
          ? `From the release archive. ${data.description}`
          : data.description,
        pubDate: data.publishedAt,
        link: new URL(newsPath(id), site).href,
      })),
  });
};
