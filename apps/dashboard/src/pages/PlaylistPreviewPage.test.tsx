// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { playlistQueries } from "../data/playlists";
import type {
  Asset,
  ContentDefinitionField,
  Layout,
  LayoutDocument,
  PlaylistItem,
  WidgetDefinition,
  WidgetPresentation,
} from "../api/types";
import * as authModule from "../auth/AuthProvider";
import clockManifest from "../../../../widgets/clock/tilecast.widget.json";
import {
  DeclarativePresentationPreview,
  formatCountdownPreview,
} from "../content/SourceEditors";
import { PlaylistPreviewPage } from "./PlaylistPreviewPage";
import { PLAYLIST_PREVIEW_FADE_MS } from "./PlaylistPreviewPage";

beforeEach(() => {
  vi.spyOn(api, "settings").mockResolvedValue({ values: {} } as never);
});

it("shows future content and removes expired content without refetching", async () => {
  vi.useFakeTimers();
  const start = Date.parse("2026-10-02T12:00:00Z");
  vi.setSystemTime(start);
  vi.spyOn(authModule, "useAuth").mockReturnValue({
    status: {
      authenticated: true,
      setupRequired: false,
      csrfToken: "test-csrf",
      user: { id: "owner", name: "Owner", username: "owner", role: "owner" },
    },
    isLoading: false,
  } as ReturnType<typeof authModule.useAuth>);
  const fetchPlaylist = vi.spyOn(api, "playlist");
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } },
  });
  client.setQueryData(["settings"], { values: {} });
  client.setQueryData(playlistQueries.detail("p1").queryKey, {
    id: "p1",
    name: "Availability rotation",
    description: "",
    revision: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    itemCount: 1,
    warnings: [],
    layoutUsage: [],
    items: [
      {
        id: "image",
        assetId: "image",
        position: 0,
        assetType: "image",
        assetStatus: "ready",
        assetName: "Future image",
        deliveryPolicy: "download",
        thumbnailUrl: "",
        durationMs: 10000,
        fitMode: "contain",
        transition: "none",
        audioEnabled: false,
        volume: 0,
        availableFrom: new Date(start + 1000).toISOString(),
        expiresAt: new Date(start + 2000).toISOString(),
      },
    ],
  });
  const router = createMemoryRouter(
    [{ path: "/playlists/:id/preview", element: <PlaylistPreviewPage /> }],
    { initialEntries: ["/playlists/p1/preview"] },
  );
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  expect(view.container.querySelector("img")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1001));
  expect(view.container.querySelector("img")).not.toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(view.container.querySelector("img")).toBeNull();
  expect(fetchPlaylist).not.toHaveBeenCalled();
  view.unmount();
  client.clear();
  expect(vi.getTimerCount()).toBe(0);
});

