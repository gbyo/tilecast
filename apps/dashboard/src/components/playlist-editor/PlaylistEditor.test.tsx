// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Link, createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { LayoutSummary, Playlist } from "../../api/types";
import * as authModule from "../../auth/AuthProvider";
import { playlistKeys } from "../../data/playlists";
import { toast } from "../ui/toast";
import { PlaylistEditorPage } from "./PlaylistEditor";
import { builtinCapabilities } from "../../test/capabilities";

const defaultMatchMedia = window.matchMedia.bind(window);

// The desktop sequence and inspector panes render inside Base UI ScrollAreas,
// whose viewport probes this jsdom-missing API. It stays scoped to this file
// so other suites keep their menu and modal timing.
if (typeof Element.prototype.getAnimations !== "function") {
  Element.prototype.getAnimations = () => [];
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.matchMedia = defaultMatchMedia;
});

function playlist(): Playlist {
  const items = [
    {
      id: "item-a",
      assetId: "asset-a",
      position: 0,
      durationMs: 10_000,
      fitMode: "contain" as const,
      transition: "none" as const,
      audioEnabled: false,
      volume: 1,
      deliveryPolicy: "download" as const,
      assetName: "Alpha",
      assetType: "image" as const,
      assetStatus: "ready" as const,
      thumbnailUrl: "https://example.com/a.png",
    },
    {
      id: "item-b",
      assetId: "asset-b",
      position: 1,
      durationMs: 10_000,
      fitMode: "contain" as const,
      transition: "none" as const,
      audioEnabled: false,
      volume: 1,
      deliveryPolicy: "download" as const,
      assetName: "Beta",
      assetType: "image" as const,
      assetStatus: "ready" as const,
      thumbnailUrl: "https://example.com/b.png",
    },
  ];
  return {
    id: "p1",
    name: "Lobby loop",
    description: "",
    revision: 3,
    draftRevision: 3,
    publishedRevision: 2,
    hasUnpublishedChanges: true,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    items,
    itemCount: 2,
    warnings: [],
    layoutUsage: [{ id: "l1", name: "Lobby Split", published: true }],
    usage: { screens: [], schedules: [], campaigns: [] },
    sourceType: "static",
  };
}

function mockServer(overrides: Partial<Playlist> = {}, canReadWidgets = true) {
  vi.spyOn(authModule, "useAuth").mockReturnValue({
    status: {
      authenticated: true,
      setupRequired: false,
      user: { id: "u1", name: "Owner", username: "owner", role: "owner" },
      capabilities: builtinCapabilities("owner").filter(
        (capability) => canReadWidgets || capability !== "widget.read",
      ),
      csrfToken: "token",
    },
    isLoading: false,
  } as unknown as ReturnType<typeof authModule.useAuth>);
  vi.spyOn(api, "playlist").mockResolvedValue({ ...playlist(), ...overrides });
  vi.spyOn(api, "layoutPage").mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 100,
  });
  vi.spyOn(api, "contentTags").mockResolvedValue([]);
  vi.spyOn(api, "packagePlaylists").mockResolvedValue([]);
}

