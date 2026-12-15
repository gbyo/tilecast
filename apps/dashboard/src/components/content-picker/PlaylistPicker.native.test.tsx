// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { Layout, LayoutSummary, Playlist } from "../../api/types";
import { NativeHostProvider } from "../../native-host/NativeHostProvider";
import { NativePresentationNavigation } from "../../native-presentation/NativePresentationNavigation";
import {
  NativePresentationContext,
  type NativePresentation,
} from "../../native-presentation/presentationContext";
import { PlaylistPicker, type PlaylistPickerProps } from "./PlaylistPicker";
import { PlaylistPickerPresentation } from "./PlaylistPickerPresentation";

type Sent = { version: number; type: string; payload: Record<string, unknown> };

/** What Studio sent the host installed last. */
let sentTypes: string[] = [];

const playlist = (id: string, name: string) =>
  ({
    id,
    name,
    description: "",
    revision: 1,
    itemCount: 3,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  }) as Playlist;

const layout = (id: string, publishedRevision: number) =>
  ({
    id,
    name: "Welcome board",
    description: "",
    draftRevision: publishedRevision + 1,
    publishedRevision,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  }) as LayoutSummary as Layout;

/** The iOS app's main page handler, offering result-bearing presentations. */
function installHost({
  workflows = true,
  openReply = { ok: true, payload: {} },
}: { workflows?: boolean; openReply?: Record<string, unknown> } = {}) {
  const sent: Sent[] = [];
  sentTypes = [];
  const postMessage = vi.fn((message: Sent) => {
    sent.push(structuredClone(message));
    sentTypes.push(message.type);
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
            presentationWorkflows: workflows,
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
  return {
    opened: () =>
      sent
        .filter((message) => message.type === "presentation/open")
        .map((message) => message.payload),
    /** The id of the one presentation Studio opened. */
    openedId() {
      const [open] = sent.filter(
        (message) => message.type === "presentation/open",
      );
      return open?.payload.presentationId;
    },
    end(payload: Record<string, unknown>) {
      act(() => {
        window.tilecastNativeReceiver?.({
          version: 1,
          type: "presentation/ended",
          payload,
        });
      });
    },
  };
}

/** A caller that closes the picker as Studio's pages do. */
function Caller(props: Partial<PlaylistPickerProps>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Choose
      </button>
      <PlaylistPicker
        open={open}
        {...props}
        onConfirm={(choice) => {
          props.onConfirm?.(choice);
          setOpen(false);
        }}
        onClose={() => {
          props.onClose?.();
          setOpen(false);
        }}
      />
    </>
  );
}

/** Opens the picker once the host negotiated, as a page does on a tap. */
async function renderMain(props: Partial<PlaylistPickerProps> = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <NativeHostProvider>
          <NativePresentationNavigation />
          <Caller {...props} />
        </NativeHostProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(sentTypes).toContain("frontend/ready"));
  await userEvent.click(screen.getByRole("button", { name: "Choose" }));
  return { invalidate };
}

function listPlaylists(found: Playlist[]) {
  return vi.spyOn(api, "playlistPage").mockResolvedValue({
    items: found,
    total: found.length,
    page: 1,
    pageSize: 100,
  });
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete window.webkit;
  delete window.tilecastNativeReceiver;
});

