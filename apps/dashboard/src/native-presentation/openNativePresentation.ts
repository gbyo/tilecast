import { useCallback, useRef } from "react";
import {
  useNativeHost,
  type NativeHost,
} from "@/native-host/NativeHostProvider";
import {
  isPresentationPath,
  PRESENTATION_ROOT,
  type PresentationSize,
} from "@/native-host/protocol";

export type NativePresentationRequest = {
  /** A route below /__native/modal. */
  path: string;
  /** Already localized. The native header shows it until the page updates it. */
  title: string;
  subtitle?: string;
  size?: PresentationSize;
  dismissible?: boolean;
};

/** A presentation route: the reserved root and URL-encoded segments. */
export function presentationPath(...segments: string[]) {
  return [PRESENTATION_ROOT, ...segments.map(encodeURIComponent)].join("/");
}

/**
 * A fresh opaque presentation id. getRandomValues, unlike randomUUID, also
 * works on a plain-HTTP local network installation.
 */
export function newPresentationId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `p-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function hostPresents(host: NativeHost) {
  return (
    host.status === "ready" &&
    host.context === "main" &&
    host.capabilities.nativePresentations
  );
}

// Shared by the main page's callers so simultaneous actions cannot race
// each other and put a browser fallback behind the newly opened native sheet.
const opening = new WeakSet<NativeHost>();

/**
 * True when a native host negotiated presentations. Unlike the function
 * useOpenNativePresentation returns, it answers synchronously. Use it where
 * the browser path needs the click itself, such as window.open, which a
 * browser blocks after an await.
 */
export function useNativePresentationAvailable() {
  return hostPresents(useNativeHost());
}

/**
 * Returns a function that asks a native host to present a route in a native
 * sheet. It resolves true when the host accepted or an open is already
 * pending; the caller then shows nothing itself. Otherwise the initiating
 * caller shows its normal web dialog, which stays the permanent browser path:
 *
 *   if (!(await openNativePresentation(request))) setDialogOpen(true);
 */
export function useOpenNativePresentation() {
  const host = useNativeHost();
  return useCallback(
    async (request: NativePresentationRequest) => {
      if (!hostPresents(host) || !isPresentationPath(request.path)) {
        return false;
      }
      if (opening.has(host)) return true;
      opening.add(host);
      try {
        const reply = await host.send("presentation/open", {
          presentationId: newPresentationId(),
          ...request,
        });
        return reply?.ok === true;
      } finally {
        opening.delete(host);
      }
    },
    [host],
  );
}

/** Open a route-backed workflow, keeping the web fallback synchronous when
 * no native presentation is available. Only one open request may be pending
 * for this caller; a second tap must not open a web dialog over its sheet.
 */
export function useOpenNativeWorkflow() {
  const available = useNativePresentationAvailable();
  const open = useOpenNativePresentation();
  const pending = useRef(false);
  return useCallback(
    (request: NativePresentationRequest, fallback: () => void) => {
      if (!available) {
        fallback();
        return;
      }
      if (pending.current) return;
      pending.current = true;
      void open(request)
        .then((accepted) => {
          if (!accepted) fallback();
        })
        .finally(() => {
          pending.current = false;
        });
    },
    [available, open],
  );
}
