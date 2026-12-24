import type { TemplateDesign, TemplateOrientation } from "./types";

const files = import.meta.glob<string>("./previews/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});

/** A picture of the design, drawn by scripts/template-previews. */
export const templatePreview = (
  design: Pick<TemplateDesign, "id">,
  orientation: TemplateOrientation,
) => files[`./previews/${design.id}-${orientation}.webp`];
