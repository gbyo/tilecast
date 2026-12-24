// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18next from "i18next";
import { MemoryRouter } from "react-router";
import { api, ApiError } from "../api/client";
import { capabilitiesFrom } from "../auth/capabilities";
import { mediaPermissionsFrom } from "../content/mediaPermissions";
import { authStatusFor, builtinCapabilities } from "../test/capabilities";
import type { Asset } from "../api/types";
import enContent from "../locales/en/content.json";
import esContent from "../locales/es/content.json";
import ruContent from "../locales/ru/content.json";
import {
  AssetOrganization,
  canManageContent,
  ContentEmpty,
  ContentOrganizer,
  CreateOrganizerDialog,
  useMediaAssetDetails,
} from "./ContentPage";
import { AssetCollection } from "../components/content/media-library/AssetCollection";
import {
  isExpiredAsset,
  nextExpirationDelay,
  statusLabel,
} from "../components/content/media-library/mediaLibraryModel";

const authStatus = {
  authenticated: true,
  csrfToken: "csrf-token",
  user: { id: "user-1", name: "Owner", role: "owner" },
};

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ status: authStatus }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(any-hover: hover) and (any-pointer: fine)",
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});

function withQueryClient(children: React.ReactNode) {
  return (
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {children}
    </QueryClientProvider>
  );
}

const asset: Asset = {
  id: "asset-1",
  name: "Welcome",
  description: "",
  type: "image",
  originalFilename: "welcome.png",
  declaredMimeType: "image/png",
  detectedMimeType: "image/png",
  sha256: "aabbcc",
  originalSize: 2048,
  width: 1920,
  height: 1080,
  metadata: {},
  processingStatus: "ready",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  variants: [],
  playlistUsage: 0,
  layoutUsage: [],
  tags: [],
  collectionIds: [],
};

describe("bulk deletion feedback localization", () => {
  it("uses locale plural rules for one and multiple archived items", async () => {
    const locale = i18next.createInstance();
    await locale.init({
      fallbackLng: false,
      lng: "en",
      resources: {
        en: { content: enContent },
        es: { content: esContent },
        ru: { content: ruContent },
      },
      ns: ["content"],
      defaultNS: "content",
    });
    const success = (count: number) =>
      locale.t("media.bulkDelete.success", "", { count });

    expect(success(1)).toBe("1 archived item permanently deleted.");
    expect(success(2)).toBe("2 archived items permanently deleted.");

    await locale.changeLanguage("es");
    expect(success(1)).toBe(
      "Se eliminó 1 elemento archivado de forma permanente.",
    );
    expect(success(2)).toBe(
      "Se eliminaron 2 elementos archivados de forma permanente.",
    );

    await locale.changeLanguage("ru");
    expect(success(1)).toBe("Безвозвратно удалён 1 архивный элемент.");
    expect(success(2)).toBe("Безвозвратно удалено 2 архивных элемента.");
    expect(success(5)).toBe("Безвозвратно удалено 5 архивных элементов.");
  });
});