it("waits for playback defaults and applies them to the displayed item", async () => {
  vi.spyOn(authModule, "useAuth").mockReturnValue({
    status: {
      authenticated: true,
      setupRequired: false,
      csrfToken: "test-csrf",
      user: { id: "owner", name: "Owner", username: "owner", role: "owner" },
    },
    isLoading: false,
  } as ReturnType<typeof authModule.useAuth>);
  vi.spyOn(api, "playlist").mockResolvedValue({
    id: "p1",
    name: "Default rotation",
    revision: 1,
    items: [
      {
        id: "image",
        assetId: "image",
        assetType: "image",
        assetStatus: "ready",
        durationMs: 1000,
        usePlayerDefaults: true,
        fitMode: "contain",
        transition: "none",
        audioEnabled: true,
        volume: 1,
      },
    ],
  } as never);
  let resolveSettings!: (
    value: Awaited<ReturnType<typeof api.settings>>,
  ) => void;
  vi.mocked(api.settings).mockReturnValue(
    new Promise((resolve) => {
      resolveSettings = resolve;
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(
    [{ path: "/playlists/:id/preview", element: <PlaylistPreviewPage /> }],
    { initialEntries: ["/playlists/p1/preview"] },
  );
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(api.settings).toHaveBeenCalled());
  expect(view.container.querySelector("img")).toBeNull();
  act(() =>
    resolveSettings({
      values: {
        "player.playback.default_image_duration_seconds": 7,
        "player.playback.default_fit_mode": "cover",
        "player.playback.default_transition": "fade",
        "player.playback.default_audio_enabled": false,
        "player.playback.default_volume": 0.25,
      },
    } as never),
  );
  await waitFor(() =>
    expect(view.container.querySelector("img")).not.toBeNull(),
  );
  const image = view.container.querySelector("img")!;
  expect(image.style.objectFit).toBe("cover");
  expect(image.className).toContain("--fade");
  const timeout = vi.spyOn(window, "setTimeout");
  fireEvent.load(image);
  expect(timeout).toHaveBeenCalledWith(expect.any(Function), 7000);
  view.unmount();
  client.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function clockComponentDefinition(): WidgetDefinition {
  return {
    id: "clock",
    version: 1,
    apiVersion: 1,
    name: "Clock",
    description: "Show live local time in a configured timezone.",
    category: "Essentials",
    icon: "clock",
    runtime: "native",
    configurationSchema: clockManifest.configurationSchema as {
      fields: ContentDefinitionField[];
    },
    defaultConfiguration: clockManifest.defaultConfiguration,
    component: {
      type: "tilecast.clock",
      version: 1,
      tagName: "tc-widget-clock",
      entrypoint: "./runtime/index.ts",
      configTemplate: clockManifest.component.configTemplate,
      dataSourceFields: [],
      empty: "render",
    },
    compatibility: { fallback: "legacy" },
    presentationSchemaVersion: 1,
    requiredCapabilities: {},
    emptyStateBehavior: "text",
  };
}

it("renders only ready playlist items in the popup player", async () => {
  vi.spyOn(authModule, "useAuth").mockReturnValue({
    status: {
      authenticated: true,
      setupRequired: false,
      user: { id: "u1", name: "Owner", username: "owner", role: "owner" },
      csrfToken: "token",
    },
    isLoading: false,
  } as ReturnType<typeof authModule.useAuth>);
  vi.spyOn(api, "playlist").mockResolvedValue({
    id: "p1",
    name: "Lobby loop",
    description: "",
    revision: 3,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    itemCount: 2,
    warnings: [],
    layoutUsage: [],
    items: [
      {
        id: "ready",
        assetId: "asset-1",
        position: 0,
        durationMs: 10_000,
        fitMode: "contain",
        transition: "fade",
        audioEnabled: false,
        volume: 0,
        deliveryPolicy: "download",
        assetName: "Welcome",
        assetType: "image",
        assetStatus: "ready",
        thumbnailUrl: "/thumb-1",
      },
      {
        id: "processing",
        assetId: "asset-2",
        position: 1,
        durationMs: 10_000,
        fitMode: "contain",
        transition: "none",
        audioEnabled: false,
        volume: 0,
        deliveryPolicy: "download",
        assetName: "Not ready",
        assetType: "image",
        assetStatus: "processing",
        thumbnailUrl: "/thumb-2",
      },
    ],
  });
  const router = createMemoryRouter(
    [
      {
        path: "/playlists/:id/preview",
        element: <PlaylistPreviewPage />,
      },
    ],
    { initialEntries: ["/playlists/p1/preview"] },
  );

  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );

  expect(await screen.findByText("Lobby loop")).toBeInTheDocument();
  expect(screen.getByText("1 of 1 · Welcome")).toBeInTheDocument();
  expect(screen.queryByText("Not ready")).not.toBeInTheDocument();
  expect(screen.getByRole("presentation")).toHaveAttribute(
    "src",
    "/api/v1/assets/asset-1/preview",
  );
  expect(screen.getByRole("button", { name: "Pause preview" })).toBeEnabled();
});

it("skips a failed item of a linked playlist and returns after the last", async () => {
  vi.spyOn(authModule, "useAuth").mockReturnValue({
    status: {
      authenticated: true,
      setupRequired: false,
      user: { id: "u1", name: "Owner", username: "owner", role: "owner" },
      csrfToken: "token",
    },
    isLoading: false,
  } as ReturnType<typeof authModule.useAuth>);
  vi.spyOn(api, "playlist").mockResolvedValue({
    id: "p1",
    name: "Tour",
    revision: 1,
    items: ["first", "last"].map((id) => ({
      id,
      assetId: id,
      assetType: "image",
      assetStatus: "ready",
      durationMs: 10_000,
      fitMode: "contain",
      transition: "none",
    })),
  } as never);
  const onComplete = vi.fn();
  const router = createMemoryRouter([
    {
      path: "/",
      element: <PlaylistPreviewPage publishedId="p1" onComplete={onComplete} />,
    },
  ]);
  const view = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const image = () => view.container.querySelector("img")!;
  await waitFor(() => expect(image().src).toContain("/first/"));
  fireEvent.error(image());
  await waitFor(() => expect(image().src).toContain("/last/"));
  expect(onComplete).not.toHaveBeenCalled();
  fireEvent.error(image());
  expect(onComplete).toHaveBeenCalledOnce();
});

it("starts each non-video duration after that item is ready", async () => {
  vi.spyOn(authModule, "useAuth").mockReturnValue({
    status: {
      authenticated: true,
      setupRequired: false,
      user: { id: "u1", name: "Owner", username: "owner", role: "owner" },
      csrfToken: "token",
    },
    isLoading: false,
  } as ReturnType<typeof authModule.useAuth>);
  vi.spyOn(api, "playlist").mockResolvedValue({
    id: "p1",
    name: "Dwell timing",
    description: "",
    revision: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    itemCount: 2,
    warnings: [],
    layoutUsage: [],
    items: [
      {
        id: "first",
        assetId: "asset-1",
        position: 0,
        durationMs: 12_345,
        fitMode: "contain",
        transition: "none",
        audioEnabled: false,
        volume: 0,
        deliveryPolicy: "download",
        assetName: "First",
        assetType: "image",
        assetStatus: "ready",
        thumbnailUrl: "/thumb-1",
      },
      {
        id: "second",
        assetId: "asset-2",
        position: 1,
        durationMs: 23_456,
        fitMode: "contain",
        transition: "none",
        audioEnabled: false,
        volume: 0,
        deliveryPolicy: "download",
        assetName: "Second",
        assetType: "image",
        assetStatus: "ready",
        thumbnailUrl: "/thumb-2",
      },
    ],
  });
  const setTimeoutSpy = vi.spyOn(window, "setTimeout");
  const router = createMemoryRouter(
    [{ path: "/playlists/:id/preview", element: <PlaylistPreviewPage /> }],
    { initialEntries: ["/playlists/p1/preview"] },
  );

  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );

  expect(await screen.findByText("1 of 2 · First")).toBeInTheDocument();
  expect(setTimeoutSpy).not.toHaveBeenCalledWith(expect.any(Function), 12_345);
  fireEvent.load(screen.getByRole("presentation"));
  await waitFor(() =>
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 12_345),
  );

  fireEvent.click(screen.getByRole("button", { name: "Next item" }));
  expect(screen.getByText("2 of 2 · Second")).toBeInTheDocument();
  expect(setTimeoutSpy).not.toHaveBeenCalledWith(expect.any(Function), 23_456);
  fireEvent.load(screen.getByRole("presentation"));
  await waitFor(() =>
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 23_456),
  );

  fireEvent.click(screen.getByRole("button", { name: "Next item" }));
  expect(screen.getByText("1 of 2 · First")).toBeInTheDocument();
  expect(
    setTimeoutSpy.mock.calls.filter(([, delay]) => delay === 12_345),
  ).toHaveLength(1);
  const firstDurationCalls = setTimeoutSpy.mock.calls.filter(
    ([, delay]) => delay === 12_345,
  ).length;
  fireEvent.load(screen.getByRole("presentation"));
  await waitFor(() =>
    expect(
      setTimeoutSpy.mock.calls.filter(([, delay]) => delay === 12_345),
    ).toHaveLength(firstDurationCalls + 1),
  );
});

