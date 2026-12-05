import { useLayoutEffect } from "react";

/**
 * The top edge colour of the sign-in gradient. Browsers that tint their
 * chrome from `theme-color` use it; it must stay in step with
 * `--login-backdrop-edge` in styles.css.
 */
export const LOGIN_THEME_COLOR = "#011234";

/**
 * Extends the sign-in backdrop to the whole document while the sign-in page
 * shows, and puts the document back as it was when the page goes away.
 *
 * - The root element takes the backdrop, so overscroll and the areas behind
 *   Safari's toolbars show the gradient instead of the Studio canvas colour.
 * - `viewport-fit=cover` lets the page draw into the safe areas. The page
 *   pads its content by the safe-area insets, so no control sits under a
 *   notch or the home indicator.
 * - `theme-color` matches the top of the gradient for browsers that tint
 *   their toolbars from it.
 *
 * The rest of Studio keeps the default viewport, so its layouts do not have
 * to handle the safe areas.
 */
export function useLoginDocumentChrome(active: boolean) {
  // A layout effect, so the first painted frame already has the backdrop.
  useLayoutEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    root.dataset.loginBackdrop = "";
    const restoreTheme = setMeta("theme-color", () => LOGIN_THEME_COLOR);
    const restoreViewport = setMeta("viewport", (content) =>
      content === null ? null : withViewportFitCover(content),
    );
    return () => {
      delete root.dataset.loginBackdrop;
      restoreTheme();
      restoreViewport();
    };
  }, [active]);
}

export function withViewportFitCover(content: string): string {
  const parts = content
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !/^viewport-fit\s*=/i.test(part));
  return [...parts, "viewport-fit=cover"].join(", ");
}

/**
 * Sets a named meta element's content and returns a function that restores
 * the previous state. `next` receives the current content, or null when the
 * element does not exist, and returns null to leave the document unchanged.
 */
function setMeta(
  name: string,
  next: (content: string | null) => string | null,
) {
  const existing = document.head.querySelector<HTMLMetaElement>(
    `meta[name="${name}"]`,
  );
  const previous = existing?.getAttribute("content") ?? null;
  const content = next(previous);
  if (content === null) return () => {};
  if (existing) {
    existing.setAttribute("content", content);
    return () => {
      if (previous === null) existing.removeAttribute("content");
      else existing.setAttribute("content", previous);
    };
  }
  const created = document.createElement("meta");
  created.name = name;
  created.content = content;
  document.head.append(created);
  return () => created.remove();
}
