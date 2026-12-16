import { useLayoutEffect, useRef } from "react";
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
      if (last && !editor && !viewport.contains(document.activeElement))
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

  return ref;
}
