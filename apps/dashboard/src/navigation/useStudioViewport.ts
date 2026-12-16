import { useEffect, useLayoutEffect, useRef } from "react";
import { NavigationType, useLocation, useNavigationType } from "react-router";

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
    const restore =
      !editor && action === NavigationType.Pop
        ? positions.current.get(key)
        : undefined;
    if (!last || changedPage) {
      viewport.scrollTop = restore ?? 0;
      if (
        last &&
        !editor &&
        !viewport.contains(document.activeElement) &&
        !document.activeElement?.closest(
          '[role="dialog"], [role="alertdialog"]',
        )
      )
        viewport.focus({ preventScroll: true });
    } else if (restore !== undefined) {
      viewport.scrollTop = restore;
    }

    // A returning list may initially render a skeleton shorter than its
    // previous scroll position. Retry as content arrives, but never fight
    // the user's own interaction.
    let waiting = restore !== undefined && viewport.scrollTop < restore;
    let observer: MutationObserver | undefined;
    let resize: ResizeObserver | undefined;
    const stopWaiting = () => {
      waiting = false;
      observer?.disconnect();
      resize?.disconnect();
    };
    const retryRestore = () => {
      if (!waiting || restore === undefined) return;
      viewport.scrollTop = restore;
      if (viewport.scrollTop >= restore) stopWaiting();
    };
    const watchContent = () => {
      if (!waiting) return;
      for (const child of viewport.children) resize?.observe(child);
      retryRestore();
    };
    const interactionEvents = ["wheel", "touchstart", "pointerdown", "keydown"];
    if (waiting) {
      observer = new MutationObserver(watchContent);
      observer.observe(viewport, { childList: true, subtree: true });
      if (typeof ResizeObserver !== "undefined")
        resize = new ResizeObserver(retryRestore);
      watchContent();
      for (const event of interactionEvents)
        viewport.addEventListener(event, stopWaiting, { passive: true });
    }
    const remember = () => {
      if (waiting) return;
      const saved = positions.current;
      saved.set(key, viewport.scrollTop);
      if (saved.size > 100) saved.delete(saved.keys().next().value!);
    };
    remember();
    viewport.addEventListener("scroll", remember, { passive: true });
    return () => {
      stopWaiting();
      viewport.removeEventListener("scroll", remember);
      for (const event of interactionEvents)
        viewport.removeEventListener(event, stopWaiting);
    };
  }, [key, pathname, action, editor]);

  // Toasts are portaled outside the shell, so expose the active bottom
  // action bar's occupied space through a single document-level CSS variable.
  useEffect(() => {
    const viewport = ref.current;
    if (!viewport || editor) return;
    const root = document.documentElement;
    let bar: Element | null = null;
    const measure = () => {
      viewport.style.setProperty(
        "--studio-content-height",
        `${viewport.clientHeight}px`,
      );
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
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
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
      viewport.style.removeProperty("--studio-content-height");
    };
  }, [editor, pathname]);

  return ref;
}
