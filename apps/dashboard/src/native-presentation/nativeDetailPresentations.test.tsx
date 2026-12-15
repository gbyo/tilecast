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
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryRouter,
  MemoryRouter,
  RouterProvider,
  type RouteObject,
} from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api/client";
import type {
  AirplaySession,
  Playlist,
  PlaylistItem,
  Screen,
  ScreenGroup,
  UpdateDeploymentDetail,
} from "@/api/types";
import { NativeHostProvider } from "@/native-host/NativeHostProvider";
import { ActivityIncidentPresentation } from "@/pages/ActivityIncidentPresentation";
import { IncidentsTab } from "@/pages/ActivityIncidentsTab";
import { UpdateDeploymentPresentation } from "@/settings/UpdateDeploymentPresentation";
import { NativePresentationHost } from "./NativePresentationHost";
import { PlaylistCreatePresentation } from "./WorkflowPresentations";
import { PlaylistDetailsPresentation } from "./PlaylistDetailsPresentation";
import {
  PlaylistHistoryPresentation,
  PlaylistItemPresentation,
} from "./PlaylistItemPresentation";
import {
  AddScreensPresentation,
  AirPlayPresentation,
} from "./ScreenWorkflowPresentations";
import { PlaylistCreateDialog } from "@/components/playlist-editor/PlaylistCreateDialog";
import { builtinCapabilities } from "../test/capabilities";

vi.mock("@/auth/AuthProvider", () => ({
  useAuth: () => ({
    isLoading: false,
    status: {
      authenticated: true,
      csrfToken: "csrf",
      user: { id: "user-1", name: "Owner", role: "owner" },
      capabilities: builtinCapabilities("owner"),
    },
  }),
}));

type Sent = { type: string; payload: Record<string, unknown> };

/** The iOS app's handler for one page, answering like the app. */
function installNativeHost(context: "main" | "presentation") {
  const sent: Sent[] = [];
  const postMessage = vi.fn((message: Sent) => {
    sent.push(structuredClone(message));
    if (message.type === "config/get") {
      return Promise.resolve({
        version: 1,
        ok: true,
        payload: {
          protocolVersion: 1,
          context,
          capabilities: {
            nativeNavigation: context === "main",
            nativePresentations: true,
          },
        },
      });
    }
    return Promise.resolve({ version: 1, ok: true, payload: {} });
  });
  window.webkit = { messageHandlers: { tilecastNative: { postMessage } } };
  return {
    ofType: (type: string) =>
      sent.filter((message) => message.type === type).map((m) => m.payload),
    types: () => sent.map((message) => message.type),
    deliver(type: string, payload: Record<string, unknown>) {
      act(() => {
        window.tilecastNativeReceiver?.({ version: 1, type, payload });
      });
    },
  };
}

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderPresentationRoutes(children: RouteObject[]) {
  const router = createMemoryRouter(
    [
      {
        path: "/__native/modal",
        element: <NativePresentationHost routes={children} />,
        children,
      },
    ],
    { initialEntries: ["/__native/modal"] },
  );
  render(
    <QueryClientProvider client={client()}>
      <NativeHostProvider>
        <RouterProvider router={router} />
      </NativeHostProvider>
    </QueryClientProvider>,
  );
}

async function show(host: ReturnType<typeof installNativeHost>, path: string) {
  await waitFor(() => expect(host.types()).toContain("presentation/ready"));
  host.deliver("presentation/show", { presentationId: "p-1", path });
}

