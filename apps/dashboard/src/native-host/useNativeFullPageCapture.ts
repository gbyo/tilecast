import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { matchRoutes, type RouteObject } from "react-router";
import { studioRouteHandle } from "@/navigation/studioRoutes";
import { useNativeHost } from "./NativeHostProvider";
import {
  MAX_CAPTURE_LENGTH,
  validateCapturePrepared,
  type CapturePreparedPayload,
  type CaptureRect,
  type CaptureRefusal,
} from "./protocol";

/**
 * Studio restores its layout on its own this long after it answered, in
 * case the host never sends capture/end.
 */
export const CAPTURE_RESTORE_MS = 10_000;

const CAPTURE_ATTRIBUTE = "data-full-page-capture";
const EXPAND_ATTRIBUTE = "data-capture-expand";
const STATIC_ATTRIBUTE = "data-capture-static";

/**
 * Whether the page at pathname offers a full-page capture. Only routes that
 * say so do: a page that is not listed, including any page that can show a
 * secret, never lays itself out for one.
 */
export function offersFullPageCapture(
  routes: readonly RouteObject[],
  pathname: string,
) {
  const leaf = (matchRoutes([...routes], pathname) ?? []).at(-1);
  return leaf ? studioRouteHandle(leaf.route).fullPageCapture === true : false;
}

/**
 * Whether the page is still loading what it shows, or shows a dialog over
 * it. A capture then would be a document of placeholders or of a dialog.
 */
export function captureNotReady(
  viewport: HTMLElement,
  queryClient: QueryClient,
) {
  return (
    viewport.querySelector('[data-slot="studio-page-loading"]') !== null ||
    document.querySelector('[role="dialog"], [role="alertdialog"]') !== null ||
    queryClient.isFetching({
      predicate: (query) => query.state.status === "pending",
    }) > 0
  );
}

export type CaptureLayout = {
  /**
   * The document as it lays out now, or null when it is taller than the
   * limit. Scrolls the document so the part that was on screen stays on
   * screen, so nothing that loads when it becomes visible starts loading.
   */
  measure(): {
    width: number;
    height: number;
    visibleRect: CaptureRect;
  } | null;
  restore(): void;
};

/**
 * Lays the Studio shell out as one document: the content viewport and
 * every nested scroll container that clips its content grow to their full
 * height, and sticky or fixed parts of the page take their place in the
 * flow, so a capture shows each once and nothing is cut off.
 */
export function beginCaptureLayout(viewport: HTMLElement): CaptureLayout {
  const root = document.documentElement;
  const scrollTop = viewport.scrollTop;
  const scrollLeft = viewport.scrollLeft;
  const offsets: { element: Element; top: number; left: number }[] = [];
  const viewportTop = viewport.getBoundingClientRect().top;
  const marked: Element[] = [];
  for (const element of viewport.querySelectorAll("*")) {
    const style = getComputedStyle(element);
    if (
      (style.overflowY === "auto" || style.overflowY === "scroll") &&
      element.scrollHeight > element.clientHeight + 1
    ) {
      offsets.push({
        element,
        top: element.scrollTop,
        left: element.scrollLeft,
      });
      element.setAttribute(EXPAND_ATTRIBUTE, "");
      marked.push(element);
    }
    if (style.position === "sticky" || style.position === "fixed") {
      element.setAttribute(STATIC_ATTRIBUTE, "");
      marked.push(element);
    }
  }
  root.setAttribute(CAPTURE_ATTRIBUTE, "");
  let restored = false;
  return {
    measure() {
      const height = Math.ceil(root.scrollHeight);
      const width = Math.floor(root.clientWidth);
      if (height > MAX_CAPTURE_LENGTH || height <= 0 || width <= 0) {
        return null;
      }
      const contentTop = viewport.getBoundingClientRect().top + window.scrollY;
      const visibleHeight = Math.min(Math.round(window.innerHeight), height);
      const y = Math.min(
        Math.max(0, Math.round(contentTop + scrollTop - viewportTop)),
        height - visibleHeight,
      );
      window.scrollTo(0, y);
      return {
        width,
        height,
        visibleRect: { x: 0, y, width, height: visibleHeight },
      };
    },
    restore() {
      if (restored) return;
      restored = true;
      root.removeAttribute(CAPTURE_ATTRIBUTE);
      for (const element of marked) {
        element.removeAttribute(EXPAND_ATTRIBUTE);
        element.removeAttribute(STATIC_ATTRIBUTE);
      }
      window.scrollTo(0, 0);
      viewport.scrollTop = scrollTop;
      viewport.scrollLeft = scrollLeft;
      for (const { element, top, left } of offsets) {
        element.scrollTop = top;
        element.scrollLeft = left;
      }
    },
  };
}

function nextFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Answers a native host's full-page screenshot. On a page that offers one,
 * Studio lays the whole page out in one flow, reports its size and the part
 * that was on screen, and restores its layout at capture/end, when Studio
 * navigates, or after CAPTURE_RESTORE_MS. It sends no page content: the
 * host draws the document itself.
 */
export function useNativeFullPageCapture(
  routes: readonly RouteObject[],
  pathname: string,
  viewport: RefObject<HTMLElement | null>,
) {
  const host = useNativeHost();
  const queryClient = useQueryClient();
  const page = useRef({ routes, pathname });
  useLayoutEffect(() => {
    page.current = { routes, pathname };
  }, [routes, pathname]);
  const active = useRef<{
    captureId: string;
    layout: CaptureLayout;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);

  const end = useRef((captureId?: string) => {
    const capture = active.current;
    if (!capture || (captureId && capture.captureId !== captureId)) return;
    active.current = null;
    clearTimeout(capture.timer);
    capture.layout.restore();
  });

  useEffect(() => {
    if (host.status !== "ready" || !host.capabilities.fullPageCapture) return;
    const finish = end.current;
    const answer = (payload: CapturePreparedPayload) => {
      const checked = validateCapturePrepared(payload);
      if (!checked) {
        finish(payload.captureId);
        return;
      }
      void host.send("capture/prepared", checked).then((reply) => {
        // The host stopped waiting: nothing will end this capture.
        if (reply?.ok !== true) finish(payload.captureId);
      });
    };
    const refuse = (captureId: string, reason: CaptureRefusal) =>
      answer({ captureId, outcome: "refused", reason });

    const prepare = async (captureId: string) => {
      if (active.current) return refuse(captureId, "busy");
      const element = viewport.current;
      const { routes, pathname } = page.current;
      if (!element || !offersFullPageCapture(routes, pathname)) {
        return refuse(captureId, "unsupported");
      }
      if (captureNotReady(element, queryClient)) {
        return refuse(captureId, "not-ready");
      }
      const layout = beginCaptureLayout(element);
      active.current = {
        captureId,
        layout,
        timer: setTimeout(() => finish(captureId), CAPTURE_RESTORE_MS),
      };
      // Let the expanded layout settle before measuring it.
      await nextFrame();
      await nextFrame();
      if (active.current?.captureId !== captureId) {
        return refuse(captureId, "not-ready");
      }
      const measured = layout.measure();
      if (!measured) {
        finish(captureId);
        return refuse(captureId, "too-large");
      }
      answer({ captureId, outcome: "ready", ...measured });
    };

    const unsubscribePrepare = host.subscribe(
      "capture/prepare",
      ({ captureId }) => {
        void prepare(captureId);
        return true;
      },
    );
    const unsubscribeEnd = host.subscribe("capture/end", ({ captureId }) => {
      finish(captureId);
      return true;
    });
    return () => {
      unsubscribePrepare();
      unsubscribeEnd();
      finish();
    };
  }, [host, queryClient, viewport]);

  // Notify the native exporter before restoring on a route change.
  // A second refusal for the active capture invalidates an earlier ready.
  useLayoutEffect(
    () => () => {
      const capture = active.current;
      if (!capture) return;
      void host.send("capture/prepared", {
        captureId: capture.captureId,
        outcome: "refused",
        reason: "not-ready",
      });
      end.current(capture.captureId);
    },
    [host, pathname],
  );
}
