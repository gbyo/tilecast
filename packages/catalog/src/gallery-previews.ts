/// <reference types="vite/client" />
/**
 * Photographs of each bundled Widget's gallery fixture, committed beside its
 * manifest (docs/widget-authoring.md, Gallery previews). Vite hashes them
 * into the bundle, so a changed image is a new URL.
 */
import type { WidgetManifestInput } from "@tilecast/widget-sdk/manifest";
import {
  GALLERY_FIXTURE,
  GALLERY_IMAGES,
  galleryFrame,
  galleryImageSize,
  type GalleryFrame,
} from "@tilecast/widget-sdk/gallery";
import type { GalleryPreview } from "./widget-model";

const manifests = import.meta.glob<WidgetManifestInput>(
  [
    "../../../widgets/*/tilecast.widget.json",
    "../../../plugins/*/widgets/*/tilecast.widget.json",
  ],
  { eager: true, import: "default" },
);
const frames = import.meta.glob<GalleryFrame>(
  [
    "../../../widgets/*/fixtures/gallery.json",
    "../../../plugins/*/widgets/*/fixtures/gallery.json",
  ],
  { eager: true, import: "frame" },
);
const images = import.meta.glob<string>(
  [
    "../../../widgets/*/gallery/*.webp",
    "../../../plugins/*/widgets/*/gallery/*.webp",
  ],
  { eager: true, import: "default", query: "?url&no-inline" },
);

const MANIFEST = "tilecast.widget.json";
const [largest] = GALLERY_IMAGES;

/** The gallery image of each Widget in this repository, by Widget ID. */
export const bundledGalleryPreviews: ReadonlyMap<string, GalleryPreview> =
  new Map<string, GalleryPreview>(
    Object.entries(manifests).flatMap(([path, manifest]) => {
      const dir = path.slice(0, -MANIFEST.length);
      const src = images[dir + largest.file];
      if (!src) return [];
      const frame = galleryFrame(manifest, {
        frame: frames[dir + GALLERY_FIXTURE],
      });
      const sources = GALLERY_IMAGES.flatMap(({ file, longSide }) => {
        const url = images[dir + file];
        return url
          ? [`${url} ${galleryImageSize(frame, longSide).width}w`]
          : [];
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
