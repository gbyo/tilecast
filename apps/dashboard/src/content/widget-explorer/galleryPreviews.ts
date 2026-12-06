/// <reference types="vite/client" />
/**
 * The image each Widget shows in the Widget Explorer.
 *
 * A bundled Widget's images are photographs of its gallery fixture, committed
 * beside its manifest (docs/widget-authoring.md, Gallery previews). Vite
 * hashes them into the Studio bundle, so a changed image is a new URL. A
 * package Widget's image arrives as a URL on its catalog definition, which
 * the Server serves from the verified package.
 */
import type { WidgetManifestInput } from "@tilecast/widget-sdk/manifest";
import {
  GALLERY_FIXTURE,
  GALLERY_IMAGES,
  galleryFrame,
  galleryImageSize,
  type GalleryFrame,
} from "@tilecast/widget-sdk/gallery";
import type { WidgetDefinition } from "@/api/types";

export interface GalleryPreview {
  readonly src: string;
  readonly srcSet?: string;
  readonly width: number;
  readonly height: number;
}

const manifests = import.meta.glob<WidgetManifestInput>(
  [
    "../../../../../widgets/*/tilecast.widget.json",
    "../../../../../plugins/*/widgets/*/tilecast.widget.json",
  ],
  { eager: true, import: "default" },
);
const frames = import.meta.glob<GalleryFrame>(
  [
    "../../../../../widgets/*/fixtures/gallery.json",
    "../../../../../plugins/*/widgets/*/fixtures/gallery.json",
  ],
  { eager: true, import: "frame" },
);
const images = import.meta.glob<string>(
  [
    "../../../../../widgets/*/gallery/*.webp",
    "../../../../../plugins/*/widgets/*/gallery/*.webp",
  ],
  { eager: true, import: "default", query: "?url&no-inline" },
);

const MANIFEST = "tilecast.widget.json";
const [largest] = GALLERY_IMAGES;

const bundled = new Map<string, GalleryPreview>(
  Object.entries(manifests).flatMap(([path, manifest]) => {
    const dir = path.slice(0, -MANIFEST.length);
    const src = images[dir + largest.file];
    if (!src) return [];
    const frame = galleryFrame(manifest, {
      frame: frames[dir + GALLERY_FIXTURE],
    });
    const sources = GALLERY_IMAGES.flatMap(({ file, longSide }) => {
      const url = images[dir + file];
      return url ? [`${url} ${galleryImageSize(frame, longSide).width}w`] : [];
    });
    return [
      [
        manifest.id,
        {
          src,
          srcSet: sources.join(", "),
          ...galleryImageSize(frame, largest.longSide),
        },
      ],
    ];
  }),
);

/** The Widget's gallery image, or null when it has none to show. */
export function galleryPreview(
  definition: Pick<WidgetDefinition, "id" | "source" | "galleryPreview">,
): GalleryPreview | null {
  // A package never borrows the image of the bundled Widget it names.
  if (definition.source?.kind === "package") {
    const preview = definition.galleryPreview;
    return preview
      ? { src: preview.url, width: preview.width, height: preview.height }
      : null;
  }
  return bundled.get(definition.id) ?? null;
}
