import type { APIRoute } from "astro";
import sharp from "sharp";
import { getNewsPosts, newsCategories, type NewsPost } from "../../news";

export async function getStaticPaths() {
  return (await getNewsPosts()).map((post) => ({
    params: { slug: post.id },
    props: { post },
  }));
}

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[character] ?? character,
  );

function wrap(value: string, limit: number) {
  const lines: string[] = [];
  for (const word of value.split(/\s+/)) {
    const last = lines.length - 1;
    if (last >= 0 && lines[last].length + word.length + 1 <= limit)
      lines[last] += " " + word;
    else lines.push(word);
  }
  return lines;
}

export const GET: APIRoute = async ({ props }) => {
  const { post } = props as { post: NewsPost };
  const { title, category } = post.data;
  const lines = wrap(title, 31);
  const size = lines.length > 3 ? 48 : 62;
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">' +
    '<rect width="1200" height="630" fill="#142239"/><rect x="66" y="66" width="58" height="6" fill="#a3c0ff"/>' +
    '<g font-family="sans-serif" fill="#f4f7fc">' +
    '<text x="66" y="125" font-size="30" font-weight="600">Tilecast News</text>' +
    '<text x="66" y="188" font-size="23" fill="#a3c0ff">' +
    escape(category ? newsCategories[category] : "News") +
    "</text>" +
    lines
      .map(
        (line, i) =>
          '<text x="66" y="' +
          (270 + i * (size + 12)) +
          '" font-size="' +
          size +
          '" font-weight="700">' +
          escape(line) +
          "</text>",
      )
      .join("") +
    '<text x="66" y="566" font-size="24" fill="#b0bed0">tilecast.org/news</text></g></svg>';
  const image = await sharp(Buffer.from(svg)).png().toBuffer();
  return new Response(new Uint8Array(image), {
    headers: { "Content-Type": "image/png" },
  });
};
