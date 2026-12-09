import { useCallback, useEffect, useRef } from "react";
import {
  useNativeHost,
  type NativeHost,
} from "@/native-host/NativeHostProvider";
import {
  isBoundedObject,
  isPresentationPath,
  MAX_PRESENTATION_INPUT_BYTES,
  PRESENTATION_ROOT,
  type NativeReply,
  type PresentationInput,
  type PresentationSize,
} from "@/native-host/protocol";
import {
  parsePresentationResult,
  type PresentationResultType,
  type PresentationResultValue,
} from "./presentationResults";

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

/** The host refused because another presentation shows or is leaving. */
function isBusy(reply: NativeReply | null) {
  return reply?.ok === false && reply.error.reason === "busy";
}

// Presentations that change nothing on the Server. The main page does not
// refetch its queries when one of them ends.
const readOnlyPresentations = new Set<string>();

/** Whether the presentation that ended was opened as read-only. Once. */
export function consumeReadOnlyPresentation(presentationId: string) {
  return readOnlyPresentations.delete(presentationId);
}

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
        // A busy host already shows a sheet in front of this page.
        return reply?.ok === true || isBusy(reply);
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

export type NativePresentationResultRequest<
  Type extends PresentationResultType,
> = NativePresentationRequest & {
  /** The result the caller awaits. */
  result: Type;
  /** Bounded input for the route: identifiers and options, never a draft. */
  input?: PresentationInput;
  /** The presentation changes nothing on the Server. */
  readOnly?: boolean;
};

/**
 * How a result-bearing presentation ended. unavailable: show the web
 * fallback. busy: another sheet is in front of this page, so show nothing.
 * failed: the presentation could not show its content, or its result did not
 * validate. A caller applies nothing unless the status is completed.
 */
export type NativePresentationOutcome<Type extends PresentationResultType> =
  | { status: "completed"; value: PresentationResultValue<Type> }
  | { status: "cancelled" | "failed" | "unavailable" | "busy" };

function hostReturnsResults(host: NativeHost) {
  return hostPresents(host) && host.capabilities.presentationWorkflows === true;
}

/**
 * True when a native host can return a presentation's result to this page.
 * Synchronous, for callers that choose their path during a click.
 */
export function useNativePresentationResultsAvailable() {
  return hostReturnsResults(useNativeHost());
}

/**
 * Returns a function that presents a route natively and resolves, exactly
 * once, with how it ended. The result is validated against its result type
 * here as well as in the presentation page, and it belongs only to the
 * presentation this call opened. A caller that unmounts, or a host that
 * changes, settles every pending request as cancelled, and a late result is
 * then ignored.
 *
 *   const outcome = await openForResult({ ..., result: "playlist-selection" });
 *   if (outcome.status === "unavailable") setDialogOpen(true);
 *   if (outcome.status === "completed") apply(outcome.value);
 */
export function useOpenNativePresentationForResult() {
  const host = useNativeHost();
  const pending = useRef(new Set<() => void>());
  useEffect(() => {
    const requests = pending.current;
    return () => {
      for (const cancel of [...requests]) cancel();
    };
  }, [host]);
  return useCallback(
    <Type extends PresentationResultType>({
      result,
      input,
      readOnly = false,
      ...request
    }: NativePresentationResultRequest<Type>): Promise<
      NativePresentationOutcome<Type>
    > => {
      if (
        !hostReturnsResults(host) ||
        !isPresentationPath(request.path) ||
        (input !== undefined &&
          !isBoundedObject(input, MAX_PRESENTATION_INPUT_BYTES))
      ) {
        return Promise.resolve({ status: "unavailable" });
      }
      if (opening.has(host)) return Promise.resolve({ status: "busy" });
      const presentationId = newPresentationId();
      return new Promise((resolve) => {
        let settled = false;
        const settle = (outcome: NativePresentationOutcome<Type>) => {
          if (settled) return;
          settled = true;
          off();
          pending.current.delete(cancel);
          resolve(outcome);
        };
        const cancel = () => {
          readOnlyPresentations.delete(presentationId);
          settle({ status: "cancelled" });
        };
        // Subscribed before the open: the end can follow its reply at once.
        const off = host.subscribe("presentation/ended", (ended) => {
          if (ended.presentationId !== presentationId) return false;
          if (ended.outcome !== "completed") {
            settle({ status: ended.outcome });
            return true;
          }
          const value =
            ended.resultType === result
              ? parsePresentationResult(result, ended.value)
              : null;
          settle(value ? { status: "completed", value } : { status: "failed" });
          return true;
        });
        pending.current.add(cancel);
        if (readOnly) readOnlyPresentations.add(presentationId);
        opening.add(host);
        host
          .send("presentation/open", {
            presentationId,
            ...request,
            ...(input !== undefined ? { input } : {}),
            result,
          })
          .then(
            (reply) => {
              if (reply?.ok === true) return;
              readOnlyPresentations.delete(presentationId);
              settle({ status: isBusy(reply) ? "busy" : "unavailable" });
            },
            () => settle({ status: "unavailable" }),
          )
          .finally(() => opening.delete(host));
      });
    },
    [host],
  );
}
