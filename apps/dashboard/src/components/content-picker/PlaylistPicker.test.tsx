// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { CompatibilityProfile } from "../../guidance/PlayerCompatibilityHelp";
import type { LayoutSummary, Playlist } from "../../api/types";
import type { PackagePlaylist } from "../../api/domains/playlists";
import { i18n } from "../../i18n";
import { PlaylistPicker } from "./PlaylistPicker";

const playlist = (id: string, name: string, over: Partial<Playlist> = {}) =>
  ({
    id,
    name,
    description: "",
    revision: 1,
    itemCount: 3,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...over,
  }) as Playlist;

const items = [
  playlist("lobby", "Lobby loop"),
  playlist("promos", "Promos", { sourceType: "tag", itemCount: 1 }),
];

function list(found = items) {
  return vi.spyOn(api, "playlistPage").mockResolvedValue({
    items: found,
    total: found.length,
    page: 1,
    pageSize: 100,
  });
}

const layout = (
  id: string,
  name: string,
  publishedRevision: number,
): LayoutSummary =>
  ({
    id,
    name,
    description: "",
    draftRevision: publishedRevision + 1,
    publishedRevision,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  }) as LayoutSummary;

function listLayouts(found: LayoutSummary[]) {
  return vi.spyOn(api, "layoutPage").mockResolvedValue({
    items: found,
    total: found.length,
    page: 1,
    pageSize: 100,
  });
}

function picker(
  onConfirm = vi.fn(),
  includeLayouts = false,
  compatibilityProfile?: CompatibilityProfile,
  onConfirmPackagePlaylist?: (playlist: PackagePlaylist) => void,
  options?: { includeManaged?: boolean; managedOnly?: boolean },
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PlaylistPicker
        open
        includeLayouts={includeLayouts}
        compatibilityProfile={compatibilityProfile}
        onConfirm={onConfirm}
        onConfirmPackagePlaylist={onConfirmPackagePlaylist}
        {...options}
        onClose={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  // jsdom does not implement the native dialog methods the shared Dialog calls.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
  };
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await i18n.changeLanguage("en");
});

