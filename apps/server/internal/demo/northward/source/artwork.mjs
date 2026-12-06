// Prepares the files around spare_button.py. See README.md.
import { readFileSync, writeFileSync } from "node:fs";
import { crc32 } from "node:zlib";
import sharp from "sharp";

const ink = [0x14, 0x16, 0x12];
const [command, ...args] = process.argv.slice(2);

// Land as white on black, seen from above North America. The land data and
// the projection are not Tilecast dependencies: install them to run this.
async function land(output) {
  const { geoOrthographic, geoPath } = await import("d3-geo");
  const { feature } = await import("topojson-client");
  const { default: world } = await import("world-atlas/land-110m.json", {
    with: { type: "json" },
  });
  const size = 3000;
  const projection = geoOrthographic()
    .rotate([92, -52, 0])
    .clipAngle(90)
    .scale(size / 2)
    .translate([size / 2, size / 2])
    .precision(0.1);
  const path = geoPath(projection)(feature(world, world.objects.land));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}"/><path d="${path}" fill="#fff"/></svg>`;
  await sharp(Buffer.from(svg)).greyscale().blur(5).png().toFile(output);
}

// Trims the faint end of the shadow so the cutout has no visible edge, then
// writes an indexed PNG. Transparent pixels are ink, which is the background
// of the JPEG thumbnail Studio makes.
async function cutout(input, output) {
  const { data, info } = await sharp(input)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const alpha = (y * width + x) * 4 + 3;
      if (data[alpha] >= 250) continue;
      const edge = Math.min(x, y, width - 1 - x, height - 1 - y);
      data[alpha] =
        Math.max(0, (data[alpha] - 10) * 1.042) * Math.min(1, edge / 24);
    }
  const png = await sharp(data, { raw: info })
    .png({ palette: true, colours: 256, dither: 0.6, compressionLevel: 9 })
    .toBuffer();
  let palette, transparency;
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    const type = png.toString("latin1", at + 4, at + 8);
    if (type === "PLTE") palette = at;
    if (type === "tRNS") transparency = at;
  }
  for (let i = 0; i < png.readUInt32BE(transparency); i++)
    if (png[transparency + 8 + i] === 0) png.set(ink, palette + 8 + i * 3);
  const end = palette + 8 + png.readUInt32BE(palette);
  png.writeUInt32BE(crc32(png.subarray(palette + 4, end)) >>> 0, end);
  writeFileSync(output, png);
}

async function flatten(input, background, output) {
  await sharp(readFileSync(input))
    .flatten({ background })
    .jpeg({ quality: 84, mozjpeg: true })
    .toFile(output);
}

await { land, cutout, flatten }[command](...args);
