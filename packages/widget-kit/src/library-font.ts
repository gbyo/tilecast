/**
 * Organization library fonts for a Widget with a `fontId` option
 * (docs/fonts.md). parseFontId() reads the option, withLibraryFont() adds the
 * granted family to the resolved data, and TilecastWidgetElement applies it.
 */
import type { WidgetResolution, WidgetResources } from "@tilecast/widget-sdk";

const FONT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The library font an author chose, or null for the bundled face. */
export function parseFontId(value: unknown): string | null {
  return typeof value === "string" && FONT_ID.test(value)
    ? value.toLowerCase()
    : null;
}

export interface LibraryFontData {
  /** The generated family name, or null for the bundled face. */
  readonly font: string | null;
}

/** Resolve a Widget's data together with the library font it chose. */
export function withLibraryFont<
  Config extends { readonly fontId: string | null },
  Data extends object,
>(
  resolve: (
    config: Config,
    resources: WidgetResources,
  ) => WidgetResolution<Data>,
): (
  config: Config,
  resources: WidgetResources,
) => WidgetResolution<Data & LibraryFontData> {
  return (config, resources) => {
    const result = resolve(config, resources);
    if (result.state !== "ready") return result;
    const font = config.fontId
      ? (resources.font?.(config.fontId) ?? null)
      : null;
    return { ...result, data: { ...result.data, font } };
  };
}