afterEach(() => {
  cleanup();
  delete window.webkit;
  delete window.tilecastNativeReceiver;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const incident = {
  id: "incident-1",
  incidentType: "connectivity",
  severity: "critical",
  status: "open",
  title: "Screen stopped reporting",
  description: "The Player stopped reporting.",
  openedAt: "2026-07-26T09:00:00.000Z",
  lastSeenAt: "2026-07-26T09:40:00.000Z",
  primaryScreenId: "screen-1",
  primaryScreenName: "Lobby north",
  affectedScreens: 1,
  occurrenceCount: 3,
  failureCode: "heartbeat_gap",
};

const incidentDetail = {
  ...incident,
  recoveryPath: "Not recovered yet.",
  timeline: [],
  screens: [],
  relatedEvents: [],
  proofSessions: [],
  auditChanges: [],
};

function stubIncidentApi() {
  const patched: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (init?.method === "PATCH") {
        patched.push(JSON.parse(init.body as string));
        return Promise.resolve(
          new Response(JSON.stringify({ data: {} }), { status: 200 }),
        );
      }
      const body = url.includes("/incidents/incident-1")
        ? { data: incidentDetail }
        : { data: { items: [incident] } };
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }),
  );
  return patched;
}

describe("activity incident details as a native presentation", () => {
  const children: RouteObject[] = [
    {
      path: "activity-incident/:id",
      element: <ActivityIncidentPresentation />,
    },
  ];

  it("renders the evidence and describes the native header", async () => {
    stubIncidentApi();
    const host = installNativeHost("presentation");
    renderPresentationRoutes(children);
    await show(host, "/__native/modal/activity-incident/incident-1");
    expect(await screen.findByText("Not recovered yet.")).toBeVisible();
    expect(screen.getByText("The Player stopped reporting.")).toBeVisible();
    await waitFor(() =>
      expect(host.ofType("presentation/update")).toContainEqual({
        presentationId: "p-1",
        header: {
          title: "Screen stopped reporting",
          navigation: "close",
          navigationLabel: "Close",
        },
        size: "full",
      }),
    );
  });

  it("applies an action, then closes the sheet", async () => {
    const patched = stubIncidentApi();
    const host = installNativeHost("presentation");
    renderPresentationRoutes(children);
    await show(host, "/__native/modal/activity-incident/incident-1");
    await userEvent.click(
      await screen.findByRole("button", { name: "Acknowledge" }),
    );
    await waitFor(() =>
      expect(patched).toEqual([
        expect.objectContaining({ action: "acknowledge" }),
      ]),
    );
    await waitFor(() =>
      expect(host.ofType("presentation/close")).toEqual([
        { presentationId: "p-1" },
      ]),
    );
  });

  it("asks a native host to present an incident from the list", async () => {
    stubIncidentApi();
    vi.spyOn(api, "screens").mockResolvedValue({ items: [] } as never);
    const host = installNativeHost("main");
    render(
      <QueryClientProvider client={client()}>
        <NativeHostProvider>
          <MemoryRouter>
            <IncidentsTab
              range={{ from: "", to: "", label: "today" }}
              filters={{}}
              hasActiveFilters={false}
              onClearFilters={() => {}}
            />
          </MemoryRouter>
        </NativeHostProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(host.types()).toContain("frontend/ready"));
    await userEvent.click(
      await screen.findByRole("button", { name: "Details" }),
    );
    await waitFor(() =>
      expect(host.ofType("presentation/open")).toEqual([
        expect.objectContaining({
          path: "/__native/modal/activity-incident/incident-1",
          title: "Screen stopped reporting",
          size: "full",
        }),
      ]),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the web drawer in a browser", async () => {
    stubIncidentApi();
    vi.spyOn(api, "screens").mockResolvedValue({ items: [] } as never);
    render(
      <QueryClientProvider client={client()}>
        <NativeHostProvider>
          <MemoryRouter>
            <IncidentsTab
              range={{ from: "", to: "", label: "today" }}
              filters={{}}
              hasActiveFilters={false}
              onClearFilters={() => {}}
            />
          </MemoryRouter>
        </NativeHostProvider>
      </QueryClientProvider>,
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Details" }),
    );
    expect(await screen.findByRole("dialog")).toBeVisible();
  });
});

const deployment: UpdateDeploymentDetail = {
  id: "d1",
  name: "Tilecast Player 1.4.0",
  mode: "install_now",
  status: "active",
  createdAt: "2026-07-30T11:00:00Z",
  platform: "android",
  versionCode: 42,
  versionName: "1.4.0",
  artifactSizeBytes: 40 * 1024 * 1024,
  rolloutMode: "canary",
  rolloutPhase: "canary",
  canarySize: 2,
  screens: [
    {
      screenId: "s3",
      screenName: "Gym",
      previousVersionCode: 41,
      expectedVersionCode: 42,
      downloadedBytes: 0,
      state: "failed",
      safeError: "Not enough storage on the device.",
      updatedAt: "2026-07-30T11:45:00Z",
      isCanary: false,
    },
  ],
};

describe("update deployment status as a native presentation", () => {
  const children: RouteObject[] = [
    {
      path: "update-deployment/:id",
      element: <UpdateDeploymentPresentation />,
    },
  ];

  beforeEach(() => {
    vi.spyOn(api, "updateDeployment").mockResolvedValue(deployment);
    vi.spyOn(api, "screens").mockResolvedValue({
      items: [{ id: "s3", name: "Gym", status: "offline" } as Screen],
    } as never);
  });

  it("loads the deployment by id and describes the native header", async () => {
    const host = installNativeHost("presentation");
    renderPresentationRoutes(children);
    await show(host, "/__native/modal/update-deployment/d1");
    expect(await screen.findByText("Gym")).toBeVisible();
    expect(api.updateDeployment).toHaveBeenCalledWith("d1");
    await waitFor(() =>
      expect(host.ofType("presentation/update")).toContainEqual({
        presentationId: "p-1",
        header: {
          title: "1.4.0",
          subtitle: "Android",
          navigation: "close",
          navigationLabel: "Close",
        },
        size: "full",
        dismissible: true,
      }),
    );
  });

  it("retries a failed screen and cancels the deployment", async () => {
    const retry = vi
      .spyOn(api, "retryUpdateScreen")
      .mockResolvedValue({ state: "pending" });
    const cancel = vi
      .spyOn(api, "cancelUpdateDeployment")
      .mockResolvedValue({ id: "d1", status: "cancelled" });
    const host = installNativeHost("presentation");
    renderPresentationRoutes(children);
    await show(host, "/__native/modal/update-deployment/d1");
    await screen.findByText("Gym");
    await userEvent.click(screen.getByRole("button", { name: /Retry/ }));
    await waitFor(() => expect(retry).toHaveBeenCalledWith("d1", "s3", "csrf"));
    await userEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    expect(cancel).not.toHaveBeenCalled();
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: /Cancel/,
      }),
    );
    await waitFor(() => expect(cancel).toHaveBeenCalledWith("d1", "csrf"));
  });
});

