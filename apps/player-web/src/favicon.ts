export const FAVICON_LIGHT = new URL("../icons/favicon.png", import.meta.url)
  .href;
export const FAVICON_DARK = new URL(
  "../icons/favicon-dark.png",
  import.meta.url,
).href;

/**
 * Shows the favicon variant for the browser's own light or dark interface.
 * Safari draws a light backing behind a dark favicon on a dark tab bar, and
 * browsers disagree on `media` for icon links, so the href changes here.
 */
export function followFaviconScheme(
  link: HTMLLinkElement | null,
  query: Pick<MediaQueryList, "matches" | "addEventListener">,
): void {
  if (!link) return;
  const apply = () => {
    link.href = query.matches ? FAVICON_DARK : FAVICON_LIGHT;
  };
  apply();
  query.addEventListener("change", apply);
}