describe("PlaylistPicker in the iOS app", () => {
  it("returns a native selection after loading it again from the Server", async () => {
    const host = installHost();
    vi.spyOn(api, "playlist").mockResolvedValue(playlist("lobby", "Lobby"));
    const onConfirm = vi.fn();
    const onCloseComplete = vi.fn();
    const { invalidate } = await renderMain({
      onConfirm,
      onCloseComplete,
      selectedId: "promos",
      confirmLabel: "Use playlist",
    });
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    expect(host.opened()[0]).toMatchObject({
      path: "/__native/modal/playlist-picker",
      result: "playlist-selection",
      input: {
        kinds: ["playlist"],
        selectedId: "promos",
        confirmLabel: "Use playlist",
      },
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    host.end({
      presentationId: host.openedId(),
      outcome: "completed",
      resultType: "playlist-selection",
      value: { kind: "playlist", id: "lobby" },
    });
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith({
        kind: "playlist",
        playlist: expect.objectContaining({ id: "lobby" }) as Playlist,
      }),
    );
    expect(api.playlist).toHaveBeenCalledWith("lobby");
    await waitFor(() => expect(onCloseComplete).toHaveBeenCalledOnce());
    // A picker changes nothing, so the page keeps its queries.
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("loads the published revision of a managed playlist", async () => {
    const host = installHost();
    vi.spyOn(api, "playlist").mockResolvedValue(playlist("pkg", "Package"));
    const onConfirm = vi.fn();
    await renderMain({ onConfirm, includeManaged: true });
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    host.end({
      presentationId: host.openedId(),
      outcome: "completed",
      resultType: "playlist-selection",
      value: { kind: "playlist", id: "pkg", published: true },
    });
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(api.playlist).toHaveBeenCalledWith("pkg", "published");
  });

  it("closes without a choice when the sheet is cancelled", async () => {
    const host = installHost();
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    await renderMain({ onConfirm, onClose });
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    host.end({
      presentationId: host.openedId(),
      outcome: "cancelled",
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("ignores the end of another presentation", async () => {
    const host = installHost();
    const onClose = vi.fn();
    await renderMain({ onClose });
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    host.end({ presentationId: "p-other", outcome: "cancelled" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("applies nothing when the result does not validate", async () => {
    const host = installHost();
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    await renderMain({ onConfirm, onClose });
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    host.end({
      presentationId: host.openedId(),
      outcome: "completed",
      resultType: "playlist-selection",
      value: { kind: "screen", id: "lobby" },
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("explains a Layout that is no longer published", async () => {
    const host = installHost();
    listPlaylists([]);
    vi.spyOn(api, "layoutPage").mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });
    vi.spyOn(api, "layout").mockResolvedValue(layout("board", 0));
    const onConfirm = vi.fn();
    await renderMain({ onConfirm, includeLayouts: true });
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    host.end({
      presentationId: host.openedId(),
      outcome: "completed",
      resultType: "playlist-selection",
      value: { kind: "layout", id: "board" },
    });
    expect(
      await screen.findByText(
        "That choice is no longer available. Choose again.",
      ),
    ).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("shows the web dialog when the host cannot present it", async () => {
    const host = installHost({
      openReply: { ok: false, error: { code: "unavailable" } },
    });
    listPlaylists([playlist("lobby", "Lobby")]);
    await renderMain();
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("shows nothing behind a sheet that is already open", async () => {
    const host = installHost({
      openReply: {
        ok: false,
        error: { code: "unavailable", reason: "busy" },
      },
    });
    const onClose = vi.fn();
    await renderMain({ onClose });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(host.opened()).toHaveLength(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps the web dialog for a caller that works while it is open", async () => {
    const host = installHost();
    listPlaylists([playlist("lobby", "Lobby")]);
    await renderMain({ confirming: false });
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(host.opened()).toHaveLength(0);
  });

  it("keeps the web dialog for a host without results", async () => {
    const host = installHost({ workflows: false });
    listPlaylists([playlist("lobby", "Lobby")]);
    await renderMain();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(host.opened()).toHaveLength(0);
  });
});

function renderPresentation(input: unknown, resultType = "playlist-selection") {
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
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <NativePresentationContext.Provider value={presentation}>
        <PlaylistPickerPresentation />
      </NativePresentationContext.Provider>
    </QueryClientProvider>,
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

describe("PlaylistPickerPresentation", () => {
  it("returns the chosen playlist from the primary action", async () => {
    listPlaylists([playlist("lobby", "Lobby"), playlist("promos", "Promos")]);
    const sheet = renderPresentation({
      kinds: ["playlist"],
      title: "Choose a zone playlist",
      confirmLabel: "Add to zone",
    });
    await waitFor(() =>
      expect(sheet.lastHeader()).toMatchObject({
        title: "Choose a zone playlist",
        navigation: "cancel",
        actions: [
          {
            id: "confirm",
            role: "primary",
            label: "Add to zone",
            disabled: true,
          },
        ],
      }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: /Promos/ }),
    );
    await waitFor(() =>
      expect(sheet.lastHeader()?.actions?.[0]?.disabled).toBe(false),
    );
    sheet.act("confirm");
    await waitFor(() =>
      expect(sheet.complete).toHaveBeenCalledWith("playlist-selection", {
        kind: "playlist",
        id: "promos",
      }),
    );
  });

  it("refuses input it does not understand", () => {
    renderPresentation({ kinds: ["screen"] });
    expect(
      screen.getByText("This picker could not open. Close it and try again."),
    ).toBeInTheDocument();
  });

  it("refuses to open without a caller awaiting a selection", () => {
    renderPresentation({ kinds: ["playlist"] }, "");
    expect(
      screen.getByText("This picker could not open. Close it and try again."),
    ).toBeInTheDocument();
  });

  it("stays open and says so when the host refuses the result", async () => {
    listPlaylists([playlist("lobby", "Lobby")]);
    const sheet = renderPresentation({
      kinds: ["playlist"],
      selectedId: "lobby",
    });
    sheet.complete.mockResolvedValue(false);
    await screen.findByRole("button", { name: /Lobby/ });
    sheet.act("confirm");
    expect(
      await screen.findByText(
        "Your choice could not be returned. Try again, or cancel.",
      ),
    ).toBeInTheDocument();
    expect(sheet.close).not.toHaveBeenCalled();
  });
});