it("keeps the outgoing item visible until the incoming crossfade item is ready", async () => {
  vi.spyOn(authModule, "useAuth").mockReturnValue({
    status: {
      authenticated: true,
      setupRequired: false,
      user: { id: "u1", name: "Owner", username: "owner", role: "owner" },
      csrfToken: "token",
    },
    isLoading: false,
  } as ReturnType<typeof authModule.useAuth>);
  vi.spyOn(api, "playlist").mockResolvedValue({
    id: "p1",
    name: "Crossfade loop",
    description: "",
    revision: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    itemCount: 2,
    warnings: [],
    layoutUsage: [],
    items: [
      {
        id: "first",
        assetId: "asset-1",
        position: 0,
        durationMs: 10_000,
        fitMode: "contain",
        transition: "none",
        audioEnabled: false,
        volume: 0,
        deliveryPolicy: "download",
        assetName: "First",
        assetType: "image",
        assetStatus: "ready",
        thumbnailUrl: "/thumb-1",
      },
      {
        id: "second",
        assetId: "asset-2",
        position: 1,
        durationMs: 10_000,
        fitMode: "contain",
        transition: "crossfade",
        audioEnabled: false,
        volume: 0,
        deliveryPolicy: "download",
        assetName: "Second",
        assetType: "image",
        assetStatus: "ready",
        thumbnailUrl: "/thumb-2",
      },
    ],
  });
  const router = createMemoryRouter(
    [{ path: "/playlists/:id/preview", element: <PlaylistPreviewPage /> }],
    { initialEntries: ["/playlists/p1/preview"] },
  );

  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );

  expect(await screen.findByText("1 of 2 · First")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Next item" }));
  expect(screen.getByText("2 of 2 · Second")).toBeInTheDocument();
  expect(screen.getAllByRole("presentation")).toHaveLength(2);

  const incoming = screen
    .getAllByRole("presentation")
    .find((element) => element.getAttribute("src")?.includes("asset-2"));
  expect(incoming).toBeDefined();
  vi.useFakeTimers();
  fireEvent.load(incoming!);
  expect(
    document.querySelector(".playlist-preview-page__media--outgoing-active"),
  ).toBeInTheDocument();
  await act(() => vi.advanceTimersByTime(PLAYLIST_PREVIEW_FADE_MS));
  expect(screen.getAllByRole("presentation")).toHaveLength(1);
});

