import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(
  readFileSync(join(root, "manifest.json"), "utf8"),
) as {
  name: string;
  version: string;
  description: string;
  icons: Record<string, string>;
  action: { default_icon: Record<string, string> };
  permissions: string[];
  optional_host_permissions: string[];
};

/** Width and height from a PNG's IHDR chunk. */
function pngSize(file: string): [number, number] {
  const bytes = readFileSync(join(root, file));
  expect(bytes.subarray(1, 4).toString("ascii")).toBe("PNG");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

describe("Chrome Web Store manifest", () => {
  it("fits the store's name and description limits", () => {
    expect(manifest.name.length).toBeLessThanOrEqual(75);
    expect(manifest.description.length).toBeLessThanOrEqual(132);
  });

  it("uses a store version of one to four integers", () => {
    expect(manifest.version).toMatch(/^\d{1,5}(\.\d{1,5}){0,3}$/);
  });

  it("ships every icon it names at the declared size", () => {
    expect(Object.keys(manifest.icons)).toContain("128");
    for (const icons of [manifest.icons, manifest.action.default_icon]) {
      for (const [size, file] of Object.entries(icons)) {
        expect(existsSync(join(root, file)), file).toBe(true);
        expect(pngSize(file)).toEqual([Number(size), Number(size)]);
      }
    }
  });

  it("has store artwork in 24-bit PNG, which the store requires", () => {
    for (const [file, size] of [
      ["store/screenshot-1280x800.png", [1280, 800]],
      ["store/promo-tile-440x280.png", [440, 280]],
    ] as const) {
      expect(pngSize(file), file).toEqual(size);
      const bytes = readFileSync(join(root, file));
      // IHDR bit depth 8 and colour type 2: RGB without alpha.
      expect([bytes[24], bytes[25]], file).toEqual([8, 2]);
    }
  });

  // A new permission changes the store review and the documented
  // justifications in store/listing.md.
  it("requests only the documented permissions", () => {
    expect(manifest.permissions).toEqual([
      "storage",
      "scripting",
      "activeTab",
      "tabCapture",
    ]);
    expect(manifest.optional_host_permissions).toEqual([
      "http://*/*",
      "https://*/*",
    ]);
  });
});
