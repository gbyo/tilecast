import { act, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { vi } from "vitest";
import {
  NativePresentationContext,
  type NativePresentation,
} from "../native-presentation/presentationContext";

type Sent = { version: number; type: string; payload: Record<string, unknown> };

/**
 * Test-only: the iOS app's main page handler, offering result-bearing
 * presentations. Replies to presentation/open with openReply.
 */
export function installResultHost({
  openReply = { ok: true, payload: {} },
}: { openReply?: Record<string, unknown> } = {}) {
  const sent: Sent[] = [];
  const postMessage = vi.fn((message: Sent) => {
    sent.push(structuredClone(message));
    if (message.type === "config/get") {
      return Promise.resolve({
        version: 1,
        ok: true,
        payload: {
          protocolVersion: 1,
          context: "main",
          capabilities: {
            nativeNavigation: true,
            authLifecycle: false,
            nativePresentations: true,
            presentationWorkflows: true,
          },
        },
      });
    }
    if (message.type === "presentation/open") {
      return Promise.resolve({ version: 1, ...openReply });
    }
    return Promise.resolve({ version: 1, ok: true, payload: {} });
  });
  window.webkit = { messageHandlers: { tilecastNative: { postMessage } } };
  const opened = () =>
    sent
      .filter((message) => message.type === "presentation/open")
      .map((message) => message.payload);
  return {
    /** Studio finished negotiating with the host. */
    ready: () => sent.some((message) => message.type === "frontend/ready"),
    opened,
    /** Ends the one presentation Studio opened. */
    end(payload: Record<string, unknown>) {
      act(() => {
        window.tilecastNativeReceiver?.({
          version: 1,
          type: "presentation/ended",
          payload: { presentationId: opened()[0]?.presentationId, ...payload },
        });
      });
    },
  };
}

/** Test-only: removes the host installResultHost installed. */
export function removeResultHost() {
  delete window.webkit;
  delete window.tilecastNativeReceiver;
}

/**
 * Test-only: renders a presentation route inside a fake native presentation
 * with the given input and awaited result type.
 */
export function renderInPresentation(
  route: ReactNode,
  input: unknown,
  resultType: string,
  wrap: (node: ReactNode) => ReactNode = (node) => node,
) {
  const handlers = new Set<(id: string) => void>();
  const complete = vi.fn(() => Promise.resolve(true));
  const update = vi.fn<NativePresentation["update"]>();
  const close = vi.fn();
  const presentation: NativePresentation = {
    presentationId: "p-1",
    input: input as NativePresentation["input"],
    resultType: resultType as NativePresentation["resultType"],
    complete,
    update,
    close,
    navigate: vi.fn(),
    onAction: (handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    requestFullSize: vi.fn(),
  };
  render(
    wrap(
      <NativePresentationContext.Provider value={presentation}>
        {route}
      </NativePresentationContext.Provider>,
    ),
  );
  return {
    complete,
    close,
    lastHeader: () => update.mock.lastCall?.[0].header,
    act: (id: string) =>
      act(() => {
        for (const handler of handlers) handler(id);
      }),
  };
}
