import { importGoogleFont, listFonts } from "../api/fonts";
import { api } from "../api/client";
import type { Asset, Layout } from "../api/types";
import { uploadFile, waitUntilReady } from "../setup/displayTestModel";
import {
  buildTemplate,
  pageSize,
  templateFontsOf,
  templatePhotosOf,
} from "./build";
import {
  fontImport,
  libraryFont,
  templateFonts,
  type TemplateFont,
} from "./fonts";
import { templatePhotos, type TemplatePhoto } from "./photos";
import type { TemplateDesign, TemplateOrientation } from "./types";

const photoFiles = import.meta.glob<string>("./photos/*.jpg", {
  eager: true,
  query: "?url",
  import: "default",
});

/** The photo in the media library. An earlier copy is used again. */
async function ensurePhoto(
  photo: TemplatePhoto,
  csrf: string,
  canUpload: boolean,
): Promise<string> {
  const title = templatePhotos[photo];
  // architecture-ignore: a static file of Studio, not the API
  const response = await globalThis.fetch(photoFiles[`./photos/${photo}.jpg`]!);
  if (!response.ok) throw new Error("photo_unavailable");
  const file = new File([await response.blob()], `${title}.jpg`, {
    type: "image/jpeg",
  });
  const known = await api.assets(
    new URLSearchParams({ search: title, type: "image", pageSize: "50" }),
  );
  const copy = (known.items as Asset[]).find(
    (asset) =>
      asset.processingStatus === "ready" &&
      asset.originalFilename === file.name &&
      asset.originalSize === file.size,
  );
  if (copy) return copy.id;
  if (!canUpload) throw new Error("upload_not_allowed");
  return (await waitUntilReady(await uploadFile(file, undefined, csrf))).id;
}

async function ensureFont(font: TemplateFont, csrf: string): Promise<string> {
  const known = libraryFont(font, await listFonts());
  if (known) return known.id;
  return (await importGoogleFont(fontImport(font), csrf)).id;
}

/** Collects what worked. A template still opens without the rest. */
async function collect<Key>(
  keys: readonly Key[],
  ensure: (key: Key) => Promise<string>,
) {
  const results = await Promise.allSettled(keys.map(ensure));
  const found = new Map<Key, string>();
  const missing: Key[] = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") found.set(keys[index]!, result.value);
    else missing.push(keys[index]!);
  });
  return { found, missing };
}

export interface TemplateResult {
  layout: Layout;
  missingFonts: string[];
  missingPhotos: number;
}

/**
 * Makes a Layout from a design, with its fonts and photos in the libraries of
 * the organization. The caller keeps `layoutId` for a retry, so a lost answer
 * does not leave a second Layout behind.
 */
export async function createFromTemplate({
  design,
  orientation,
  layoutId,
  name,
  csrf,
  canUpload,
}: {
  design: TemplateDesign;
  orientation: TemplateOrientation;
  layoutId: string;
  name: string;
  csrf: string;
  canUpload: boolean;
}): Promise<TemplateResult> {
  const [fonts, photos] = await Promise.all([
    collect(templateFontsOf(design, orientation), (font) =>
      ensureFont(font, csrf),
    ),
    collect(templatePhotosOf(design, orientation), (photo) =>
      ensurePhoto(photo, csrf, canUpload),
    ),
  ]);
  const { width, height } = pageSize(orientation);
  const created = await api.createLayout(
    {
      id: layoutId,
      name,
      description: "",
      orientation,
      canvasWidth: width,
      canvasHeight: height,
    },
    csrf,
  );
  const layout = created.draft.placements.length
    ? created
    : await api.saveLayoutDraft(
        created.id,
        created.draftRevision,
        buildTemplate(design, orientation, {
          fonts: fonts.found,
          photos: photos.found,
        }),
        csrf,
      );
  return {
    layout,
    missingFonts: fonts.missing.map((font) => templateFonts[font].family),
    missingPhotos: photos.missing.length,
  };
}
