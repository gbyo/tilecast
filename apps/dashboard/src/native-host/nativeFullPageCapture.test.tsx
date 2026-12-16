// @vitest-environment jsdom

import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useRef } from "react";
import {
  createMemoryRouter,
  RouterProvider,
  useLocation,
  useNavigate,
  type RouteObject,
} from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativeHostProvider } from "./NativeHostProvider";
import {
  CAPTURE_RESTORE_MS,
  useNativeFullPageCapture,
} from "./useNativeFullPageCapture";

type Sent = { type: string; payload: Record<string, unknown> };

function installNativeHost({ fullPageCapture = true } = {}) {
  const sent: Sent[] = [];
  const postMessage = vi.fn((message: Sent) => {
    sent.push(structuredClone(message));
    if (message.type === "config/get") {
      return Promise.resolve({
        version: 1,
        ok: true,
        payload: { protocolVersion: 1, capabilities: { fullPageCapture } },
      });
    }
    return Promise.resolve({ version: 1, ok: true, payload: {} });
  });
  window.webkit = { messageHandlers: { tilecastNative: { postMessage } } };
  return {
    sent,
    prepared: () =>
      sent
        .filter((message) => message.type === "capture/prepared")
        .map((message) => message.payload),
  };
}

function deliver(type: string, captureId: string) {
  let accepted = false;
  act(() => {
    accepted =
      window.tilecastNativeReceiver?.({
        version: 1,
        type,
        payload: { captureId },
      }) === true;
  });
  return accepted;
}

/** jsdom has no layout: give the elements the sizes a phone would. */
function layOut(documentHeight: number) {
  const root = document.documentElement;
  Object.defineProperty(root, "scrollHeight", {
    configurable: true,
    get: () => documentHeight,
  });
  Object.defineProperty(root, "clientWidth", {
    configurable: true,
    get: () => 393,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    value: 852,
  });
  const scroller = document.querySelector<HTMLElement>("[data-testid=table]")!;
  Object.defineProperty(scroller, "scrollHeight", {
    configurable: true,
    value: 900,
  });
  Object.defineProperty(scroller, "clientHeight", {
    configurable: true,
    value: 300,
  });
}

function Shell() {
  const location = useLocation();
  const navigate = useNavigate();
  const viewport = useRef<HTMLDivElement>(null);
  useNativeFullPageCapture(routes, location.pathname, viewport);
  return (
    <div id="studio-content" ref={viewport} data-testid="viewport">
      <div data-testid="table" style={{ overflowY: "auto", height: 300 }}>
        rows
      </div>
      <div data-testid="header" style={{ position: "sticky", top: 0 }}>
        header
      </div>
      <button type="button" onClick={() => void navigate("/settings/users")}>
        leave
      </button>
    </div>
  );
}

const routes: RouteObject[] = [
  { path: "/activity", element: <Shell />, handle: { fullPageCapture: true } },
  { path: "/settings/users", element: <Shell /> },
];

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <NativeHostProvider>
        <RouterProvider router={router} />
      </NativeHostProvider>
    </QueryClientProvider>,
  );
  return { router, queryClient };
}

async function ready() {
  await waitFor(() => expect(window.tilecastNativeReceiver).toBeDefined());
  // The host negotiated: the capture subscription is in place.
  await act(async () => {});
}

const capturing = () =>
  document.documentElement.hasAttribute("data-full-page-capture");