describe("playlist creation presentation", () => {
  const children: RouteObject[] = [
    { path: "playlist-create", element: <PlaylistCreatePresentation /> },
  ];

  it("renders inline, protects an active save, and returns to the new playlist", async () => {
    let finish!: (value: Playlist) => void;
    const pending = new Promise<Playlist>((resolve) => {
      finish = resolve;
    });
    const create = vi.spyOn(api, "createPlaylist").mockReturnValue(pending);
    const host = installNativeHost("presentation");
    renderPresentationRoutes(children);
    await show(host, "/__native/modal/playlist-create");
    const name = await screen.findByRole("textbox", { name: "Name" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.type(name, "Morning announcements");
    await userEvent.click(
      screen.getByRole("button", { name: "Create playlist" }),
    );
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        {
          name: "Morning announcements",
          description: "",
          sourceType: "static",
        },
        "csrf",
      ),
    );
    await waitFor(() =>
      expect(host.ofType("presentation/update")).toContainEqual(
        expect.objectContaining({ presentationId: "p-1", dismissible: false }),
      ),
    );
    await act(() => {
      finish({ id: "playlist-1" } as never);
      return pending;
    });
    await waitFor(() =>
      expect(host.ofType("presentation/navigate")).toEqual([
        { presentationId: "p-1", path: "/playlists/playlist-1" },
      ]),
    );
  });

  it("keeps the browser dialog and its cancel action", async () => {
    const close = vi.fn();
    render(
      <QueryClientProvider client={client()}>
        <NativeHostProvider>
          <PlaylistCreateDialog
            open
            csrf="csrf"
            onClose={close}
            onCreated={vi.fn()}
          />
        </NativeHostProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("dialog")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("playlist details as a native presentation", () => {
  const routes: RouteObject[] = [
    {
      path: "playlist-details/:id/:tab?",
      element: <PlaylistDetailsPresentation />,
    },
  ];
  const playlist: Playlist = {
    id: "p1",
    name: "Lobby loop",
    description: "",
    revision: 3,
    draftRevision: 3,
    publishedRevision: 2,
    hasUnpublishedChanges: true,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    items: [],
    itemCount: 0,
    warnings: [],
    layoutUsage: [{ id: "l1", name: "Lobby Split", published: true }],
    usage: { screens: [], schedules: [], campaigns: [] },
    sourceType: "static",
  };

  beforeEach(() => {
    vi.spyOn(api, "playlist").mockResolvedValue(playlist);
    vi.spyOn(api, "contentTags").mockResolvedValue([]);
  });

  it("preserves edits until the user confirms native back dismissal", async () => {
    const host = installNativeHost("presentation");
    renderPresentationRoutes(routes);
    await show(host, "/__native/modal/playlist-details/p1/general");
    const name = await screen.findByRole("textbox", { name: "Name" });
    expect(name).toHaveValue("Lobby loop");
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.type(name, " updated");
    await waitFor(() =>
      expect(host.ofType("presentation/update").at(-1)).toMatchObject({
        presentationId: "p-1",
        dismissible: false,
        header: { navigation: "back" },
      }),
    );
    host.deliver("presentation/action", {
      presentationId: "p-1",
      actionId: "back",
    });
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    expect(name).toHaveValue("Lobby loop updated");
    expect(host.ofType("presentation/close")).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Discard changes",
      }),
    );
    await waitFor(() =>
      expect(host.ofType("presentation/close")).toEqual([
        { presentationId: "p-1" },
      ]),
    );
  });

  it("saves metadata and unlocks dismissal without publishing", async () => {
    const update = vi
      .spyOn(api, "updatePlaylist")
      .mockResolvedValue({ ...playlist, name: "Lobby loop updated" });
    const host = installNativeHost("presentation");
    renderPresentationRoutes(routes);
    await show(host, "/__native/modal/playlist-details/p1/general");
    await userEvent.type(
      await screen.findByRole("textbox", { name: "Name" }),
      " updated",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save details" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        "p1",
        { name: "Lobby loop updated", description: "" },
        "csrf",
      ),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save details" }),
      ).toBeDisabled(),
    );
    await waitFor(() =>
      expect(host.ofType("presentation/update").at(-1)).toEqual(
        expect.objectContaining({ dismissible: true }),
      ),
    );
  });

  it("opens usage links in the main Studio page, not the sheet router", async () => {
    const host = installNativeHost("presentation");
    renderPresentationRoutes(routes);
    await show(host, "/__native/modal/playlist-details/p1/usage");
    await userEvent.click(
      await screen.findByRole("link", { name: /Lobby Split/ }),
    );
    await waitFor(() =>
      expect(host.ofType("presentation/navigate")).toEqual([
        { presentationId: "p-1", path: "/layouts/l1" },
      ]),
    );
  });
});

