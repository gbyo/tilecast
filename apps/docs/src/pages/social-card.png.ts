import type { APIRoute } from "astro";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";

export const GET: APIRoute = async () => {
  const root = process.cwd();
  const logo = await readFile(
    resolve(root, "../../.github/logos/tilecast-logo-black.svg"),
  );
  const wordmark = await sharp(logo).resize({ width: 240 }).png().toBuffer();
  const screenshot = await sharp(
    resolve(root, "src/assets/screenshots/studio-overview.png"),
  )
    .resize({ width: 760, height: 445, fit: "contain", background: "#ffffff" })
    .png()
    .toBuffer();
  const text =
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">
    <g fill="#18181b" font-family="sans-serif">
      <text x="56" y="232" font-size="54" font-weight="700">Signage</text>
      <text x="56" y="296" font-size="54" font-weight="700">without</text>
      <text x="56" y="360" font-size="54" font-weight="700">strings.</text>
      <text x="56" y="423" font-size="24">Open-source digital signage</text>
      <text x="56" y="457" font-size="24">on your own infrastructure.</text>
      <text x="56" y="558" font-size="24" fill="#52525b">tilecast.org</text>
    </g>
  </svg>`);
  const image = await sharp({
    create: { width: 1200, height: 630, channels: 3, background: "#f4f4f5" },
  })
    .composite([
      { input: text, top: 0, left: 0 },
      { input: wordmark, top: 56, left: 56 },
      { input: screenshot, top: 105, left: 408 },
    ])
    .png()
    .toBuffer();
  return new Response(new Uint8Array(image), {
    headers: { "Content-Type": "image/png" },
  });
};