describe("PlaylistPicker", () => {
  it("warns about unsupported web content before assigning to Browser Player", async () => {
    list([
      playlist("web", "Web content", {
        items: [{ widgetProvider: "website" } as Playlist["items"][number]],
      }),
    ]);
    const confirm = vi.fn();
    picker(confirm, false, "browser");
    expect(
      screen.getByRole("button", { name: "Check Player compatibility" }),
    ).toBeVisible();
    await userEvent.click(
      await screen.findByRole("button", { name: /Web content/ }),
    );
    expect(
      screen.getByText("Browser Player content limitations"),
    ).toBeVisible();
    expect(
      screen.getByText(/refuses a custom user agent or scroll position/),
    ).toBeVisible();
    expect(confirm).not.toHaveBeenCalled();
  });
  it("keeps playlists selectable when layouts fail to load", async () => {
    list();
    vi.spyOn(api, "layoutPage").mockRejectedValue(new Error("offline"));
    const confirm = vi.fn();
    picker(confirm, true);
    const user = userEvent.setup();

    await screen.findByRole("button", { name: "Try again" });
    await user.click(await screen.findByRole("button", { name: /Lobby loop/ }));
    await user.click(screen.getByRole("button", { name: "Add playlist" }));
    expect(confirm).toHaveBeenCalledWith({
      kind: "playlist",
      playlist: items[0],
    });
  });

  it("keeps published layouts selectable when playlists fail", async () => {
    vi.spyOn(api, "playlistPage").mockRejectedValue(new Error("offline"));
    const hero = layout("hero", "Hero wall", 3);
    listLayouts([hero]);
    const confirm = vi.fn();
    picker(confirm, true);
    const user = userEvent.setup();

    await screen.findByRole("button", { name: "Try again" });
    await user.click(await screen.findByRole("button", { name: /Hero wall/ }));
    await user.click(screen.getByRole("button", { name: "Add playlist" }));
    expect(confirm).toHaveBeenCalledWith({ kind: "layout", layout: hero });
  });

  it("leaves out details pages, which cannot play by themselves", async () => {
    list();
    listLayouts([
      layout("hero", "Hero wall", 3),
      { ...layout("person", "Person", 3), publishedDetailsPage: true },
      // The next revision is a details page. Screens still have this one.
      { ...layout("tour", "Tour", 3), recordDataSourceId: "staff" },
    ]);
    picker(vi.fn(), true);
    await screen.findByRole("button", { name: /Hero wall/ });
    expect(screen.getByRole("button", { name: /Tour/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Person/ })).toBeNull();
  });

  it("confirms the highlighted playlist rather than the first one listed", async () => {
    list();
    const confirm = vi.fn();
    picker(confirm);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /Promos/ }));
    await user.click(screen.getByRole("button", { name: "Add playlist" }));
    expect(confirm).toHaveBeenCalledWith({
      kind: "playlist",
      playlist: items[1],
    });
  });

  it("keeps confirm unavailable until something is chosen", async () => {
    list();
    picker();
    await screen.findByRole("button", { name: /Lobby loop/ });
    expect(screen.getByRole("button", { name: "Add playlist" })).toBeDisabled();
  });

  it("searches server-side so playlists past the first page stay reachable", async () => {
    const playlists = list();
    picker();
    const user = userEvent.setup();

    await screen.findByRole("button", { name: /Lobby loop/ });
    await user.type(screen.getByPlaceholderText("Search playlists"), "promo");
    await waitFor(() => expect(playlists).toHaveBeenCalledWith("promo", 1));
  });

  it("keeps an explicit selection visible and confirmable outside the search results", async () => {
    vi.spyOn(api, "playlistPage").mockImplementation((search) => {
      const found = search ? [items[0]!] : items;
      return Promise.resolve({
        items: found,
        total: found.length,
        page: 1,
        pageSize: 100,
      });
    });
    const confirm = vi.fn();
    picker(confirm);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /Promos/ }));
    await user.type(screen.getByPlaceholderText("Search playlists"), "lobby");
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /Promos/ }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByText("Promos")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Add playlist" }));
    expect(confirm).toHaveBeenCalledWith({
      kind: "playlist",
      playlist: items[1],
    });
  });

  it("replaces a retained selection when the user chooses another result", async () => {
    list();
    const confirm = vi.fn();
    picker(confirm);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /Promos/ }));
    await user.click(screen.getByRole("button", { name: /Lobby loop/ }));
    expect(screen.getByRole("button", { name: /Promos/ })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await user.click(screen.getByRole("button", { name: "Add playlist" }));
    expect(confirm).toHaveBeenCalledWith({
      kind: "playlist",
      playlist: items[0],
    });
  });

  it("restores the caller's choice and clears an abandoned search on reopen", async () => {
    list();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const confirm = vi.fn();
    const onClose = vi.fn();
    const view = (open: boolean) => (
      <QueryClientProvider client={client}>
        <PlaylistPicker
          open={open}
          selectedId="lobby"
          onConfirm={confirm}
          onClose={onClose}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(view(true));
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Promos/ }));
    await user.type(screen.getByPlaceholderText("Search playlists"), "promo");
    rerender(view(false));
    rerender(view(true));
    expect(await screen.findByPlaceholderText("Search playlists")).toHaveValue(
      "",
    );
    await user.click(screen.getByRole("button", { name: "Add playlist" }));
    expect(confirm).toHaveBeenCalledWith({
      kind: "playlist",
      playlist: items[0],
    });
  });

  it("marks a tag-driven playlist so it is not mistaken for a static one", async () => {
    list();
    picker();
    const promos = await screen.findByRole("button", {
      name: /Promos.*tag-driven/s,
    });
    expect(promos).toHaveTextContent("1 item · tag-driven");
  });

  it("localizes playlist and Layout metadata and the selected label", async () => {
    await i18n.changeLanguage("es");
    list([
      playlist("promos", "Promos", { sourceType: "tag", itemCount: 2 }),
      playlist("static", "Static", { itemCount: 1 }),
    ]);
    listLayouts([layout("hero", "Hero wall", 3)]);
    picker(vi.fn(), true);
    const user = userEvent.setup();

    const promos = await screen.findByRole("button", { name: /Promos/ });
    expect(promos).toHaveTextContent("2 elementos · por etiquetas");
    expect(screen.getByText("1 elemento")).toBeInTheDocument();
    await user.click(promos);
    expect(screen.getByLabelText("Seleccionado")).toBeInTheDocument();

    const hero = await screen.findByRole("button", { name: /Hero wall/ });
    expect(hero).toHaveTextContent("Diseño · revisión 3");
  });

  it("shows the same preview thumbnail data as the playlist library", async () => {
    list([
      playlist("lobby", "Lobby loop", {
        previewItems: [
          {
            id: "welcome",
            name: "Welcome",
            type: "image",
            thumbnailUrl: "/api/v1/assets/welcome/thumbnail",
          },
        ],
      }),
    ]);
    picker();

    await screen.findByRole("button", { name: /Lobby loop/ });
    expect(
      document.body.querySelector(
        'img[src="/api/v1/assets/welcome/thumbnail"]',
      ),
    ).toBeInTheDocument();
  });

  it("leaves Layouts out unless the caller can target one", async () => {
    list();
    const layouts = listLayouts([layout("hero", "Hero wall", 3)]);
    picker();
    await screen.findByRole("button", { name: /Lobby loop/ });
    expect(screen.queryByText("Hero wall")).not.toBeInTheDocument();
    expect(layouts).not.toHaveBeenCalled();
  });

  it("does not report an empty library before the last layout page", async () => {
    const published = layout("hero", "Hero wall", 3);
    const layouts = vi
      .spyOn(api, "layoutPage")
      .mockImplementation((_search, page = 1) =>
        Promise.resolve({
          items: page === 1 ? [layout("draft", "Draft only", 0)] : [published],
          total: 2,
          page,
          pageSize: 1,
        }),
      );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <PlaylistPicker
          open
          allowedKinds={["layout"]}
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    const more = await screen.findByRole("button", { name: "Load more" });
    expect(
      screen.queryByText("No layouts yet. Create one first."),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Draft only")).not.toBeInTheDocument();
    await user.click(more);
    expect(
      await screen.findByRole("button", { name: /Hero wall/ }),
    ).toBeInTheDocument();
    expect(layouts).toHaveBeenCalledWith("", 2);
  });

  it("offers published Layouts alongside playlists for schedules", async () => {
    list();
    const hero = {
      ...layout("hero", "Hero wall", 3),
      orientation: "landscape" as const,
      previewImageUrl: "/api/v1/layouts/hero/preview-image",
    };
    listLayouts([hero, layout("wip", "Draft only", 0)]);
    const confirm = vi.fn();
    picker(confirm, true);
    const user = userEvent.setup();

    // An unpublished Layout has no revision a player could show.
    expect(await screen.findByText("Hero wall")).toBeInTheDocument();
    expect(screen.queryByText("Draft only")).not.toBeInTheDocument();
    expect(
      document.body.querySelector(
        'img[src="/api/v1/layouts/hero/preview-image"]',
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Hero wall/ }));
    await user.click(screen.getByRole("button", { name: "Add playlist" }));
    expect(confirm).toHaveBeenCalledWith({ kind: "layout", layout: hero });
  });

  it("supports package identity callbacks for assignment", async () => {
    list();
    const repository: PackagePlaylist = {
      playlistId: "managed",
      name: "Repository status",
      packageId: "example.repository-status",
      packageName: "Repository Status",
      packageVersion: "1.0.0",
      widgetId: "00000000-0000-4000-8000-0000000000aa",
      adopted: false,
    };
    const packages = vi
      .spyOn(api, "packagePlaylists")
      .mockResolvedValue([repository]);
    const confirm = vi.fn();
    const confirmPackage = vi.fn();
    picker(confirm, true, undefined, confirmPackage);
    const user = userEvent.setup();

    const group = await screen.findByRole("group", {
      name: "From extension packages",
    });
    expect(group).toHaveTextContent("Package · Repository Status");
    // The package name matches the search, not only the playlist name.
    await user.type(screen.getByRole("searchbox"), "Repository Status");
    const choice = await screen.findByRole("button", {
      name: /Repository status/,
    });
    await user.click(choice);
    expect(choice).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Add playlist" }));
    expect(confirmPackage).toHaveBeenCalledWith(repository);
    expect(confirm).not.toHaveBeenCalled();
    expect(packages).toHaveBeenCalled();
  });

  it("resolves a managed presentation to its published playlist in other pickers", async () => {
    list();
    const managed = playlist("managed", "Fleet Monitor", { itemCount: 1 });
    vi.spyOn(api, "packagePlaylists").mockResolvedValue([
      {
        playlistId: managed.id,
        name: managed.name,
        packageId: "example.fleet",
        packageName: "Fleet Monitor",
        packageVersion: "1.0.0",
        widgetId: "00000000-0000-4000-8000-0000000000aa",
        adopted: false,
      },
    ]);
    const detail = vi.spyOn(api, "playlist").mockResolvedValue(managed);
    const confirm = vi.fn();
    picker(confirm, false, undefined, undefined, { includeManaged: true });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: /Fleet Monitor/ }),
    );
    await user.click(screen.getByRole("button", { name: "Add playlist" }));
    await waitFor(() =>
      expect(confirm).toHaveBeenCalledWith({
        kind: "playlist",
        playlist: managed,
      }),
    );
    expect(detail).toHaveBeenCalledWith(managed.id, "published");
  });

  it("can restrict composition to managed presentations", async () => {
    const ordinary = list();
    vi.spyOn(api, "packagePlaylists").mockResolvedValue([]);
    picker(vi.fn(), false, undefined, undefined, { managedOnly: true });
    expect(
      await screen.findByText("No managed presentations found."),
    ).toBeInTheDocument();
    expect(ordinary).not.toHaveBeenCalled();
  });

  it("does not fetch package playlists when the caller has not opted in", async () => {
    list();
    const packages = vi.spyOn(api, "packagePlaylists").mockResolvedValue([]);
    picker(vi.fn(), true);
    expect(
      await screen.findByRole("button", { name: /Lobby loop/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "From extension packages" }),
    ).not.toBeInTheDocument();
    expect(packages).not.toHaveBeenCalled();
  });
});
