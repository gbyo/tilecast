/** The page that render.mjs photographs. It is not part of Studio. */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@tilecast/design-tokens/tokens.css";
import "../../src/styles.css";
import "../../src/styles/signal.css";
import "../../src/i18n";
import type { Asset } from "../../src/api/types";
import { fontKeys } from "../../src/data/fonts";
import { LayoutPreviewCanvas } from "../../src/components/layout-editor/LayoutPreviewCanvas";
import { libraryFamilyName } from "../../src/fonts/libraryFonts";
import { newUuid } from "../../src/lib/uuid";
import { layoutTemplates } from "../../src/layout-templates";
import {
  buildTemplate,
  pageSize,
  templateFontsOf,
  templatePhotosOf,
} from "../../src/layout-templates/build";
import {
  fontImport,
  templateFonts,
  type TemplateFont,
} from "../../src/layout-templates/fonts";
import type { TemplatePhoto } from "../../src/layout-templates/photos";
import type { TemplateOrientation } from "../../src/layout-templates/types";

const photoUrls = import.meta.glob<string>(
  "../../src/layout-templates/photos/*.jpg",
  { eager: true, query: "?url", import: "default" },
);
const client = new QueryClient();
client.setQueryDefaults(fontKeys.library, { enabled: false });
const root = createRoot(document.getElementById("root")!);
const fontIds = new Map<TemplateFont, string>();
const CDN = "https://cdn.jsdelivr.net/fontsource/fonts/";

/** Draws text with the files that the Server copies from the font catalog. */
async function loadFont(font: TemplateFont): Promise<string> {
  const known = fontIds.get(font);
  if (known) return known;
  const id = newUuid();
  const { styles, weights } = fontImport(font);
  const files = styles.flatMap((style) =>
    weights
      ? weights.map((weight) => ({
          style,
          weight: String(weight),
          url: `${CDN}${font}@latest/latin-${weight}-${style}.woff2`,
        }))
      : [
          {
            style,
            weight: "100 900",
            url: `${CDN}${font}:vf@latest/latin-wght-${style}.woff2`,
          },
        ],
  );
  for (const { style, weight, url } of files) {
    const face = new FontFace(libraryFamilyName(id), `url("${url}")`, {
      style,
      weight,
    });
    document.fonts.add(await face.load());
  }
  fontIds.set(font, id);
  return id;
}

async function show(id: string, orientation: TemplateOrientation) {
  const design = layoutTemplates.find((item) => item.id === id)!;
  const fonts = new Map<TemplateFont, string>();
  for (const font of templateFontsOf(design, orientation))
    fonts.set(font, await loadFont(font));
  const photos = new Map<TemplatePhoto, string>();
  const assets = templatePhotosOf(design, orientation).map((photo) => {
    photos.set(photo, photo);
    return {
      id: photo,
      type: "image",
      thumbnailUrl: photoUrls[`../../src/layout-templates/photos/${photo}.jpg`],
    } as Asset;
  });
  const built = buildTemplate(design, orientation, { fonts, photos });
  const { width, height } = pageSize(orientation);
  flushSync(() =>
    root.render(
      <StrictMode>
        <QueryClientProvider client={client}>
          <div key={`${id}-${orientation}`} style={{ width, height }}>
            <LayoutPreviewCanvas
              document={built}
              data={{ assets, playlists: [], sources: {}, failures: 0 }}
              style={{ width, height, borderRadius: 0, border: 0 }}
              still
            />
          </div>
        </QueryClientProvider>
      </StrictMode>,
    ),
  );
  await Promise.all(
    [...document.images].map((image) => image.decode().catch(() => undefined)),
  );
  await new Promise((resolve) => setTimeout(resolve, 80));
  // Text that shrank or lost a line does not look as it was designed.
  return built.placements.flatMap((placement) => {
    const drawn = document.querySelector<HTMLElement>(
      `[data-layout-text="${placement.id}"]`,
    );
    if (!drawn) return [];
    const size = parseFloat(getComputedStyle(drawn).fontSize);
    const wanted = placement.primitive!.fontSize!;
    return Math.abs(size - wanted) > 0.5 ||
      drawn.scrollHeight > drawn.clientHeight + wanted * 0.5
      ? [`${placement.name}: ${wanted} became ${size.toFixed(0)}`]
      : [];
  });
}

Object.assign(window, {
  templates: layoutTemplates.flatMap((design) => [
    [design.id, "landscape"],
    ...(design.portrait ? [[design.id, "portrait"]] : []),
  ]),
  show,
  fontNames: Object.keys(templateFonts),
});