describe("content library", () => {
  it("enforces viewer read-only behavior", () => {
    expect(canManageContent(authStatusFor("owner"))).toBe(true);
    expect(canManageContent(authStatusFor("administrator"))).toBe(true);
    expect(canManageContent(authStatusFor("editor"))).toBe(true);
    expect(canManageContent(authStatusFor("viewer"))).toBe(false);
    expect(canManageContent(undefined)).toBe(false);
  });

  it("renders a writable empty state", () => {
    const choose = vi.fn();
    render(<ContentEmpty canManage onChoose={choose} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose files" }));
    expect(choose).toHaveBeenCalledOnce();
    expect(screen.getByText(/Drag images or videos/)).toBeInTheDocument();
  });

  it("explains the viewer restriction in the empty state", () => {
    render(<ContentEmpty canManage={false} onChoose={vi.fn()} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(
      screen.getByText(/Owner, Administrator, or Editor/),
    ).toBeInTheDocument();
  });

  it("opens an asset from the grid and from the list", () => {
    const select = vi.fn();
    const { rerender } = render(
      <AssetCollection items={[asset]} view="grid" onSelect={select} />,
    );
    const card = screen.getByRole("article", { name: "Welcome" });
    expect(within(card).getByText("1920 × 1080 · 2 KiB")).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: "Edit Welcome" }));
    expect(select).toHaveBeenCalledWith(asset);
    rerender(<AssetCollection items={[asset]} view="list" onSelect={select} />);
    const row = screen.getByRole("row", { name: /Welcome/ });
    expect(within(row).getByText("1920 × 1080")).toBeInTheDocument();
    expect(within(row).getByText("2 KiB")).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Edit Welcome" }));
    expect(select).toHaveBeenCalledTimes(2);
  });

  it("badges only the states that need attention", () => {
    const states: Asset[] = [
      asset,
      { ...asset, id: "asset-2", name: "Busy", processingStatus: "processing" },
      { ...asset, id: "asset-3", name: "Broken", processingStatus: "failed" },
    ];
    for (const view of ["grid", "list"] as const) {
      const { unmount } = render(
        <AssetCollection items={states} view={view} onSelect={vi.fn()} />,
      );
      expect(screen.queryByText("Ready")).toBeNull();
      expect(screen.getByText("Processing")).toBeInTheDocument();
      expect(screen.getByText("Failed")).toBeInTheDocument();
      unmount();
    }
  });

  it("shows a thumbnail in the list and the duration on a video", () => {
    const video: Asset = {
      ...asset,
      type: "video",
      thumbnailUrl: "/thumb.png",
      durationSeconds: 75,
    };
    const { container, rerender } = render(
      <AssetCollection items={[video]} view="list" onSelect={vi.fn()} />,
    );
    expect(container.querySelector("td img")).toHaveAttribute(
      "src",
      "/thumb.png",
    );
    expect(screen.getByText("1:15 · 1920 × 1080")).toBeInTheDocument();
    rerender(
      <AssetCollection items={[video]} view="grid" onSelect={vi.fn()} />,
    );
    expect(screen.getByText("1:15")).toHaveAttribute("data-slot", "badge");
  });

  it("shows portrait media whole instead of a landscape crop", () => {
    const portrait: Asset = {
      ...asset,
      width: 1080,
      height: 1920,
      thumbnailUrl: "/thumb.png",
    };
    const { container } = render(
      <AssetCollection items={[portrait]} view="grid" onSelect={vi.fn()} />,
    );
    expect(container.querySelector('[data-slot="aspect-ratio"]')).toHaveClass(
      "[&>img]:object-contain",
    );
  });

  it("selects every loaded row from the table header", () => {
    const toggleAll = vi.fn();
    const items = [asset, { ...asset, id: "asset-2", name: "Lobby" }];
    const table = (selectedIds: Set<string>) => (
      <AssetCollection
        items={items}
        view="list"
        onSelect={vi.fn()}
        canManage
        onToggle={vi.fn()}
        onToggleAll={toggleAll}
        selectedIds={selectedIds}
      />
    );
    const { rerender } = render(table(new Set()));
    const all = screen.getByRole("checkbox", { name: "Select loaded" });
    expect(all).toHaveAttribute("aria-checked", "false");
    fireEvent.click(all);
    expect(toggleAll).toHaveBeenCalledOnce();
    rerender(table(new Set(["asset-1"])));
    expect(all).toHaveAttribute("aria-checked", "mixed");
    rerender(table(new Set(["asset-1", "asset-2"])));
    expect(all).toHaveAttribute("aria-checked", "true");
  });

  it("renders a saved Widget snapshot instead of a live approximation", () => {
    const widget: Asset = {
      ...asset,
      id: "widget-1",
      name: "Lobby clock",
      type: "widget",
      originalFilename: "",
      thumbnailUrl: "/api/v1/assets/widget-1/thumbnail",
      widget: {
        provider: "clock",
        configVersion: 1,
        configuration: {
          timezone: "UTC",
          format: "24",
          showSeconds: false,
          foregroundColor: "#ffffff",
          backgroundColor: "#111111",
        },
      },
    };
    render(<AssetCollection items={[widget]} view="grid" onSelect={vi.fn()} />);
    const preview = screen
      .getByRole("article", { name: "Lobby clock" })
      .querySelector("img");
    expect(preview).toHaveAttribute("src", "/api/v1/assets/widget-1/thumbnail");
  });

  it("renders asset thumbnails as non-draggable", () => {
    const image: Asset = { ...asset, thumbnailUrl: "/thumb.png" };
    render(<AssetCollection items={[image]} view="grid" onSelect={vi.fn()} />);
    const preview = screen
      .getByRole("article", { name: "Welcome" })
      .querySelector("img");
    expect(preview).toHaveAttribute("draggable", "false");
  });

  it("shows an honest unavailable state instead of a fake Widget preview", () => {
    const widget: Asset = {
      ...asset,
      id: "widget-2",
      type: "widget",
      thumbnailUrl: "/broken-thumbnail",
      widget: {
        provider: "website",
        configVersion: 1,
        configuration: {} as never,
      },
    };
    render(<AssetCollection items={[widget]} view="grid" onSelect={vi.fn()} />);
    const preview = screen
      .getByRole("article", { name: "Welcome" })
      .querySelector("img");
    fireEvent.error(preview!);
    expect(screen.getByText("Preview unavailable")).toBeInTheDocument();
  });

  it("uses honest processing labels", () => {
    expect(statusLabel("queued")).toBe("Waiting");
    expect(statusLabel("inspecting")).toBe("Inspecting");
    expect(statusLabel("processing")).toBe("Processing");
    expect(statusLabel("failed")).toBe("Failed");
  });

  it("treats elapsed expiration as an archive state", () => {
    const expired = { ...asset, expiresAt: "2026-01-01T00:00:00Z" };
    expect(isExpiredAsset(expired, Date.parse("2026-01-02T00:00:00Z"))).toBe(
      true,
    );
    render(
      <AssetCollection
        items={[expired]}
        view="grid"
        onSelect={vi.fn()}
        archived
      />,
    );
    expect(screen.getByText("Expired")).toBeInTheDocument();
  });

  it("schedules the library to refresh when the next item expires", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(
      nextExpirationDelay(
        [
          { ...asset, expiresAt: "2026-01-01T00:10:00Z" },
          { ...asset, id: "asset-2", expiresAt: "2026-01-01T00:02:00Z" },
        ],
        now,
      ),
    ).toBe(120_100);
    expect(nextExpirationDelay([asset], now)).toBeUndefined();
  });

  it("shows folder and tag chips on organized asset cards", () => {
    const organized: Asset = {
      ...asset,
      folderId: "folder-1",
      tags: [{ id: "tag-1", name: "Lobby", color: "#dc2626" }],
    };
    render(
      <AssetCollection
        items={[organized]}
        view="grid"
        onSelect={vi.fn()}
        folderNames={new Map([["folder-1", "Campus A"]])}
      />,
    );
    expect(screen.getByText("Campus A")).toBeInTheDocument();
    expect(screen.getByText("Lobby")).toBeInTheDocument();
  });

  it("counts the labels that do not fit and still names them", () => {
    const tag = (name: string) => ({ id: name, name, color: "#dc2626" });
    render(
      <AssetCollection
        items={[
          { ...asset, tags: ["Lobby", "Gym", "Office", "Library"].map(tag) },
        ]}
        view="grid"
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText("Gym")).toBeInTheDocument();
    expect(screen.queryByText("Office")).toBeNull();
    expect(screen.getByText("+2")).toBeInTheDocument();
    expect(screen.getByText("Office, Library")).toHaveClass("sr-only");
  });

  it("opens card actions from a right-click and runs the chosen action", () => {
    const archive = vi.fn();
    const toggle = vi.fn();
    render(
      <AssetCollection
        items={[asset]}
        view="grid"
        onSelect={vi.fn()}
        canManage
        onArchive={archive}
        onToggle={toggle}
      />,
    );
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.contextMenu(screen.getByRole("article"));
    const menu = screen.getByRole("menu", { name: "Actions for Welcome" });
    expect(menu).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Select" }));
    expect(toggle).toHaveBeenCalledWith("asset-1");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for Welcome" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive" }));
    expect(archive).toHaveBeenCalledWith(asset);
  });

  it("keeps archived content recoverable and makes permanent deletion explicit", () => {
    const restore = vi.fn();
    const remove = vi.fn();
    render(
      <AssetCollection
        items={[{ ...asset, archivedAt: "2026-02-01T00:00:00Z" }]}
        view="grid"
        onSelect={vi.fn()}
        canManage
        archived
        onRestore={restore}
        onDelete={remove}
      />,
    );
    expect(screen.getByText("Archived")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for Welcome" }),
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Restore to library" }),
    );
    expect(restore).toHaveBeenCalledWith(
      expect.objectContaining({ id: "asset-1" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for Welcome" }),
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Delete permanently" }),
    );
    expect(remove).toHaveBeenCalledWith(
      expect.objectContaining({ id: "asset-1" }),
    );
  });

  it("limits card actions to what the viewer is allowed to do", () => {
    render(
      <AssetCollection
        items={[asset]}
        view="grid"
        onSelect={vi.fn()}
        canManage={false}
        onDelete={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("article"));
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Open"]);
  });

  it("offers duplication only for Widgets, which are the only copyable assets", () => {
    const widget: Asset = { ...asset, id: "widget-3", type: "widget" };
    const duplicate = vi.fn();
    const { rerender } = render(
      <AssetCollection
        items={[widget]}
        view="grid"
        onSelect={vi.fn()}
        canManage
        onDuplicate={duplicate}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("article"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    expect(duplicate).toHaveBeenCalledWith(widget);
    rerender(
      <AssetCollection
        items={[asset]}
        view="grid"
        onSelect={vi.fn()}
        canManage
        onDuplicate={duplicate}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("article"));
    expect(
      screen.queryByRole("menuitem", { name: "Duplicate" }),
    ).not.toBeInTheDocument();
  });

  it("closes card actions on Escape", () => {
    render(
      <AssetCollection
        items={[asset]}
        view="grid"
        onSelect={vi.fn()}
        canManage
        onDelete={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("article"));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("suppresses single-item menus during batch selection and preserves checkbox focus", () => {
    const collection = (selectedIds: Set<string>) => (
      <AssetCollection
        items={[asset]}
        view="grid"
        onSelect={vi.fn()}
        canManage
        onToggle={vi.fn()}
        onArchive={vi.fn()}
        selectedIds={selectedIds}
      />
    );
    const { rerender } = render(collection(new Set()));
    const menu = { name: "Actions for Welcome" };
    expect(screen.getByRole("button", menu)).toBeVisible();
    const checkbox = screen.getByRole("checkbox", { name: "Select Welcome" });
    checkbox.focus();
    rerender(collection(new Set([asset.id])));
    expect(checkbox).toHaveFocus();
    expect(screen.getByRole("article")).toHaveAttribute("data-selected");
    expect(screen.queryByRole("button", menu)).toBeNull();
    // Primary resource navigation and the selection control remain available.
    expect(screen.getByRole("button", { name: "Edit Welcome" })).toBeVisible();
    fireEvent.contextMenu(screen.getByRole("article"));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    rerender(collection(new Set()));
    expect(screen.getByRole("button", menu)).toBeVisible();
  });
});

function DetailsHarness({ canManage = true }: { canManage?: boolean }) {
  const parts = useMediaAssetDetails({
    asset: { ...asset, sha256: "ab".repeat(32) },
    canManage,
    csrf: "csrf",
    onChanged: vi.fn(),
    onRequestClose: vi.fn(),
  });
  return (
    <>
      {parts.details}
      {parts.actions}
    </>
  );
}

describe("asset details", () => {
  const renderDetails = (canManage?: boolean) => {
    vi.spyOn(api, "contentFolders").mockResolvedValue([]);
    vi.spyOn(api, "contentCollections").mockResolvedValue([]);
    vi.spyOn(api, "contentTags").mockResolvedValue([]);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <DetailsHarness canManage={canManage} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  };

  it("enables Save changes only while a field differs from the asset", () => {
    renderDetails();
    const save = screen.getByRole("button", { name: "Save changes" });
    const name = screen.getByRole("textbox", { name: "Name" });
    expect(save).toBeDisabled();
    fireEvent.change(name, { target: { value: "Welcome back" } });
    expect(save).toBeEnabled();
    fireEvent.change(name, { target: { value: asset.name } });
    expect(save).toBeDisabled();
    // The Server keeps the description as it was typed.
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), {
      target: { value: `${asset.description}\n` },
    });
    expect(save).toBeEnabled();
  });

  it("groups the fields and lists the file details", () => {
    renderDetails();
    expect(screen.getByRole("group", { name: "Availability" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Organization" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "File details" })).toBeVisible();
    expect(screen.getByText(asset.originalFilename)).toBeVisible();
    expect(screen.getByText("ab".repeat(32))).toBeVisible();
  });

  it("offers a viewer no actions or empty organization section", () => {
    renderDetails(false);
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Organization" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Name" })).toBeDisabled();
  });
});

describe("asset organization", () => {
  it("assigns a tag to a single asset through bulk organize", async () => {
    vi.spyOn(api, "contentFolders").mockResolvedValue([]);
    vi.spyOn(api, "contentCollections").mockResolvedValue([]);
    vi.spyOn(api, "contentTags").mockResolvedValue([
      { id: "tag-1", name: "Lobby", color: "#dc2626", assetCount: 0 },
    ]);
    const organize = vi
      .spyOn(api, "bulkOrganize")
      .mockResolvedValue({ updated: 1 });
    const refreshed: Asset = {
      ...asset,
      tags: [{ id: "tag-1", name: "Lobby", color: "#dc2626" }],
    };
    vi.spyOn(api, "asset").mockResolvedValue(refreshed);
    const changed = vi.fn();
    render(
      withQueryClient(
        <AssetOrganization
          asset={asset}
          canManage
          csrf="csrf-token"
          onChanged={changed}
        />,
      ),
    );

    const tagChip = await screen.findByRole("button", { name: "Lobby" });
    expect(tagChip).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(tagChip);

    await waitFor(() =>
      expect(organize).toHaveBeenCalledWith(
        { assetIds: ["asset-1"], addTagIds: ["tag-1"] },
        "csrf-token",
      ),
    );
    await waitFor(() => expect(changed).toHaveBeenCalledWith(refreshed));
  });

  it("moves an asset to a folder and reports failures", async () => {
    vi.spyOn(api, "contentFolders").mockResolvedValue([
      {
        id: "folder-1",
        name: "Campus A",
        description: "",
        assetCount: 0,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ]);
    vi.spyOn(api, "contentCollections").mockResolvedValue([]);
    vi.spyOn(api, "contentTags").mockResolvedValue([]);
    vi.spyOn(api, "bulkOrganize").mockRejectedValue(
      new ApiError("The folder no longer exists.", 404, "not_found"),
    );
    render(
      withQueryClient(
        <AssetOrganization
          asset={asset}
          canManage
          csrf="csrf-token"
          onChanged={vi.fn()}
        />,
      ),
    );

    const user = userEvent.setup();
    await user.click(await screen.findByRole("combobox", { name: "Folder" }));
    await user.click(await screen.findByRole("option", { name: "Campus A" }));

    expect(
      await screen.findByText("The folder no longer exists."),
    ).toBeInTheDocument();
  });
});

describe("create organizer dialog", () => {
  it("creates a folder and surfaces API errors", async () => {
    const create = vi
      .spyOn(api, "createContentFolder")
      .mockRejectedValueOnce(
        new ApiError(
          "A folder with this name already exists.",
          409,
          "conflict",
        ),
      )
      .mockResolvedValueOnce({
        id: "folder-1",
        name: "Campus A",
        description: "",
        assetCount: 0,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      });
    const created = vi.fn();
    const close = vi.fn();
    render(
      withQueryClient(
        <CreateOrganizerDialog
          kind="folder"
          csrf="csrf-token"
          onClose={close}
          onCreated={created}
        />,
      ),
    );

    fireEvent.change(screen.getByLabelText("Folder name"), {
      target: { value: "Campus A" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create folder" }));
    expect(
      await screen.findByText("A folder with this name already exists."),
    ).toBeInTheDocument();
    expect(created).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Create folder" }));
    await waitFor(() => expect(created).toHaveBeenCalledOnce());
    expect(close).toHaveBeenCalledOnce();
    expect(create).toHaveBeenLastCalledWith(
      { name: "Campus A", description: "" },
      "csrf-token",
    );
  });

  it("sends the chosen color when creating a tag", async () => {
    const create = vi.spyOn(api, "createContentTag").mockResolvedValue({
      id: "tag-1",
      name: "Lobby",
      color: "#dc2626",
      assetCount: 0,
    });
    render(
      withQueryClient(
        <CreateOrganizerDialog
          kind="tag"
          csrf="csrf-token"
          onClose={vi.fn()}
          onCreated={vi.fn()}
        />,
      ),
    );

    fireEvent.change(screen.getByLabelText("Tag name"), {
      target: { value: "Lobby" },
    });
    fireEvent.change(screen.getByLabelText("Color"), {
      target: { value: "#dc2626" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create tag" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        { name: "Lobby", color: "#dc2626" },
        "csrf-token",
      ),
    );
  });
});

const wholeLibraryPermissions = mediaPermissionsFrom(
  capabilitiesFrom(authStatusFor("owner")),
  {
    role: { key: "owner", name: "Owner", builtin: true },
    capabilities: builtinCapabilities("owner"),
    content: { libraryMode: "all", tagMode: "all" },
    screens: { mode: "all", locationIds: [], groupIds: [] },
  },
);

describe("content organizer entry point", () => {
  const folder = {
    id: "folder-1",
    name: "Campus A",
    description: "",
    assetCount: 2,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };

  function renderOrganizer(
    overrides: Partial<React.ComponentProps<typeof ContentOrganizer>> = {},
  ) {
    return render(
      withQueryClient(
        <ContentOrganizer
          permissions={wholeLibraryPermissions}
          csrf="csrf-token"
          folders={[folder]}
          collections={[]}
          tags={[]}
          assetIds={[]}
          onApplied={vi.fn()}
          onCatalogChanged={vi.fn()}
          onSelectAll={vi.fn()}
          onClear={vi.fn()}
          archiveMode={false}
          onArchive={vi.fn()}
          onRestore={vi.fn()}
          onDelete={vi.fn()}
          {...overrides}
        />,
      ),
    );
  }

  it("keeps creation and management behind one entry point", async () => {
    const user = userEvent.setup();
    renderOrganizer();

    expect(
      screen.queryByRole("button", { name: "Create folder" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Organize" }));
    const menu = await screen.findByRole("menu", {
      name: "Content organization",
    });
    expect(
      within(menu).getByRole("menuitem", { name: "Create folder" }),
    ).toBeInTheDocument();
    expect(
      within(menu).getByRole("menuitem", { name: "Create collection" }),
    ).toBeInTheDocument();
    expect(
      within(menu).getByRole("menuitem", { name: "Create tag" }),
    ).toBeInTheDocument();
    expect(
      within(menu).getByRole("menuitem", { name: "Manage" }),
    ).toBeInTheDocument();

    await user.click(
      within(menu).getByRole("menuitem", { name: "Create folder" }),
    );
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("Folder name")).toBeInTheDocument();
  });

  it("omits Manage when the catalog is empty", async () => {
    const user = userEvent.setup();
    renderOrganizer({ folders: [], collections: [], tags: [] });

    await user.click(screen.getByRole("button", { name: "Organize" }));
    const menu = await screen.findByRole("menu", {
      name: "Content organization",
    });
    expect(
      within(menu).queryByRole("menuitem", { name: "Manage" }),
    ).not.toBeInTheDocument();
  });

  it("renders a selection inside the workspace with a count", () => {
    renderOrganizer({ assetIds: ["asset-1", "asset-2"] });

    const bar = screen.getByRole("toolbar", { name: "2 selected" });
    expect(bar.className).not.toContain("fixed");
    expect(within(bar).getByText("2 selected")).toBeVisible();
    expect(
      within(bar).getByRole("button", { name: "Select loaded" }),
    ).toBeInTheDocument();
    expect(
      within(bar).getByRole("button", { name: "Clear" }),
    ).toBeInTheDocument();
    expect(
      within(bar).getByRole("button", { name: "Organize" }),
    ).toBeInTheDocument();
    expect(
      within(bar).getByRole("button", { name: "Archive" }),
    ).toBeInTheDocument();
    // The zero-selection trigger gives way to the bar rather than duplicating it.
    expect(screen.getAllByRole("button", { name: "Organize" })).toHaveLength(1);
  });

  it("opens the organize dialog from the selection bar", async () => {
    const user = userEvent.setup();
    renderOrganizer({ assetIds: ["asset-1", "asset-2"] });

    await user.click(screen.getByRole("button", { name: "Organize" }));
    expect(
      await screen.findByText("Organize 2 selected items"),
    ).toBeInTheDocument();
  });

  it("offers restore and permanent delete in archive mode", async () => {
    const user = userEvent.setup();
    renderOrganizer({ assetIds: ["asset-1"], archiveMode: true });

    const bar = screen.getByRole("toolbar", { name: "1 selected" });
    expect(
      within(bar).getByRole("button", { name: "Restore" }),
    ).toBeInTheDocument();
    await user.click(within(bar).getByRole("button", { name: "More" }));
    expect(
      await screen.findByRole("menuitem", { name: "Delete permanently" }),
    ).toBeInTheDocument();
    expect(
      within(bar).queryByRole("button", { name: "Organize" }),
    ).not.toBeInTheDocument();
  });
});
