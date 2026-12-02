/**
 * Some mobile browsers keep the layout viewport at its original height when
 * the software keyboard opens. Track the visible portion without interfering
 * with pinch zoom or browsers that resize the layout viewport themselves.
 */
export function observeVisualViewport(win: Window): () => void {
  const viewport = win.visualViewport;
  if (!viewport) return () => {};

  const root = win.document.documentElement;
  const clear = () => {
    delete root.dataset.visualViewportConstrained;
    root.style.removeProperty("--studio-visible-height");
    root.style.removeProperty("--studio-visible-top");
  };
  const update = () => {
    // Subpixel differences can occur even when the entire layout is visible.
    // Pinch zoom is deliberate user magnification, not a keyboard resize.
    if (
      Math.abs(viewport.scale - 1) > 0.01 ||
      viewport.height <= 0 ||
      win.innerHeight - viewport.height < 1
    ) {
      clear();
      return;
    }
    root.style.setProperty("--studio-visible-height", `${viewport.height}px`);
    root.style.setProperty("--studio-visible-top", `${viewport.offsetTop}px`);
    root.dataset.visualViewportConstrained = "true";
  };

  update();
  viewport.addEventListener("resize", update);
  viewport.addEventListener("scroll", update);
  win.addEventListener("resize", update);
  return () => {
    viewport.removeEventListener("resize", update);
    viewport.removeEventListener("scroll", update);
    win.removeEventListener("resize", update);
    clear();
  };
}
