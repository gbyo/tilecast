/**
 * The image each Widget shows in the Widget Explorer. A bundled Widget's
 * images ship in the Studio bundle. A package Widget's image arrives as a URL
 * on its catalog definition, which the Server serves from the verified
 * package.
 */
import { bundledGalleryPreviews } from "@tilecast/catalog/gallery-previews";
import type { GalleryPreview } from "@tilecast/catalog/widget-model";
import type { WidgetDefinition } from "@/api/types";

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
  return bundledGalleryPreviews.get(definition.id) ?? null;
}
