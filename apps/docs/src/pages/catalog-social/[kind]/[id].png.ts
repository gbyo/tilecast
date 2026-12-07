import type { APIRoute } from "astro";
import { resolve } from "node:path";
import sharp from "sharp";
import {
  publicCatalog,
  repositoryRoot,
} from "../../../catalog/public-catalog.ts";
import { escapeText, wrapText } from "../../../social-image.ts";

interface Props {
  eyebrow: string;
  name: string;
  description: string;
  /** Path in the repository. */
  picture: string | null;
  /** The longest the picture may be on the card. */
  pictureWidth: number;
}

export function getStaticPaths() {
  return [
    ...publicCatalog.plugins.map(({ detail, picture }) => ({
      params: { kind: "plugins", id: detail.packageId },
      props: {
        eyebrow: "Tilecast plugin",
        name: detail.name,
        description: detail.description,
        picture,
        pictureWidth: 260,
      } satisfies Props,
    })),
    ...publicCatalog.widgets.map(({ id, definition, picture }) => ({
      params: { kind: "widgets", id },
      props: {
        eyebrow: "Tilecast Widget",
        name: definition.name,
        description: definition.description,
        picture,
        pictureWidth: 540,
      } satisfies Props,
    })),
  ];
}

const width = 1200;
const height = 630;
const margin = 66;

export const GET: APIRoute = async ({ props }) => {
  const { eyebrow, name, description, picture, pictureWidth } = props as Props;
  const art = picture
    ? await sharp(resolve(repositoryRoot, picture))
        .resize({ width: pictureWidth, height: 480, fit: "inside" })
        .png()
        .toBuffer({ resolveWithObject: true })
    : null;
  const column = width - margin * 2 - (art ? pictureWidth + margin : 0);
  const title = wrapText(name, Math.floor(column / 34));
  const lines = wrapText(description, Math.floor(column / 15)).slice(0, 5);
  const top = 250;
  const text = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <g font-family="sans-serif" fill="#f4f7fc">
      <rect x="${margin}" y="${margin}" width="58" height="6" fill="#a3c0ff"/>
      <text x="${margin}" y="128" font-size="28" font-weight="600" fill="#a3c0ff">${eyebrow}</text>
      ${title.map((line, i) => `<text x="${margin}" y="${top + i * 68}" font-size="60" font-weight="700">${escapeText(line)}</text>`).join("")}
      ${lines.map((line, i) => `<text x="${margin}" y="${top + title.length * 68 + i * 40}" font-size="28" fill="#b0bed0">${escapeText(line)}</text>`).join("")}
      <text x="${margin}" y="566" font-size="24" fill="#b0bed0">tilecast.org</text>
    </g></svg>`;
  const image = await sharp({
    create: { width, height, channels: 3, background: "#142239" },
  })
    .composite([
      { input: Buffer.from(text), top: 0, left: 0 },
      ...(art
        ? [
            {
              input: art.data,
              left: width - margin - art.info.width,
              top: Math.round((height - art.info.height) / 2),
            },
          ]
        : []),
    ])
    .png()
    .toBuffer();
  return new Response(new Uint8Array(image), {
    headers: { "Content-Type": "image/png" },
  });
};
