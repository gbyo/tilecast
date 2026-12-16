// Writes the Studio and Browser Player favicons from the Tilecast mark in
// apps/player-android/branding/source. The mark is embedded, never redrawn.
//
// Two variants, chosen by the browser's color scheme through the `media`
// attribute of each icon link:
//   favicon.png       the white mark on a rounded black tile, for light tab
//                     bars. The corners are transparent, so a browser that
//                     rounds favicons does not cut a square.
//   favicon-dark.png  the white mark on transparency, for dark tab bars.
//                     Safari puts a light backing behind a dark favicon on a
//                     dark tab bar; a light mark needs none.
//
// Usage: node scripts/generate-favicons.mjs
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const SIZE = 64;
const TILE = "#0E141B";
const INK = "#FFFFFF";
const source = readFileSync(
  join(repo, "apps/player-android/branding/source/tilecast-mark.svg"),
  "utf8",
)
  .replace(/<\?xml[^>]*>/, "")
  .replace(/<!DOCTYPE[^>]*>/, "")
  .trim();

/** The mark as a nested <svg> element centered in a square of `box` px. */
function mark(box) {
  const offset = (SIZE - box) / 2;
  return source.replace(
    /<svg\b[^>]*?\bviewBox="([^"]+)"[^>]*>/,
    (_match, viewBox) =>
      `<svg x="${offset}" y="${offset}" width="${box}" height="${box}" viewBox="${viewBox}" fill="${INK}" preserveAspectRatio="xMidYMid meet">`,
  );
}

const canvas = (body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">${body}</svg>`;

const variants = {
  "favicon.png": canvas(
    `<rect width="${SIZE}" height="${SIZE}" rx="${Math.round(SIZE * 0.22)}" fill="${TILE}"/>${mark(SIZE * 0.64)}`,
  ),
  "favicon-dark.png": canvas(mark(SIZE * 0.86)),
};

for (const directory of ["apps/dashboard/public", "apps/player-web/icons"]) {
  mkdirSync(join(repo, directory), { recursive: true });
  for (const [file, svg] of Object.entries(variants)) {
    await sharp(Buffer.from(svg))
      .png()
      .toFile(join(repo, directory, file));
  }
}
console.log("favicons written");
