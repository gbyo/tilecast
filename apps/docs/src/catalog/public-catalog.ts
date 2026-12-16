/** The catalog, with its pictures as files this website serves. */
import { resolve } from "node:path";
import { bundledGalleryPreviews } from "@tilecast/catalog/gallery-previews";
import { buildCatalog, marketplaceDir, readSources } from "./catalog.ts";

const included = import.meta.glob<string>(
  "../../../../plugins/*/store/*.webp",
  { eager: true, import: "default", query: "?url&no-inline" },
);
const packages = import.meta.glob<string>(
  "./marketplace/*/*.{gif,jpg,png,webp}",
  { eager: true, import: "default", query: "?url&no-inline" },
);

/** The repository, from the directory that `astro build` and `astro dev` use. */
export const repositoryRoot = resolve(process.cwd(), "../..");

export const publicCatalog = buildCatalog(readSources(repositoryRoot), {
  image: (path) =>
    path.startsWith(`${marketplaceDir}/`)
      ? packages[`./marketplace/${path.slice(marketplaceDir.length + 1)}`]
      : included[`../../../../${path}`],
  preview: (id) => bundledGalleryPreviews.get(id),
});