describe("screen workflows as native presentations", () => {
  const group: ScreenGroup = {
    id: "g1",
    name: "North Wing",
    description: "",
    displayMode: "mirror",
    playbackEpoch: "e",
    membershipCount: 0,
    screens: [],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };

  it("adds screens using the shared picker and protects the pending batch", async () => {
    vi.spyOn(api, "screenGroup").mockResolvedValue(group);
    vi.spyOn(api, "screens").mockResolvedValue({
      items: [
        {
          id: "s1",
          name: "Lobby",
          location: "Hall",
          status: "online",
          enabled: true,
        } as Screen,
      ],
      total: 1,
    });
    let finish!: (value: ScreenGroup) => void;
    const pending = new Promise<ScreenGroup>((resolve) => {
      finish = resolve;
    });
    const add = vi.spyOn(api, "addScreenToGroup").mockReturnValue(pending);
    const host = installNativeHost("presentation");
    renderPresentationRoutes([
      {
        path: "display-group-add-screens/:id",
        element: <AddScreensPresentation />,
      },
    ]);
    await show(host, "/__native/modal/display-group-add-screens/g1");
    await userEvent.click(
      await screen.findByRole("checkbox", { name: "Select Lobby" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Add 1 screen" }));
    await waitFor(() => expect(add).toHaveBeenCalledWith("g1", "s1", "csrf"));
    await waitFor(() =>
      expect(host.ofType("presentation/update").at(-1)).toEqual(
        expect.objectContaining({ dismissible: false }),
      ),
    );
    host.deliver("presentation/action", {
      presentationId: "p-1",
      actionId: "back",
    });
    expect(host.ofType("presentation/close")).toHaveLength(0);
    await act(() => {
      finish(group);
      return pending;
    });
    await waitFor(() =>
      expect(host.ofType("presentation/close")).toEqual([
        { presentationId: "p-1" },
      ]),
    );
  });

  it("rehydrates an existing AirPlay session in the sheet", async () => {
    vi.spyOn(api, "screen").mockResolvedValue({
      id: "s1",
      name: "Lobby",
      platform: "linux",
    } as Screen);
    vi.spyOn(api, "screenReliability").mockResolvedValue({
      airplaySupported: true,
      airplayMaxProfile: "1080p30",
      externalPresentationSessionId: "session-a",
      powerAssist: {
        deviceSleep: "untested",
        tvStandby: "untested",
        deviceWake: "untested",
        tvWake: "untested",
        inputSelection: "untested",
        tilecastStartup: "untested",
      },
    });
    const session = {
      id: "session-a",
      status: "active",
      failedCount: 0,
      connectedCount: 1,
      readyCount: 1,
      screenCount: 1,
      receiverName: "Tilecast Lobby",
      pin: "1234",
      videoProfile: "1080p30",
      transport: "unicast",
      audioMode: "gateway_only",
      expiresAt: "2099-01-01T00:00:00.000Z",
      screens: [],
    } as unknown as AirplaySession;
    vi.spyOn(api, "airplaySession").mockResolvedValue(session);
    const host = installNativeHost("presentation");
    renderPresentationRoutes([
      { path: "airplay/:targetType/:id", element: <AirPlayPresentation /> },
    ]);
    await show(host, "/__native/modal/airplay/screen/s1");
    expect(await screen.findByText("Tilecast Lobby")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Stop AirPlay" })).toBeEnabled();
    expect(api.airplaySession).toHaveBeenCalledWith("session-a");
  });
});

describe("native playlist item and history", () => {
  const item: PlaylistItem = {
    id: "i1",
    assetId: "a1",
    position: 0,
    durationMs: 10000,
    fitMode: "contain",
    transition: "none",
    audioEnabled: false,
    volume: 1,
    deliveryPolicy: "download",
    assetName: "Welcome",
    assetType: "image",
    assetStatus: "ready",
    thumbnailUrl: "",
  };
  const playlist: Playlist = {
    id: "p1",
    name: "Lobby",
    description: "",
    revision: 3,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    items: [item],
    itemCount: 1,
    warnings: [],
    layoutUsage: [],
    sourceType: "static",
  };

  it("edits an item inline and keeps the sheet open during a save", async () => {
    vi.spyOn(api, "playlist").mockResolvedValue(playlist);
    let finish!: (value: Playlist) => void;
    const pending = new Promise<Playlist>((resolve) => {
      finish = resolve;
    });
    const update = vi.spyOn(api, "updatePlaylistItem").mockReturnValue(pending);
    const host = installNativeHost("presentation");
    renderPresentationRoutes([
      {
        path: "playlist-item/:id/:itemId",
        element: <PlaylistItemPresentation />,
      },
    ]);
    await show(host, "/__native/modal/playlist-item/p1/i1");
    await userEvent.click(
      await screen.findByRole("switch", { name: "Use Player defaults" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        "p1",
        "i1",
        expect.objectContaining({ usePlayerDefaults: true }),
        "csrf",
      ),
    );
    await waitFor(() =>
      expect(host.ofType("presentation/update").at(-1)).toEqual(
        expect.objectContaining({ dismissible: false }),
      ),
    );
    host.deliver("presentation/action", {
      presentationId: "p-1",
      actionId: "back",
    });
    expect(host.ofType("presentation/close")).toHaveLength(0);
    await act(() => {
      finish({ ...playlist, items: [{ ...item, usePlayerDefaults: true }] });
      return pending;
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Done" })).toBeEnabled(),
    );
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(host.ofType("presentation/close")).toHaveLength(1);
  });

  it("saves a focused duration when native Back arrives", async () => {
    vi.spyOn(api, "playlist").mockResolvedValue(playlist);
    const update = vi
      .spyOn(api, "updatePlaylistItem")
      .mockReturnValue(new Promise<Playlist>(() => undefined));
    const host = installNativeHost("presentation");
    renderPresentationRoutes([
      {
        path: "playlist-item/:id/:itemId",
        element: <PlaylistItemPresentation />,
      },
    ]);
    await show(host, "/__native/modal/playlist-item/p1/i1");
    const duration = await screen.findByLabelText("Image duration in seconds");
    act(() => duration.focus());
    fireEvent.change(duration, { target: { value: "12" } });
    // A focused field keeps the sheet from being swiped away.
    await waitFor(() =>
      expect(host.ofType("presentation/update").at(-1)).toEqual(
        expect.objectContaining({ dismissible: false }),
      ),
    );
    expect(update).not.toHaveBeenCalled();

    host.deliver("presentation/action", {
      presentationId: "p-1",
      actionId: "back",
    });
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        "p1",
        "i1",
        expect.objectContaining({ durationMs: 12_000 }),
        "csrf",
      ),
    );
    expect(host.ofType("presentation/close")).toHaveLength(0);
  });

  it("renders the published revision history with the shared restore action", async () => {
    vi.spyOn(api, "playlistRevisions").mockResolvedValue({
      items: [
        {
          revision: 2,
          name: "Lobby",
          itemCount: 1,
          sourceType: "static",
          createdAt: "2026-01-01T00:00:00Z",
          isCurrent: false,
          restorable: true,
          missingReferences: 0,
        },
      ],
      kept: 20,
    });
    const restore = vi.spyOn(api, "restorePlaylistRevision").mockResolvedValue({
      restoredFrom: 2,
      newRevision: 4,
      skippedItems: 0,
    });
    const host = installNativeHost("presentation");
    renderPresentationRoutes([
      {
        path: "playlist-history/:id",
        element: <PlaylistHistoryPresentation />,
      },
    ]);
    await show(host, "/__native/modal/playlist-history/p1");
    expect(await screen.findByText("Revision 2")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith("p1", 2, "csrf"));
    expect(
      await screen.findByText("Restored revision 2 as revision 4."),
    ).toBeVisible();
    expect(host.ofType("presentation/close")).toHaveLength(0);
  });
});
