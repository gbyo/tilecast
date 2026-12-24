import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNativeHost } from "./NativeHostProvider";
import {
  MAX_DROP_ZONE_LENGTH,
  type DropZoneRect,
  type MediaIntakeCompletedPayload,
  type MediaIntakeKind,
} from "./protocol";

/** A fresh opaque request id. It correlates one intake with its result. */
export function newMediaIntakeId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `mi-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** How long an armed drop target counts as the host's, in milliseconds. */
export const DROP_ARM_MS = 8_000;

/** Drop requests whose completion the hook still delivers. */
const MAX_DROP_REQUESTS = 8;

/**
 * The visible part of `element` in the viewport, in CSS pixels, or null
 * when none of it shows or it is larger than the host accepts.
 */
export function visibleDropZone(element: Element): DropZoneRect | null {
  const box = element.getBoundingClientRect();
  const left = Math.max(0, box.left);
  const top = Math.max(0, box.top);
  const right = Math.min(window.innerWidth, box.right);
  const bottom = Math.min(window.innerHeight, box.bottom);
  const width = right - left;
  const height = bottom - top;
  if (!(width > 0 && height > 0)) return null;
  if (width > MAX_DROP_ZONE_LENGTH || height > MAX_DROP_ZONE_LENGTH)
    return null;
  return { x: left, y: top, width, height };
}

/**
 * Whether a drag carries files from another app. A drag of something on
 * the page also carries a source marker type, as in `droppedFiles`.
 */
export function carriesExternalFiles(dataTransfer: {
  types: readonly string[];
}): boolean {
  const types = Array.from(dataTransfer.types ?? []);
  return (
    types.includes("Files") &&
    !types.includes("text/uri-list") &&
    !types.includes("text/html")
  );
}

/**
 * Whether the host negotiated media intake for this page.
 */
export function useNativeMediaIntakeSupported() {
  const host = useNativeHost();
  return host.status === "ready" && host.capabilities.nativeMediaIntake;
}

/**
 * Refetches Studio's media queries when native intake finishes, wherever
 * the request began. The host uploaded the files itself, so Studio learns
 * only a small result: it never receives the assets. Mount it one time.
 * Inert in a browser.
 */
export function useNativeMediaIntakeRefresh() {
  const host = useNativeHost();
  const queryClient = useQueryClient();
  const supported = useNativeMediaIntakeSupported();
  useEffect(() => {
    if (!supported) return;
    return host.subscribe(
      "system/media-intake-completed",
      ({ uploadedCount }) => {
        if (uploadedCount > 0) {
          void queryClient.invalidateQueries({ queryKey: ["assets"] });
        }
        return true;
      },
    );
  }, [host, queryClient, supported]);
}

/**
 * Lets a native host choose media with the system pickers and upload it
 * with its own credential. The browser uploader stays the permanent path:
 *
 *   if (intake.available) intake.request()   // native pickers
 *   else input.click()                        // the web file input
 *
 * `available` answers synchronously and comes from the host's own status,
 * so a click that must open the web file input still has its user gesture.
 * request() resolves false when the host could not begin, and the caller
 * uses the browser path. A repeated request while busy is already handled
 * by the active intake and must not trigger the browser fallback.
 */
export function useNativeMediaIntake(
  onCompleted?: (result: MediaIntakeCompletedPayload) => void,
) {
  const host = useNativeHost();
  const supported = useNativeMediaIntakeSupported();
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef<string | null>(null);
  const drops = useRef<string[]>([]);
  const armed = useRef<{ requestId: string; at: number } | null>(null);
  const latestDrop = useRef<string | null>(null);
  const dropSupported =
    supported &&
    host.status === "ready" &&
    host.capabilities.nativeMediaDrop === true;
  const onCompletedRef = useRef(onCompleted);
  useEffect(() => {
    onCompletedRef.current = onCompleted;
  }, [onCompleted]);

  useEffect(() => {
    if (!supported) {
      setAvailable(false);
      return;
    }
    let current = true;
    void host.send("system/media-intake-status", {}).then((reply) => {
      if (current)
        setAvailable(reply?.ok === true && reply.payload.available === true);
    });
    return () => {
      current = false;
    };
  }, [host, supported]);

  useEffect(() => {
    if (!supported) {
      setBusy(false);
      return;
    }
    const unsubscribe = host.subscribe(
      "system/media-intake-completed",
      (result) => {
        if (drops.current.includes(result.requestId)) {
          // The host took a drop on the target this page armed.
          drops.current = drops.current.filter((id) => id !== result.requestId);
          if (armed.current?.requestId === result.requestId)
            armed.current = null;
          if (latestDrop.current === result.requestId)
            latestDrop.current = null;
          onCompletedRef.current?.(result);
          return true;
        }
        if (pending.current !== result.requestId) return false;
        pending.current = null;
        setBusy(false);
        onCompletedRef.current?.(result);
        return true;
      },
    );
    return () => {
      unsubscribe();
      pending.current = null;
      drops.current = [];
      armed.current = null;
      latestDrop.current = null;
    };
  }, [host, supported]);

  const request = useCallback(
    async (
      options: {
        accept?: MediaIntakeKind[];
        multiple?: boolean;
        /** The Media folder the host uploads into. */
        folderId?: string;
      } = {},
    ) => {
      if (pending.current) return true;
      if (!available || !supported) return false;
      const requestId = newMediaIntakeId();
      pending.current = requestId;
      setBusy(true);
      const reply = await host.send("system/media-intake", {
        requestId,
        ...options,
      });
      // A completion can arrive before the acknowledgement. Do not clear a
      // newer request or replace a result that has already been delivered.
      if (reply?.ok === true || pending.current !== requestId) return true;
      pending.current = null;
      setBusy(false);
      // The host could not begin, for example because it lost its
      // credential. Studio uses its own uploader from now on.
      setAvailable(false);
      return false;
    },
    [available, host, supported],
  );

  /**
   * Arms the host's drop target over `element` while a drag from another
   * app is over it. Call from dragenter. Resolves true when the host placed
   * its target: the drop then goes to the host, which uploads it into
   * `folderId`. If WebKit receives a drop itself, it remains the fallback.
   */
  const armDrop = useCallback(
    async (
      element: Element,
      options: { accept?: MediaIntakeKind[]; folderId?: string } = {},
    ) => {
      if (!dropSupported || !available || pending.current) return false;
      // A new DOM dragenter can follow a native exit before its cancellation
      // notification reaches Studio. Always negotiate a fresh target.
      armed.current = null;
      const rect = visibleDropZone(element);
      if (!rect) return false;
      const requestId = newMediaIntakeId().replace(/^mi-/, "md-");
      latestDrop.current = requestId;
      drops.current = [...drops.current, requestId].slice(-MAX_DROP_REQUESTS);
      const reply = await host.send("system/media-drop-target", {
        requestId,
        ...options,
        rect,
      });
      if (reply?.ok !== true) {
        drops.current = drops.current.filter((id) => id !== requestId);
        if (latestDrop.current === requestId) latestDrop.current = null;
        return false;
      }
      // An exit/completion or newer dragenter may precede this reply.
      if (latestDrop.current !== requestId) return false;
      armed.current = { requestId, at: Date.now() };
      return true;
    },
    [available, dropSupported, host],
  );

  /** Whether a drop now belongs to the host's target, not the page. */
  const dropArmed = useCallback(() => isArmed(armed.current), []);

  return { available, busy, request, armDrop, dropArmed };
}

function isArmed(armed: { at: number } | null) {
  return armed !== null && Date.now() - armed.at < DROP_ARM_MS;
}