const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderEditor(client = newClient()) {
  const router = createMemoryRouter(
    [{ path: "/playlists/:id", element: <PlaylistEditorPage /> }],
    { initialEntries: ["/playlists/p1"] },
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function mockDesktop() {
  if (!("ResizeObserver" in window)) {
    (window as unknown as Record<string, unknown>).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  window.matchMedia = (query: string) => ({
    matches:
      query === "(min-width: 1024px)" ||
      query === "(any-hover: hover) and (any-pointer: fine)",
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  });
}

function openMore() {
  fireEvent.click(
    screen.getByRole("button", { name: "More playlist actions" }),
  );
}

const publication = {
  submission: {
    id: "66666666-6666-4666-8666-666666666666",
    contentType: "playlist",
    contentId: "playlist-1",
    workingRevision: 3,
    snapshot: {},
    snapshotSha256: "c".repeat(64),
    submittedAt: "2026-07-30T11:00:00Z",
    status: "published",
    reviewRequired: false,
    allowSelfApproval: true,
    newerWorkingDraft: false,
    affectedScreenCount: 0,
    affectedLocationCount: 0,
  },
  published: {},
} as const;

describe("PlaylistEditor panes", () => {
  it("gives the timeline the full width until an item is selected", async () => {
    mockDesktop();
    mockServer();
    renderEditor();

    const group = await screen.findByRole("group", {
      name: "Playlist sequence and inspector",
    });
    // No placeholder inspector pane is reserved while nothing is selected.
    expect(group.querySelectorAll("[data-panel]")).toHaveLength(1);
    expect(
      screen.queryByRole("complementary", { name: "Item inspector" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Nothing is selected/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Inspect Alpha" }));
    expect(
      await screen.findByRole("complementary", { name: "Item inspector" }),
    ).toBeInTheDocument();
    expect(group.querySelectorAll("[data-panel]")).toHaveLength(2);
    // Inline on desktop: no dialog takes over the screen.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Switching the selection keeps the same pane open for the new item.
    fireEvent.click(screen.getByRole("button", { name: "Inspect Beta" }));
    expect(
      await screen.findByRole("heading", { name: "Beta" }),
    ).toBeInTheDocument();
    expect(group.querySelectorAll("[data-panel]")).toHaveLength(2);

    fireEvent.click(
      screen.getByRole("button", { name: "Close item inspector" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("complementary", { name: "Item inspector" }),
      ).not.toBeInTheDocument(),
    );
    expect(group.querySelectorAll("[data-panel]")).toHaveLength(1);
  });

  it("keeps a compact header without duplicating the Studio breadcrumb", async () => {
    mockDesktop();
    mockServer();
    renderEditor();

    expect(
      await screen.findByRole("heading", { level: 1, name: "Lobby loop" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Playlists" }),
    ).not.toBeInTheDocument();
    // One publication state, never "Draft" beside "Unpublished changes".
    expect(screen.getByText("Unpublished changes")).toBeInTheDocument();
    expect(screen.queryByText("Draft")).not.toBeInTheDocument();
    expect(screen.getByText("2 items · 0:20")).toBeInTheDocument();
  });

  it("applies rapid reorders immediately and persists them in order", async () => {
    mockDesktop();
    mockServer();

    const pending: Array<{
      itemIds: string[];
      resolve: (playlist: Playlist) => void;
    }> = [];
    const reorder = vi
      .spyOn(api, "reorderPlaylist")
      .mockImplementation((_id, itemIds) => {
        return new Promise<Playlist>((resolve) => {
          pending.push({ itemIds, resolve });
        });
      });

    const responseFor = (itemIds: string[]) => {
      const result = playlist();
      const byId = new Map(result.items.map((item) => [item.id, item]));
      return {
        ...result,
        items: itemIds.map((itemId, position) => ({
          ...byId.get(itemId)!,
          position,
        })),
      };
    };
    const visibleOrder = () =>
      Array.from(document.querySelectorAll("[data-playlist-item]")).map(
        (element) => element.getAttribute("data-playlist-item"),
      );

    renderEditor();
    await screen.findByRole("button", { name: "Inspect Alpha" });

    fireEvent.keyDown(screen.getByRole("button", { name: "Inspect Alpha" }), {
      key: "ArrowDown",
      altKey: true,
    });
    await waitFor(() => expect(visibleOrder()).toEqual(["item-b", "item-a"]));
    expect(reorder).toHaveBeenCalledTimes(1);
    expect(reorder).toHaveBeenLastCalledWith(
      "p1",
      ["item-b", "item-a"],
      "token",
    );

    // Reorder again before the first request returns. The UI should use the
    // optimistic order immediately, while the server writes remain serialized.
    fireEvent.keyDown(screen.getByRole("button", { name: "Inspect Alpha" }), {
      key: "ArrowUp",
      altKey: true,
    });
    await waitFor(() => expect(visibleOrder()).toEqual(["item-a", "item-b"]));
    expect(reorder).toHaveBeenCalledTimes(1);

    pending[0]!.resolve(responseFor(pending[0]!.itemIds));
    await waitFor(() => expect(reorder).toHaveBeenCalledTimes(2));
    expect(reorder).toHaveBeenLastCalledWith(
      "p1",
      ["item-a", "item-b"],
      "token",
    );
    // The stale first response must not snap the second optimistic move back.
    expect(visibleOrder()).toEqual(["item-a", "item-b"]);

    pending[1]!.resolve(responseFor(pending[1]!.itemIds));
    await waitFor(() => expect(visibleOrder()).toEqual(["item-a", "item-b"]));
  });

  it("restores order and usable focus when a reorder fails", async () => {
    mockDesktop();
    mockServer();
    let reject: (error: Error) => void = () => {};
    vi.spyOn(api, "reorderPlaylist").mockImplementation(
      () =>
        new Promise((_resolve, rejectRequest) => {
          reject = rejectRequest;
        }),
    );
    renderEditor();
    const inspect = await screen.findByRole("button", {
      name: "Inspect Alpha",
    });
    inspect.focus();
    fireEvent.keyDown(inspect, { key: "ArrowDown", altKey: true });
    const order = () =>
      Array.from(document.querySelectorAll("[data-playlist-item]")).map((row) =>
        row.getAttribute("data-playlist-item"),
      );
    await waitFor(() => expect(order()).toEqual(["item-b", "item-a"]));
    expect(inspect).toHaveFocus();
    reject(new Error("Offline"));
    await waitFor(() => expect(order()).toEqual(["item-a", "item-b"]));
    expect(inspect).toHaveFocus();
  });

  it("does not offer managed presentation composition without widget.read", async () => {
    mockDesktop();
    mockServer({}, false);
    renderEditor();
    fireEvent.click(
      await screen.findByRole("button", { name: "More ways to add" }),
    );
    expect(
      await screen.findByRole("menuitem", { name: "Media or Widget" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("menuitem", { name: /managed presentation/i }),
    ).toBeNull();
  });

  it("puts playback defaults in a compact authoring bar and reports bulk changes with a toast", async () => {
    mockDesktop();
    mockServer();
    const add = vi.spyOn(toast, "add");
    const bulk = vi
      .spyOn(api, "bulkUpdatePlaylistItems")
      .mockResolvedValue(playlist());
    renderEditor();

    const bar = await screen.findByRole("toolbar", {
      name: "Playlist authoring",
    });
    expect(
      within(bar).getByRole("button", { name: "Add content" }),
    ).toBeInTheDocument();
    expect(
      within(bar).getByRole("combobox", { name: "Playlist transition" }),
    ).toBeInTheDocument();
    const duration = within(bar).getByLabelText(
      "Playlist image duration in seconds",
    );
    expect(duration).toHaveValue(10);
    expect(
      screen.queryByRole("heading", { name: "Playback defaults" }),
    ).not.toBeInTheDocument();

    fireEvent.change(duration, { target: { value: "12" } });
    fireEvent.blur(duration);
    await waitFor(() =>
      expect(bulk).toHaveBeenCalledWith("p1", { durationMs: 12_000 }, "token"),
    );
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Image durations set to 12 seconds.",
        }),
      ),
    );
    // The result is transient: nothing is inserted above the timeline.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps a half-typed image duration when the editor re-renders", async () => {
    mockDesktop();
    mockServer();
    const client = newClient();
    renderEditor(client);

    const bar = await screen.findByRole("toolbar", {
      name: "Playlist authoring",
    });
    const duration = within(bar).getByLabelText(
      "Playlist image duration in seconds",
    );
    fireEvent.change(duration, { target: { value: "12" } });
    // Any parent render rebuilds the summary object, here a selection change.
    fireEvent.click(await screen.findByText("Alpha"));
    await screen.findAllByText("Beta");
    expect(
      within(bar).getByLabelText("Playlist image duration in seconds"),
    ).toHaveValue(12);
  });

  it("restores the saved image duration when a cleared draft is blurred", async () => {
    mockDesktop();
    mockServer();
    const bulk = vi.spyOn(api, "bulkUpdatePlaylistItems");
    renderEditor();

    const bar = await screen.findByRole("toolbar", {
      name: "Playlist authoring",
    });
    const duration = within(bar).getByLabelText(
      "Playlist image duration in seconds",
    );
    expect(duration).toHaveValue(10);
    fireEvent.change(duration, { target: { value: "" } });
    fireEvent.blur(duration);
    expect(duration).toHaveValue(10);
    expect(bulk).not.toHaveBeenCalled();
  });

  it("offers Layouts beside the primary add action", async () => {
    mockDesktop();
    mockServer();
    renderEditor();

    fireEvent.click(
      await screen.findByRole("button", { name: "More ways to add" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Published Layout" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Add published Layout",
    });
    expect(
      within(dialog).getByRole("searchbox", { name: "Search layouts" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Add to playlist" }),
    ).toBeDisabled();
  });

  async function openPublishedLayout() {
    mockDesktop();
    mockServer();
    vi.spyOn(api, "layoutPage").mockResolvedValue({
      items: [
        {
          id: "layout-1",
          name: "Hero wall",
          publishedRevision: 2,
          draftRevision: 2,
          orientation: "landscape",
        } as LayoutSummary,
      ],
      total: 1,
      page: 1,
      pageSize: 100,
    });
    renderEditor();
    fireEvent.click(
      await screen.findByRole("button", { name: "More ways to add" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Published Layout" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Add published Layout",
    });
    const layout = await within(dialog).findByRole("button", {
      name: /Hero wall/,
    });
    fireEvent.click(layout);
    return { dialog, layout };
  }

  it("submits a selected layout once while the request is pending", async () => {
    const { dialog, layout } = await openPublishedLayout();
    let finish!: (result: Playlist) => void;
    const pending = new Promise<Playlist>((resolve) => {
      finish = resolve;
    });
    const add = vi.spyOn(api, "addPlaylistItem").mockReturnValue(pending);
    const confirm = within(dialog).getByRole("button", {
      name: "Add to playlist",
    });
    expect(add).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    fireEvent.doubleClick(layout);
    expect(add).toHaveBeenCalledExactlyOnceWith(
      "p1",
      expect.objectContaining({ layoutId: "layout-1", durationMs: 30000 }),
      "token",
    );
    expect(confirm).toBeDisabled();
    finish(playlist());
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Add published Layout" }),
      ).not.toBeInTheDocument(),
    );
  });

  it("keeps a failed layout confirmation open and allows retry", async () => {
    const { dialog } = await openPublishedLayout();
    const add = vi
      .spyOn(api, "addPlaylistItem")
      .mockRejectedValueOnce(new Error("Layout could not be added"))
      .mockResolvedValueOnce(playlist());
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Add to playlist" }),
    );
    expect(
      await within(dialog).findByText("Layout could not be added"),
    ).toBeInTheDocument();
    const retry = within(dialog).getByRole("button", {
      name: "Add to playlist",
    });
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Add published Layout" }),
      ).not.toBeInTheDocument(),
    );
    expect(add).toHaveBeenCalledTimes(2);
  });

  it("searches published Layouts on demand and confirms before adding one", async () => {
    mockDesktop();
    mockServer();
    const layout = (id: string, name: string, revision: number) =>
      ({
        id,
        name,
        description: "",
        draftRevision: revision + 1,
        publishedRevision: revision,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      }) as LayoutSummary;
    const published = layout("l1", "Cafeteria layout", 3);
    const draft = layout("l2", "Draft layout", 0);
    const list = vi.mocked(api.layoutPage).mockImplementation((search) =>
      Promise.resolve({
        items: search ? [published, draft] : [],
        total: search ? 2 : 0,
        page: 1,
        pageSize: 100,
      }),
    );
    const add = vi.spyOn(api, "addPlaylistItem").mockResolvedValue(playlist());
    renderEditor();

    fireEvent.click(
      await screen.findByRole("button", { name: "More ways to add" }),
    );
    expect(list).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Published Layout" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Add published Layout",
    });
    fireEvent.change(within(dialog).getByPlaceholderText("Search layouts"), {
      target: { value: "Cafeteria" },
    });
    const choice = await within(dialog).findByRole("button", {
      name: /Cafeteria layout/,
    });
    expect(list).toHaveBeenCalledWith("Cafeteria", 1);
    expect(within(dialog).queryByText("Draft layout")).not.toBeInTheDocument();
    fireEvent.click(choice);
    expect(add).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Add to playlist" }),
    );
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({ layoutId: "l1", durationMs: 30000 }),
        "token",
      ),
    );
  });

  it("confirms before removing an item from the row menu", async () => {
    mockDesktop();
    mockServer();
    const remove = vi
      .spyOn(api, "deletePlaylistItem")
      .mockResolvedValue(playlist());
    renderEditor();

    fireEvent.click(
      await screen.findByRole("button", { name: "Actions for Beta" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /Remove from playlist/ }),
    );
    expect(
      await screen.findByRole("alertdialog", {
        name: "Remove Beta from this playlist?",
      }),
    ).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove item" }));
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith("p1", "item-b", "token"),
    );
  });

  it("shows tag-driven playlists as read-only sequences with a path to their rule", async () => {
    mockDesktop();
    mockServer({ sourceType: "tag" });
    renderEditor();

    const bar = await screen.findByRole("toolbar", {
      name: "Playlist authoring",
    });
    expect(
      within(bar).queryByRole("button", { name: "Add content" }),
    ).not.toBeInTheDocument();
    expect(
      within(bar).getByRole("combobox", { name: "Playlist transition" }),
    ).toHaveAttribute("data-disabled");
    expect(
      screen.queryByRole("button", { name: "Reorder Alpha" }),
    ).not.toBeInTheDocument();

    fireEvent.click(
      within(bar).getByRole("button", { name: "Edit content source" }),
    );
    expect(
      await screen.findByRole("tab", { name: "Content source" }),
    ).toHaveAttribute("aria-selected", "true");
  });

  it("organizes playlist details into General, Content source, and Usage tabs", async () => {
    mockDesktop();
    mockServer();
    vi.spyOn(api, "playlistRevisions").mockResolvedValue({
      items: [],
      kept: 0,
    });
    renderEditor();

    await screen.findByRole("heading", { level: 1, name: "Lobby loop" });
    // Used By belongs to the details surface, not the authoring flow.
    expect(screen.queryByText("Lobby Split")).not.toBeInTheDocument();

    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Playlist details" }),
    );
    const details = await screen.findByRole("dialog");
    expect(details).toHaveAccessibleName("Playlist details");
    expect(
      within(details).getByRole("tab", { name: "General" }),
    ).toHaveAttribute("aria-selected", "true");

    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Updated lobby loop" },
    });
    fireEvent.click(within(details).getByRole("tab", { name: "Usage" }));
    expect(await within(details).findByText("Lobby Split")).toBeInTheDocument();
    fireEvent.click(
      within(details).getByRole("tab", { name: "Content source" }),
    );
    expect(
      await within(details).findByRole("combobox", { name: "Source" }),
    ).toBeInTheDocument();

    fireEvent.click(within(details).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Playlist details" }),
    );
    expect(await screen.findByLabelText("Name")).toHaveValue(
      "Updated lobby loop",
    );
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    openMore();
    fireEvent.click(await screen.findByRole("menuitem", { name: "History" }));
    expect(
      await screen.findByRole("heading", { name: "History" }),
    ).toBeInTheDocument();
    // History stays its own surface, not a details tab.
    expect(screen.queryByRole("tab", { name: "History" })).toBeNull();
  });

  it("offers a path back to unsaved details instead of publishing them silently", async () => {
    mockDesktop();
    mockServer();
    const publish = vi.spyOn(api, "publishPlaylist");
    renderEditor();

    await screen.findByRole("button", { name: "Publish" });
    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Playlist details" }),
    );
    const details = await screen.findByRole("dialog");
    fireEvent.change(within(details).getByLabelText("Name"), {
      target: { value: "Updated lobby loop" },
    });
    fireEvent.click(within(details).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
    expect(publish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save details" }));
    expect(await screen.findByLabelText("Name")).toHaveValue(
      "Updated lobby loop",
    );
  });

  it("waits for the start page to save before it offers Publish", async () => {
    mockDesktop();
    mockServer({
      interaction: {
        startLayoutId: "start",
        startLayoutName: "Welcome",
        published: true,
      },
    });
    let fail!: (error: Error) => void;
    vi.spyOn(api, "setPlaylistInteraction").mockReturnValue(
      new Promise<Playlist>((_, reject) => {
        fail = reject;
      }),
    );
    renderEditor();

    await screen.findByRole("button", { name: "Publish" });
    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Playlist details" }),
    );
    const details = await screen.findByRole("dialog");
    fireEvent.click(within(details).getByRole("tab", { name: "Touch" }));
    fireEvent.click(
      await within(details).findByRole("button", { name: "Open nothing" }),
    );
    fireEvent.click(within(details).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();

    fail(new Error("The start page was not saved."));
    expect(
      await screen.findByText("The start page was not saved."),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled();
  });

  it("waits for playback defaults to save before publishing the new revision", async () => {
    mockDesktop();
    mockServer();
    let finish!: (value: Playlist) => void;
    const response = new Promise<Playlist>((resolve) => {
      finish = resolve;
    });
    const bulk = vi
      .spyOn(api, "bulkUpdatePlaylistItems")
      .mockReturnValue(response);
    const publish = vi.spyOn(api, "publishPlaylist");
    publish.mockResolvedValue(publication);
    renderEditor();

    const button = await screen.findByRole("button", { name: "Publish" });
    const durationLabel = "Playlist image duration in seconds";
    const duration = screen.getByLabelText(durationLabel);
    fireEvent.change(duration, { target: { value: "12" } });
    fireEvent.blur(duration);
    await waitFor(() => expect(bulk).toHaveBeenCalled());
    expect(button).toBeDisabled();
    expect(screen.getByText("Saving changes…")).toBeVisible();
    fireEvent.click(button);
    expect(publish).not.toHaveBeenCalled();

    finish({ ...playlist(), draftRevision: 4 });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => {
      expect(publish).toHaveBeenCalledWith("p1", 4, "token");
    });
  });

  it("reports review submission rather than publication when policy requires review", async () => {
    mockDesktop();
    mockServer();
    const add = vi.spyOn(toast, "add");
    vi.spyOn(api, "publishPlaylist").mockResolvedValue({
      ...publication.submission,
      status: "in_review",
      reviewRequired: true,
      affectedScreenCount: 3,
      affectedLocationCount: 2,
    });
    renderEditor();

    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Playlist submitted for review.",
          description: "3 screens across 2 locations",
        }),
      ),
    );
    expect(add).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Playlist published." }),
    );
  });

  it("reports publishing with a toast instead of an inline success alert", async () => {
    mockDesktop();
    mockServer();
    const add = vi.spyOn(toast, "add");
    vi.spyOn(api, "publishPlaylist").mockResolvedValue(publication);
    renderEditor();

    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Playlist published." }),
      ),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(/was submitted or published/)).toBeNull();
  });

  it("uses the swipeable inspector on narrow screens", async () => {
    mockServer();
    renderEditor();

    await screen.findByRole("button", { name: "Inspect Alpha" });
    expect(
      screen.queryByRole("group", {
        name: "Playlist sequence and inspector",
      }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Inspect Alpha" }));
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText("Alpha")).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });
});

