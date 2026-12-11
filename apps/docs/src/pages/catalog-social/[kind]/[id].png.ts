import type { APIRoute } from "astro";
import { resolve } from "node:path";
import {
  publicCatalog,
  repositoryRoot,
} from "../../../catalog/public-catalog.ts";
import {
  renderCatalogSocialImage,
  type CatalogSocialImage,
} from "../../../catalog/social-card.ts";

/** At routing time the picture is relative to the repository. */
type Props = CatalogSocialImage;

export function getStaticPaths() {
  return [
    ...publicCatalog.plugins.map(({ detail, picture }) => ({
      params: { kind: "plugins", id: detail.packageId },
      props: {
        eyebrow: "Tilecast plugin",
        name: detail.name,
        description: detail.description,
        picture,
        pictureWidth: 260,
      } satisfies Props,
    })),
    ...publicCatalog.widgets.map(({ id, definition, picture }) => ({
      params: { kind: "widgets", id },
      props: {
        eyebrow: "Tilecast Widget",
        name: definition.name,
        description: definition.description,
        picture,
        pictureWidth: 540,
      } satisfies Props,
    })),
  ];
}

export const GET: APIRoute = async ({ props }) => {
  const { picture, ...card } = props as Props;
  const image = await renderCatalogSocialImage({
    ...card,
    picture: picture ? resolve(repositoryRoot, picture) : null,
  });
  return new Response(new Uint8Array(image), {
    headers: { "Content-Type": "image/png" },
  });
};
