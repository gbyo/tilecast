import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router";

/** The shell owns scrolling, not each route. Search-param edits retain position. */
export function useStudioViewport(editor: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const { key, pathname } = useLocation();
  const action = useNavigationType();
  const positions = useRef(new Map<string, number>());
  const previous = useRef<{ key: string; pathname: string } | null>(null);

  useLayoutEffect(() => {
    const viewport = ref.current;
    if (!viewport) return;
    const last = previous.current;
    const changedPage = last?.pathname !== pathname;
    previous.current = { key, pathname };
    if (!last || changedPage) {
      viewport.scrollTop =
        !editor && action === "POP" ? (positions.current.get(key) ?? 0) : 0;
      if (
        last &&
        !editor &&
        !viewport.contains(document.activeElement) &&
        !document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')
      )
        viewport.focus({ preventScroll: true });
    } else if (action === "POP" && positions.current.has(key)) {
      viewport.scrollTop = positions.current.get(key)!;
    }
    const remember = () => {
      const saved = positions.current;
      saved.set(key, viewport.scrollTop);
      if (saved.size > 100) saved.delete(saved.keys().next().value!);
    };
    remember();
    viewport.addEventListener("scroll", remember, { passive: true });
    return () => viewport.removeEventListener("scroll", remember);
  }, [key, pathname, action, editor]);

  // Toasts are portaled outside the shell, so expose the active bottom
  // action bar's occupied space through a single document-level CSS variable.
  useEffect(() => {
    const viewport = ref.current;
    if (!viewport || editor) return;
    const root = document.documentElement;
    let bar: Element | null = null;
    const measure = () => {
      const height = bar?.getBoundingClientRect().height ?? 0;
      const inset = height
        ? Math.min(
            height +
              window.innerHeight -
              viewport.getBoundingClientRect().bottom +
              16,
            window.innerHeight * 0.4,
          )
        : 0;
      root.style.setProperty("--studio-toast-bottom", `${inset}px`);
    };
    const resize =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resize?.observe(viewport);
    const findBar = () => {
      const next = viewport.querySelector(
        '[data-slot="settings-save-bar"], [data-slot="studio-bottom-actions"]',
      );
      if (bar !== next) {
        if (bar) resize?.unobserve?.(bar);
        bar = next;
        if (bar) resize?.observe(bar);
      }
      measure();
    };
    const observer = new MutationObserver(findBar);
    observer.observe(viewport, { childList: true, subtree: true });
    findBar();
    return () => {
      observer.disconnect();
      resize?.disconnect();
      root.style.removeProperty("--studio-toast-bottom");
    };
  }, [editor, pathname]);

  return ref;
}