function renderEditorWithRoutes(client = newClient()) {
  const router = createMemoryRouter(
    [
      {
        path: "/playlists/:id",
        element: (
          <>
            <PlaylistEditorPage />
            <Link to="/elsewhere">away</Link>
          </>
        ),
      },
      { path: "/playlists", element: <p>Playlist library</p> },
      { path: "/elsewhere", element: <p>Elsewhere</p> },
    ],
    { initialEntries: ["/playlists/p1"] },
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

async function dirtyMetadataThroughDetails() {
  fireEvent.click(
    await screen.findByRole("button", { name: "More playlist actions" }),
  );
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Playlist details" }),
  );
  const details = await screen.findByRole("dialog");
  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: "Updated lobby loop" },
  });
  fireEvent.click(within(details).getByRole("button", { name: "Close" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
}

describe("PlaylistEditor unsaved changes", () => {
  it("warns before following an in-app link and discards on confirm", async () => {
    mockServer();
    mockDesktop();
    renderEditorWithRoutes();

    await dirtyMetadataThroughDetails();
    fireEvent.click(screen.getByRole("link", { name: "away" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Discard unsaved playlist changes?",
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Discard changes" }),
    );
    expect(await screen.findByText("Elsewhere")).toBeInTheDocument();
  });

  it("refreshes the library after deleting a playlist", async () => {
    mockServer();
    mockDesktop();
    vi.spyOn(api, "deletePlaylist").mockResolvedValue(undefined);
    const client = newClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    renderEditorWithRoutes(client);

    await screen.findByRole("button", { name: "More playlist actions" });
    openMore();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const confirmDelete = await screen.findByRole("alertdialog", {
      name: "Delete Lobby loop?",
    });
    fireEvent.click(
      within(confirmDelete).getByRole("button", { name: "Delete playlist" }),
    );
    expect(await screen.findByText("Playlist library")).toBeInTheDocument();
    const keys = invalidate.mock.calls.map((call) => call[0]?.queryKey);
    expect(keys).toContainEqual(playlistKeys.libraries());
    expect(keys).toContainEqual(playlistKeys.lists());
    expect(client.getQueryData(playlistKeys.detail("p1"))).toBeUndefined();
  });

  it("does not warn after a confirmed delete", async () => {
    mockServer();
    mockDesktop();
    vi.spyOn(api, "deletePlaylist").mockResolvedValue(undefined);
    renderEditorWithRoutes();

    await dirtyMetadataThroughDetails();
    openMore();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const confirmDelete = await screen.findByRole("alertdialog", {
      name: "Delete Lobby loop?",
    });
    fireEvent.click(
      within(confirmDelete).getByRole("button", { name: "Delete playlist" }),
    );
    expect(await screen.findByText("Playlist library")).toBeInTheDocument();
    expect(
      screen.queryByText("Discard unsaved playlist changes?"),
    ).not.toBeInTheDocument();
  });
});

describe("PlaylistEditor item inspector inputs", () => {
  // Saves stay in flight, so the fields show what the author typed, not a
  // response.
  function pendingSaves() {
    return vi
      .spyOn(api, "updatePlaylistItem")
      .mockReturnValue(new Promise<Playlist>(() => undefined));
  }

  async function inspect(name: string) {
    fireEvent.click(
      await screen.findByRole("button", { name: `Inspect ${name}` }),
    );
    return screen.findByRole("complementary", { name: "Item inspector" });
  }

  it("keeps every typed digit and saves the duration once on blur", async () => {
    mockDesktop();
    mockServer();
    const save = pendingSaves();
    renderEditor();

    const inspector = await inspect("Alpha");
    const duration = within(inspector).getByLabelText(
      "Image duration in seconds",
    );
    expect(duration).toHaveValue(10);
    fireEvent.change(duration, { target: { value: "102" } });
    expect(duration).toHaveValue(102);
    fireEvent.change(duration, { target: { value: "1020" } });
    expect(duration).toHaveValue(1020);
    expect(save).not.toHaveBeenCalled();

    fireEvent.blur(duration);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[2]).toMatchObject({ durationMs: 1_020_000 });
    expect(duration).toHaveValue(1020);
  });

  it("shows the next item's own duration while an edit is in flight", async () => {
    mockDesktop();
    mockServer();
    const save = pendingSaves();
    renderEditor();

    let inspector = await inspect("Alpha");
    const alpha = within(inspector).getByLabelText("Image duration in seconds");
    fireEvent.change(alpha, { target: { value: "12" } });
    fireEvent.blur(alpha);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Inspect Beta" }));
    await screen.findByRole("heading", { name: "Beta" });
    inspector = screen.getByRole("complementary", { name: "Item inspector" });
    expect(
      within(inspector).getByLabelText("Image duration in seconds"),
    ).toHaveValue(10);
  });

  it("drops an edit once a bulk change moves the saved duration back", async () => {
    mockDesktop();
    mockServer();
    const edited = playlist();
    edited.items = edited.items.map((item) =>
      item.id === "item-a" ? { ...item, durationMs: 12_000 } : item,
    );
    const save = vi.spyOn(api, "updatePlaylistItem").mockResolvedValue(edited);
    const bulk = vi
      .spyOn(api, "bulkUpdatePlaylistItems")
      .mockResolvedValue(playlist());
    renderEditor();

    const inspector = await inspect("Alpha");
    const duration = within(inspector).getByLabelText(
      "Image duration in seconds",
    );
    fireEvent.change(duration, { target: { value: "12" } });
    fireEvent.blur(duration);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(duration).toHaveValue(12));

    const bar = screen.getByRole("toolbar", { name: "Playlist authoring" });
    const all = within(bar).getByLabelText(
      "Playlist image duration in seconds",
    );
    fireEvent.change(all, { target: { value: "10" } });
    fireEvent.blur(all);
    await waitFor(() => expect(bulk).toHaveBeenCalled());
    await waitFor(() => expect(duration).toHaveValue(10));

    // Passing through the field without typing saves nothing.
    fireEvent.focus(duration);
    fireEvent.blur(duration);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("saves the duration on Enter", async () => {
    mockDesktop();
    mockServer();
    const save = pendingSaves();
    renderEditor();

    const inspector = await inspect("Alpha");
    const duration = within(inspector).getByLabelText(
      "Image duration in seconds",
    );
    duration.focus();
    fireEvent.change(duration, { target: { value: "12.5" } });
    fireEvent.keyDown(duration, { key: "Enter" });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[2]).toMatchObject({ durationMs: 12_500 });
  });

  it("does not send an empty or zero duration and shows the saved one again", async () => {
    mockDesktop();
    mockServer();
    const save = pendingSaves();
    renderEditor();

    const inspector = await inspect("Alpha");
    const duration = within(inspector).getByLabelText(
      "Image duration in seconds",
    );
    fireEvent.change(duration, { target: { value: "" } });
    expect(duration).toHaveValue(null);
    fireEvent.blur(duration);
    expect(duration).toHaveValue(10);

    fireEvent.change(duration, { target: { value: "0" } });
    fireEvent.blur(duration);
    expect(duration).toHaveValue(10);
    expect(save).not.toHaveBeenCalled();
  });

  it("saves a zero video start and clears an optional video end", async () => {
    mockDesktop();
    const video = {
      ...playlist().items[0]!,
      id: "item-v",
      assetName: "Clip",
      assetType: "video" as const,
      durationMs: undefined,
      videoStartOffsetMs: 5_000,
      videoEndOffsetMs: 20_000,
    };
    const server = { ...playlist(), items: [video], itemCount: 1 };
    mockServer(server);
    const save = vi.spyOn(api, "updatePlaylistItem").mockResolvedValue(server);
    renderEditor();

    const inspector = await inspect("Clip");
    const start = within(inspector).getByLabelText("Start in seconds");
    fireEvent.change(start, { target: { value: "0" } });
    fireEvent.blur(start);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[2].videoStartOffsetMs).toBe(0);

    const end = within(inspector).getByLabelText("End in seconds");
    fireEvent.change(end, { target: { value: "" } });
    fireEvent.blur(end);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]?.[2].videoEndOffsetMs).toBeUndefined();
  });

  it("follows the volume slider while its saves are in flight", async () => {
    mockDesktop();
    const video = {
      ...playlist().items[0]!,
      id: "item-v",
      assetName: "Clip",
      assetType: "video" as const,
      durationMs: undefined,
      audioEnabled: true,
      volume: 1,
    };
    mockServer({ items: [video], itemCount: 1 });
    const save = pendingSaves();
    renderEditor();

    const inspector = await inspect("Clip");
    // jsdom lays nothing out, so the thumb stays hidden from role queries.
    const volume = inspector.querySelector<HTMLInputElement>(
      "#inspector-volume input[type=range]",
    )!;
    fireEvent.keyDown(volume, { key: "ArrowLeft" });
    fireEvent.keyDown(volume, { key: "ArrowLeft" });
    expect(within(inspector).getByText("90%")).toBeInTheDocument();
    // The editor merges queued edits, so the latest volume is what is sent.
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[2]).toMatchObject({ volume: 0.9 });
  });
});