function layoutDocument(text: string): LayoutDocument {
  return {
    schemaVersion: 2,
    canvas: {
      width: 1920,
      height: 1080,
      orientation: "landscape",
      backgroundColor: "#123456",
      safeAreaPercent: 5,
    },
    placements: [
      {
        id: "text-zone",
        name: "Text",
        type: "primitive",
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        opacity: 1,
        layer: 1,
        locked: false,
        visible: true,
        primitive: { kind: "text", text },
      },
    ],
  };
}

function publishedLayout(id: string, text: string): Layout {
  return {
    id,
    name: id,
    description: "",
    orientation: "landscape",
    canvasWidth: 1920,
    canvasHeight: 1080,
    draft: layoutDocument(text),
    draftRevision: 1,
    publishedRevisionId: `${id}-published`,
    publishedRevision: 1,
    hasUnpublishedChanges: false,
    dependencies: [],
    usage: {
      screens: [],
      schedules: [],
      campaigns: [],
      linkedFrom: [],
      startPageOf: [],
    },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

function renderLayoutPlaylist() {
  vi.spyOn(authModule, "useAuth").mockReturnValue({
    status: {
      authenticated: true,
      setupRequired: false,
      user: { id: "u1", name: "Owner", username: "owner", role: "owner" },
      csrfToken: "token",
    },
    isLoading: false,
  } as ReturnType<typeof authModule.useAuth>);
  const image: PlaylistItem = {
    id: "image-item",
    assetId: "image-asset",
    position: 0,
    durationMs: 10_000,
    fitMode: "contain",
    transition: "none",
    audioEnabled: false,
    volume: 0,
    deliveryPolicy: "download",
    assetName: "Welcome",
    assetType: "image",
    assetStatus: "ready",
    thumbnailUrl: "/welcome-thumb",
  };
  const layout: PlaylistItem = {
    ...image,
    id: "layout-item",
    assetId: "00000000-0000-0000-0000-000000000000",
    layoutId: "first-layout",
    position: 1,
    assetName: "Christmas",
    assetType: "layout",
    thumbnailUrl: "",
    durationMs: 23_456,
    transition: "crossfade",
  };
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData(["fonts"], []);
  client.setQueryData(["settings"], { values: {} });
  client.setQueryData(playlistQueries.detail("p1").queryKey, {
    id: "p1",
    name: "Layout rotation",
    description: "",
    revision: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    itemCount: 3,
    warnings: [],
    layoutUsage: [],
    items: [
      image,
      layout,
      {
        ...layout,
        id: "other-layout-item",
        layoutId: "other-layout",
        position: 2,
        assetName: "Announcements",
      },
    ],
  });
  const router = createMemoryRouter(
    [{ path: "/playlists/:id/preview", element: <PlaylistPreviewPage /> }],
    { initialEntries: ["/playlists/p1/preview"] },
  );
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

it("crossfades to the live published Layout without a thumbnail and advances to a different Layout", async () => {
  const first = publishedLayout("first-layout", "Unpublished edit");
  let resolveLayout!: (value: Layout) => void;
  vi.spyOn(api, "layout").mockImplementation((id) =>
    id === first.id
      ? new Promise((resolve) => {
          resolveLayout = resolve;
        })
      : Promise.resolve(publishedLayout(id, "Live announcements")),
  );
  vi.spyOn(api, "layoutRevisions").mockResolvedValue({
    items: [
      {
        id: first.publishedRevisionId!,
        layoutId: first.id,
        revision: 1,
        document: layoutDocument("Published Christmas countdown"),
        documentSha256: "test",
        publishedAt: "2026-01-01T00:00:00Z",
      },
    ],
    total: 1,
    page: 1,
    pageSize: 100,
  });
  const timeout = vi.spyOn(window, "setTimeout");
  const view = renderLayoutPlaylist();
  const image = screen.getByRole("presentation");
  fireEvent.load(image);
  fireEvent.click(screen.getByRole("button", { name: "Next item" }));
  expect(screen.getByText("2 of 3 · Christmas")).toBeVisible();
  expect(
    view.container.querySelector(".playlist-preview-page__media--outgoing"),
  ).toBe(image);
  expect(timeout).not.toHaveBeenCalledWith(expect.any(Function), 23_456);

  act(() => resolveLayout({ ...first, hasUnpublishedChanges: true }));
  const firstText = await screen.findByText("Published Christmas countdown");
  expect(firstText).toBeVisible();
  expect(screen.queryByText("Unpublished edit")).not.toBeInTheDocument();
  expect(api.layoutRevisions).toHaveBeenCalledWith(first.id);
  await waitFor(() =>
    expect(timeout).toHaveBeenCalledWith(expect.any(Function), 23_456),
  );
  await waitFor(() => expect(image).not.toBeInTheDocument());

  fireEvent.click(screen.getByRole("button", { name: "Next item" }));
  expect(screen.getByText("3 of 3 · Announcements")).toBeVisible();
  expect(
    view.container.querySelector(".playlist-preview-page__media--outgoing"),
  ).toContainElement(firstText);
  expect(await screen.findByText("Live announcements")).toBeVisible();
  await waitFor(() => expect(firstText).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole("button", { name: "Previous item" }));
  expect(
    await screen.findByText("Published Christmas countdown"),
  ).toBeVisible();
});

it("clears the outgoing item and reports an error when a Layout cannot load", async () => {
  vi.spyOn(api, "layout").mockRejectedValue(new Error("Not found"));
  const view = renderLayoutPlaylist();
  fireEvent.click(screen.getByRole("button", { name: "Next item" }));
  expect(
    await screen.findByText("This item could not be previewed in Studio."),
  ).toBeVisible();
  expect(
    view.container.querySelector(".playlist-preview-page__media--outgoing"),
  ).toBeNull();
});

it("loads the saved configuration and renders a native Clock Widget", async () => {
  vi.spyOn(authModule, "useAuth").mockReturnValue({
    status: {
      authenticated: true,
      setupRequired: false,
      user: { id: "u1", name: "Owner", username: "owner", role: "owner" },
      csrfToken: "token",
    },
    isLoading: false,
  } as ReturnType<typeof authModule.useAuth>);
  vi.spyOn(api, "playlist").mockResolvedValue({
    id: "p1",
    name: "Widget loop",
    description: "",
    revision: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    itemCount: 1,
    warnings: [],
    layoutUsage: [],
    items: [
      {
        id: "clock-item",
        assetId: "clock-asset",
        position: 0,
        durationMs: 30_000,
        fitMode: "contain",
        transition: "none",
        audioEnabled: false,
        volume: 0,
        deliveryPolicy: "stream",
        assetName: "Lobby clock",
        assetType: "widget",
        widgetProvider: "clock",
        assetStatus: "ready",
        thumbnailUrl: "",
      },
    ],
  });
  vi.spyOn(api, "asset").mockResolvedValue({
    id: "clock-asset",
    name: "Lobby clock",
    description: "",
    type: "widget",
    originalFilename: "",
    declaredMimeType: "application/json",
    detectedMimeType: "application/json",
    sha256: "",
    originalSize: 0,
    metadata: {},
    processingStatus: "ready",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    variants: [],
    playlistUsage: 0,
    layoutUsage: [],
    tags: [],
    collectionIds: [],
    widget: {
      provider: "clock",
      configVersion: 1,
      configuration: {
        timezone: "UTC",
        format: "24",
        showSeconds: true,
        foregroundColor: "#ffffff",
        backgroundColor: "#111111",
      },
    },
  } satisfies Asset);
  vi.spyOn(api, "contentDefinitions").mockResolvedValue({
    revision: "test",
    compilerVersion: "99",
    fingerprint: "test",
    widgets: [clockComponentDefinition()],
    dataSources: [],
  });
  vi.spyOn(api, "settings").mockResolvedValue({ values: {} } as never);
  const compile = vi.spyOn(api, "compileWidgetPreview");
  const router = createMemoryRouter(
    [{ path: "/playlists/:id/preview", element: <PlaylistPreviewPage /> }],
    { initialEntries: ["/playlists/p1/preview"] },
  );

  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );

  // A migrated Widget renders its real Web Component through the shared
  // preview surface — the same element the editor, Layout zones, and the
  // Player mount — never a server-compiled declarative drawing.
  await waitFor(() =>
    expect(document.querySelector("tc-widget-clock")).toBeInTheDocument(),
  );
  const clock = document.querySelector("tc-widget-clock") as Element;
  await waitFor(() =>
    expect(clock.shadowRoot?.textContent?.replace(/\s+/g, "")).toMatch(
      /([01]\d|2[0-3]):[0-5]\d/,
    ),
  );
  expect(api.asset).toHaveBeenCalledWith("clock-asset");
  expect(compile).not.toHaveBeenCalled();
  expect(
    screen.queryByText("This item could not be previewed in Studio."),
  ).not.toBeInTheDocument();
});

it("formats Countdown Widgets from their real target and completion state", () => {
  const now = new Date("2026-07-21T12:00:00Z");
  expect(
    formatCountdownPreview(
      "2026-07-23T14:03:04Z",
      "countdown",
      "Doors open",
      now,
    ),
  ).toBe("2d 2h 3m 4s");
  expect(
    formatCountdownPreview(
      "2026-07-20T12:00:00Z",
      "countdown",
      "Doors open",
      now,
    ),
  ).toBe("Doors open");
  expect(
    formatCountdownPreview("2026-07-20T12:00:00Z", "count_up", "Complete", now),
  ).toBe("1d 0h 0m 0s");
  expect(
    formatCountdownPreview(
      "2026-07-20T14:00:00Z",
      "countdown",
      "Complete",
      now,
      "daily",
      "UTC",
      "completed_text",
      "0110",
    ),
  ).toBe("2h 0m");
  expect(
    formatCountdownPreview(
      "2026-07-14T12:00:00Z",
      "countdown",
      "Complete",
      now,
      "weekly",
      "UTC",
    ),
  ).toBe("7d 0h 0m 0s");
});

it("renders shared compiled nodes for data-backed and catalog Widgets", () => {
  const presentation: WidgetPresentation = {
    schemaVersion: 1,
    kind: "native",
    requiredCapabilities: {},
    native: {
      root: {
        type: "surface",
        children: [
          {
            type: "text",
            props: { role: "metric" },
            binding: {
              source: "environment",
              format: "countdown:2026-07-23T14:03:04Z:UTC:countdown:Complete",
            },
          },
          {
            type: "repeat",
            repeat: { dataset: "source:records", limit: 2 },
            children: [
              {
                type: "text",
                binding: { source: "repeat", path: "title" },
              },
            ],
          },
          {
            type: "progress",
            props: { target: 100, showPercent: true },
            binding: { source: "dataset", path: "value" },
          },
          {
            type: "bar_chart",
            binding: { source: "dataset", fields: ["value"] },
          },
        ],
      },
    },
  };

  render(
    <DeclarativePresentationPreview
      presentation={presentation}
      source={{
        records: [{ id: "1", values: { title: "Welcome", value: "50" } }],
      }}
      now={new Date("2026-07-21T12:00:00Z")}
    />,
  );

  expect(screen.getByText("2d 2h 3m 4s")).toBeInTheDocument();
  expect(screen.getByText("Welcome")).toBeInTheDocument();
  expect(screen.getByText("50%")).toBeInTheDocument();
  expect(
    document.querySelectorAll(".presentation-preview__chart i"),
  ).toHaveLength(1);
});

it("applies authored typography and card styles in declarative previews", () => {
  const presentation: WidgetPresentation = {
    schemaVersion: 1,
    kind: "native",
    requiredCapabilities: {},
    native: {
      root: {
        type: "surface",
        children: [
          {
            type: "column",
            props: {
              background: "#19324d",
              padding: 14,
              radius: 10,
            },
            children: [
              {
                type: "text",
                props: { role: "metric", fontSize: 72 },
                binding: { source: "literal", value: "Period 3" },
              },
            ],
          },
        ],
      },
    },
  };

  render(
    <DeclarativePresentationPreview presentation={presentation} source={{}} />,
  );

  expect(screen.getByText("Period 3")).toHaveStyle({ fontSize: "72px" });
  expect(
    document.querySelector<HTMLElement>(".presentation-preview__column"),
  ).toHaveStyle({
    background: "#19324d",
    padding: "14px",
    borderRadius: "10px",
  });
});

it("renders compiled Website and YouTube presentations in a sandboxed frame", () => {
  const ready = vi.fn();
  render(
    <DeclarativePresentationPreview
      presentation={{
        schemaVersion: 1,
        kind: "web",
        requiredCapabilities: { "web.remote": 1 },
        web: {
          mode: "remote",
          url: "https://www.youtube.com/embed/video-id",
          allowedHosts: ["www.youtube.com"],
          externalNetworkAccess: true,
          onlineOnly: true,
          fallbackBehavior: "placeholder",
          loadTimeoutSeconds: 30,
          lifecycle: "destroy_on_hide",
          warmSeconds: 0,
        },
      }}
      source={undefined}
      onWebReady={ready}
    />,
  );

  const frame = screen.getByTitle("Web Widget preview");
  expect(frame).toHaveAttribute(
    "src",
    "https://www.youtube.com/embed/video-id",
  );
  expect(frame).toHaveAttribute(
    "sandbox",
    expect.stringContaining("allow-scripts"),
  );
  fireEvent.load(frame);
  expect(ready).toHaveBeenCalledOnce();
});
