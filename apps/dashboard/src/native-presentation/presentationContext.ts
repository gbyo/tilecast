import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import type {
  PresentationHeader,
  PresentationInput,
  PresentationSize,
} from "@/native-host/protocol";
import type {
  PresentationResultType,
  PresentationResultValue,
} from "./presentationResults";

/**
 * What a route below /__native/modal can ask of the native presentation that
 * shows it. Every operation is generic: the app never learns what the
 * presentation is.
 */
export type NativePresentation = {
  presentationId: string;
  /**
   * The bounded input the caller sent, relayed unchanged by the host. Treat
   * it as untrusted: validate it before use.
   */
  input: PresentationInput | null;
  /** The result the caller awaits, or null when it awaits none. */
  resultType: PresentationResultType | null;
  /**
   * Returns the result and ends the presentation. Resolves false when the
   * caller awaits another result, the value does not validate, a result was
   * already returned, or the host refused it; the sheet then stays open.
   */
  complete<Type extends PresentationResultType>(
    type: Type,
    value: PresentationResultValue<Type>,
  ): Promise<boolean>;
  /** Replaces the native chrome. A header is always a complete snapshot. */
  update(chrome: PresentationChrome): void;
  /** Dismisses the native sheet. */
  close(): void;
  /** Dismisses the sheet, then the main Studio page navigates to path. */
  navigate(path: string): void;
  /** Receives native header actions; returns an unsubscribe function. */
  onAction(handler: (actionId: string) => void): () => void;
  /** A dialog inside the presentation needs the whole sheet. */
  requestFullSize(): void;
};

export type PresentationChrome = {
  header?: PresentationHeader;
  size?: PresentationSize;
  dismissible?: boolean;
};

export const NativePresentationContext =
  createContext<NativePresentation | null>(null);

/** The presentation showing this route, or null outside one. */
export function useNativePresentation() {
  return useContext(NativePresentationContext);
}

/**
 * Describes the native chrome of the presentation showing this route. It
 * sends a new snapshot whenever the description changes, and hands header
 * action ids to onAction. Inert outside a presentation.
 */
export function usePresentationChrome(
  chrome: PresentationChrome,
  onAction?: (actionId: string) => void,
) {
  const presentation = useNativePresentation();
  const json = JSON.stringify(chrome);
  const current = useRef({ header: chrome.header, onAction });
  useLayoutEffect(() => {
    current.current = { header: chrome.header, onAction };
  });

  useEffect(() => {
    presentation?.update(JSON.parse(json) as PresentationChrome);
  }, [presentation, json]);

  useEffect(
    () =>
      presentation?.onAction((actionId) => {
        const { header, onAction } = current.current;
        const action = [
          ...(header?.actions ?? []),
          ...(header?.menu ?? []),
        ].find((item) => item.id === actionId);
        // Navigation actions are not in the action list. The app reports
        // cancel only for a presentation that is not dismissible, so Studio
        // decides, for example by asking before it discards changes.
        if (
          (actionId === "back" || actionId === "cancel") &&
          header?.navigation === actionId
        ) {
          onAction?.(actionId);
          return;
        }
        // Older hosts may not render the optional state, and an action
        // already in flight can arrive after Studio disabled it.
        if (action && !action.disabled && !action.busy) {
          onAction?.(actionId);
        }
      }),
    [presentation],
  );
}

/**
 * Rendered inside Studio's dialog popups, which mount only while a dialog
 * is open. A dialog inside a compact presentation would be clipped, so the
 * sheet grows to full height. Presentations do not stack native sheets; the
 * dialog renders in the presentation page, as in a browser.
 */
export function GrowNativePresentation() {
  const presentation = useNativePresentation();
  useEffect(() => {
    presentation?.requestFullSize();
  }, [presentation]);
  return null;
}
