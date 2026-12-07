/**
 * Gallery snapshots: the images Studio's Widget gallery shows.
 *
 * A Widget module photographs one fixture, `fixtures/gallery.json`, through
 * the same renderFixture() path as its stories and tests, and commits the
 * result beside its manifest. Studio ships the images; nothing renders a
 * Widget, and no browser runs, to browse the gallery or build the Server.
 */
import type { WidgetManifestInput } from "./manifest.ts";

/** The fixture a Widget module is photographed with. */
export const GALLERY_FIXTURE = "fixtures/gallery.json";

/** Committed images, relative to the Widget module, with their longer side. */
export const GALLERY_IMAGES = [
  { file: "gallery/preview.webp", longSide: 960 },
  { file: "gallery/preview-small.webp", longSide: 480 },
] as const;

/** The largest committed image. A gallery page loads dozens of them. */
export const GALLERY_IMAGE_MAX_BYTES = 96 * 1024;

/** The frame of a Widget that recommends none, as in the Widget editor. */
export const DEFAULT_GALLERY_FRAME = { width: 960, height: 540 } as const;

export interface GalleryFrame {
  readonly width: number;
  readonly height: number;
}

/** The frame a gallery fixture is photographed in. */
export function galleryFrame(
  manifest: Pick<WidgetManifestInput, "authoring">,
  fixture: { readonly frame?: GalleryFrame | undefined },
): GalleryFrame {
  return (
    fixture.frame ??
    manifest.authoring?.preview.recommendedFrame ??
    DEFAULT_GALLERY_FRAME
  );
}

/** Pixel size of a committed image whose longer side is `longSide`. */
export function galleryImageSize(
  frame: GalleryFrame,
  longSide: number,
): GalleryFrame {
  const scale = longSide / Math.max(frame.width, frame.height);
  return {
    width: Math.round(frame.width * scale),
    height: Math.round(frame.height * scale),
  };
}

/** The size of a WebP image from its header, or null when it is not one. */
export function webpSize(bytes: Uint8Array): GalleryFrame | null {
  const text = (offset: number, length: number) =>
    String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (bytes.length < 30 || text(0, 4) !== "RIFF" || text(8, 4) !== "WEBP")
    return null;
  const at = (offset: number) => bytes[offset] ?? 0;
  switch (text(12, 4)) {
    case "VP8X":
      return {
        width: 1 + (at(24) | (at(25) << 8) | (at(26) << 16)),
        height: 1 + (at(27) | (at(28) << 8) | (at(29) << 16)),
      };
    case "VP8L": {
      const bits =
        at(21) | (at(22) << 8) | (at(23) << 16) | ((at(24) << 24) >>> 0);
      return {
        width: 1 + (bits & 0x3fff),
        height: 1 + ((bits >>> 14) & 0x3fff),
      };
    }
    case "VP8 ":
      return {
        width: (at(26) | (at(27) << 8)) & 0x3fff,
        height: (at(28) | (at(29) << 8)) & 0x3fff,
      };
    default:
      return null;
  }
}