describe("full-page capture for a native host", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 0),
    );
    vi.stubGlobal("scrollTo", vi.fn());
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete window.webkit;
    document.documentElement.removeAttribute("data-full-page-capture");
  });

  it("lays a qualified page out as one document and restores it at capture/end", async () => {
    const host = installNativeHost();
    renderAt("/activity");
    await ready();
    layOut(4210);
    const viewport = document.querySelector<HTMLElement>("#studio-content")!;
    viewport.scrollTop = 600;
    const nested = document.querySelector<HTMLElement>("[data-testid=table]")!;
    nested.scrollTop = 125;
    nested.scrollLeft = 34;

    expect(deliver("capture/prepare", "cap-1")).toBe(true);
    await waitFor(() => expect(host.prepared()).toHaveLength(1));

    const [answer] = host.prepared();
    expect(answer).toMatchObject({
      captureId: "cap-1",
      outcome: "ready",
      width: 393,
      height: 4210,
      visibleRect: { x: 0, width: 393, height: 852 },
    });
    expect(capturing()).toBe(true);
    expect(
      document
        .querySelector("[data-testid=table]")
        ?.hasAttribute("data-capture-expand"),
    ).toBe(true);
    expect(
      document
        .querySelector("[data-testid=header]")
        ?.hasAttribute("data-capture-static"),
    ).toBe(true);

    nested.scrollTop = 0;
    nested.scrollLeft = 0;
    expect(deliver("capture/end", "cap-1")).toBe(true);
    expect(capturing()).toBe(false);
    expect(document.querySelector("[data-capture-expand]")).toBeNull();
    expect(document.querySelector("[data-capture-static]")).toBeNull();
    expect(viewport.scrollTop).toBe(600);
    expect(nested.scrollTop).toBe(125);
    expect(nested.scrollLeft).toBe(34);
  });

  it("refuses a page that does not offer a capture", async () => {
    const host = installNativeHost();
    renderAt("/settings/users");
    await ready();
    layOut(2000);
    deliver("capture/prepare", "cap-1");
    await waitFor(() =>
      expect(host.prepared()).toEqual([
        { captureId: "cap-1", outcome: "refused", reason: "unsupported" },
      ]),
    );
    expect(capturing()).toBe(false);
  });

  it("refuses a document taller than the limit instead of cutting it off", async () => {
    const host = installNativeHost();
    renderAt("/activity");
    await ready();
    layOut(14_401);
    deliver("capture/prepare", "cap-1");
    await waitFor(() =>
      expect(host.prepared()).toEqual([
        { captureId: "cap-1", outcome: "refused", reason: "too-large" },
      ]),
    );
    expect(capturing()).toBe(false);
  });

  it("refuses while a dialog shows over the page", async () => {
    const host = installNativeHost();
    renderAt("/activity");
    await ready();
    layOut(2000);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    deliver("capture/prepare", "cap-1");
    await waitFor(() =>
      expect(host.prepared()).toEqual([
        { captureId: "cap-1", outcome: "refused", reason: "not-ready" },
      ]),
    );
    dialog.remove();
  });

  it("answers busy to a second capture and ignores the end of another", async () => {
    const host = installNativeHost();
    renderAt("/activity");
    await ready();
    layOut(2000);
    deliver("capture/prepare", "cap-1");
    await waitFor(() => expect(host.prepared()).toHaveLength(1));
    deliver("capture/prepare", "cap-2");
    await waitFor(() => expect(host.prepared()).toHaveLength(2));
    expect(host.prepared()[1]).toEqual({
      captureId: "cap-2",
      outcome: "refused",
      reason: "busy",
    });
    deliver("capture/end", "cap-2");
    expect(capturing()).toBe(true);
    deliver("capture/end", "cap-1");
    expect(capturing()).toBe(false);
  });

  it("restores its layout on navigation and after a while without capture/end", async () => {
    const host = installNativeHost();
    const { router } = renderAt("/activity");
    await ready();
    layOut(2000);
    deliver("capture/prepare", "cap-1");
    await waitFor(() => expect(host.prepared()).toHaveLength(1));
    await act(() => router.navigate("/settings/users"));
    expect(capturing()).toBe(false);
    expect(host.prepared()[1]).toEqual({
      captureId: "cap-1",
      outcome: "refused",
      reason: "not-ready",
    });

    await act(() => router.navigate("/activity"));
    layOut(2000);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    deliver("capture/prepare", "cap-2");
    await waitFor(() => expect(host.prepared()).toHaveLength(3));
    expect(capturing()).toBe(true);
    act(() => {
      vi.advanceTimersByTime(CAPTURE_RESTORE_MS);
    });
    expect(capturing()).toBe(false);
  });

  it("does not answer a host that did not offer the capability", async () => {
    installNativeHost({ fullPageCapture: false });
    renderAt("/activity");
    await ready();
    expect(deliver("capture/prepare", "cap-1")).toBe(false);
    expect(capturing()).toBe(false);
  });
});
