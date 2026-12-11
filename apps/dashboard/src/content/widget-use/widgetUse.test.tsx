// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "@/api/client";
import type { Asset } from "@/api/types";
import { i18n } from "@/i18n";
import { builtinCapabilities } from "@/test/capabilities";
import { AssignWidgetDialog } from "./AssignWidgetDialog";
import { destinations } from "./destinations";
import { ShowWidgetNowDialog } from "./ShowWidgetNowDialog";

const auth = vi.hoisted(() => ({ role: "owner" }));
vi.mock("@/auth/AuthProvider", () => ({
  useAuth: () => ({
    status: {
      authenticated: true,
      csrfToken: "csrf",
      user: { id: "user", name: "User", role: auth.role },
      capabilities: builtinCapabilities(auth.role),
    },
  }),
}));

const widget = { id: "widget-1", name: "Fleet board", type: "widget" } as Asset;
const lobby = { id: "screen-1", name: "Lobby", location: "Main" };
const wall = { id: "screen-2", name: "Wall left", location: "" };

function refuse(code: string, message = "Refused.") {
  return new ApiError(message, 409, code);
}

function Where() {
  const location = useLocation();
  return (
    <output data-testid="path">{`${location.pathname}${location.search}`}</output>
  );
}
const path = () => screen.getByTestId("path").textContent;

function open(node: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/widgets/widget-1"]}>
        {node}
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function choose(name: RegExp) {
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("combobox", { name: /Screen or Display Group/ }),
  );
  await user.click(await screen.findByRole("option", { name }));
  return user;
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  auth.role = "owner";
  vi.spyOn(api, "screens").mockResolvedValue({
    items: [lobby, wall],
  } as never);
  vi.spyOn(api, "screenGroups").mockResolvedValue({
    items: [
      {
        id: "group-1",
        name: "Video wall",
        membershipCount: 1,
        screens: [wall],
        playlistName: "Welcome loop",
      },
    ],
  } as never);
  vi.spyOn(api, "playlistAssignment").mockResolvedValue({
    screenId: lobby.id,
    layoutName: "Morning board",
  } as never);
  vi.spyOn(api, "asset").mockResolvedValue({
    ...widget,
    playlistsUsing: [],
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("destinations", () => {
  it("offers a grouped screen only as its group", () => {
    const t = ((key: string) => key) as never;
    const catalog = destinations(
      [lobby, wall] as never,
      [
        { id: "g", name: "Wall", membershipCount: 1, screens: [wall] },
        { id: "empty", name: "Empty", membershipCount: 0, screens: [] },
      ] as never,
      t,
    );
    expect(catalog.map(({ items }) => items.map(({ name }) => name))).toEqual([
      ["Wall"],
      ["Lobby"],
    ]);
    expect(catalog[0]!.items[0]!.search).toContain("wall left");
  });
});

describe("Show now", () => {
  it("starts a temporary session with the Widget and creates no playlist", async () => {
    const present = vi
      .spyOn(api, "createPresentationOverride")
      .mockResolvedValue({} as never);
    const create = vi.spyOn(api, "createPlaylist");
    const onClose = vi.fn();
    open(<ShowWidgetNowDialog asset={widget} onClose={onClose} />);
    const user = await choose(/^Lobby/);
    await user.click(screen.getByRole("button", { name: "Show now" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(present).toHaveBeenCalledWith(
      {
        targetType: "screen",
        targetId: "screen-1",
        contentType: "asset",
        contentId: "widget-1",
        durationMinutes: 15,
        afterAction: "resume",
        wakeDisplay: false,
      },
      "csrf",
    );
    expect(create).not.toHaveBeenCalled();
  });

  it("offers approved content when review refuses a Widget on its own", async () => {
    const present = vi
      .spyOn(api, "createPresentationOverride")
      .mockRejectedValueOnce(refuse("content_not_approved"))
      .mockResolvedValue({} as never);
    vi.spyOn(api, "asset").mockResolvedValue({
      ...widget,
      playlistsUsing: [
        { id: "playlist-0", name: "Arrivals by tag", plays: false },
        { id: "playlist-1", name: "Staff loop", plays: true },
      ],
      layoutUsage: [
        { id: "layout-1", name: "Staff board", published: true, plays: true },
        { id: "layout-2", name: "Draft board", published: false, plays: false },
        { id: "layout-3", name: "Welcome", published: true, plays: false },
      ],
    });
    open(<ShowWidgetNowDialog asset={widget} onClose={vi.fn()} />);
    const user = await choose(/^Lobby/);
    await user.click(screen.getByRole("button", { name: "Show now" }));
    expect(
      await screen.findByText(
        "This Widget needs an approved playlist or Layout",
      ),
    ).toBeInTheDocument();
    // Neither a draft-only Layout, a Layout whose published revision lacks
    // the Widget, nor a tag playlist would show it.
    for (const name of ["Draft board", "Welcome", "Arrivals by tag"]) {
      expect(
        screen.queryByRole("button", { name: `Show ${name}` }),
      ).not.toBeInTheDocument();
    }
    await user.click(
      await screen.findByRole("button", { name: "Show Staff loop" }),
    );
    expect(present).toHaveBeenLastCalledWith(
      expect.objectContaining({
        contentType: "playlist",
        contentId: "playlist-1",
      }),
      "csrf",
    );
  });
});

describe("Assign to screen", () => {
  function stubNewPlaylist(status = "published") {
    return {
      create: vi.spyOn(api, "createPlaylist").mockResolvedValue({
        id: "playlist-9",
        name: "Fleet board",
        items: [],
      } as never),
      read: vi
        .spyOn(api, "playlist")
        .mockResolvedValue({ id: "playlist-9", items: [] } as never),
      add: vi.spyOn(api, "addPlaylistItem").mockResolvedValue({
        id: "playlist-9",
        draftRevision: 2,
        items: [{ assetId: "widget-1" }],
      } as never),
      publish: vi.spyOn(api, "publishPlaylist").mockResolvedValue({
        submission: { status },
      } as never),
    };
  }

  it("creates, publishes, and assigns a playlist after naming what it replaces", async () => {
    const calls = stubNewPlaylist();
    const assign = vi
      .spyOn(api, "assignPlaylist")
      .mockResolvedValue({} as never);
    const onClose = vi.fn();
    open(<AssignWidgetDialog asset={widget} onClose={onClose} />);
    const name = await screen.findByLabelText("New playlist name");
    const user = await choose(/^Lobby/);
    expect(
      await screen.findByText(
        "Lobby is assigned Morning board. This replaces it.",
      ),
    ).toBeInTheDocument();
    await user.clear(name);
    await user.type(name, "Front desk");
    await user.click(screen.getByRole("button", { name: "Assign" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.create).toHaveBeenCalledWith(
      { name: "Front desk", description: "", sourceType: "static" },
      "csrf",
    );
    expect(calls.publish).toHaveBeenCalledWith("playlist-9", 2, "csrf");
    expect(assign).toHaveBeenCalledWith("screen-1", "playlist-9", "csrf");
  });

  it("retries a refused assignment with the playlist it already made", async () => {
    const calls = stubNewPlaylist();
    const assign = vi
      .spyOn(api, "assignSyncGroupPlaylist")
      .mockRejectedValueOnce(
        refuse("screen_incompatible", "Update the Player."),
      )
      .mockResolvedValue({} as never);
    const onClose = vi.fn();
    open(<AssignWidgetDialog asset={widget} onClose={onClose} />);
    await screen.findByLabelText("New playlist name");
    const user = await choose(/^Video wall/);
    expect(
      await screen.findByText(
        "Video wall is assigned Welcome loop. This replaces it.",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Assign" }));
    expect(await screen.findByText("Update the Player.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open playlist" })).toHaveAttribute(
      "href",
      "/playlists/playlist-9",
    );
    await user.click(screen.getByRole("button", { name: "Assign" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(assign).toHaveBeenCalledTimes(2);
    expect(calls.create).toHaveBeenCalledTimes(1);
    expect(calls.add).toHaveBeenCalledTimes(1);
    expect(calls.publish).toHaveBeenCalledTimes(1);
  });

  it("continues after a failed publication without adding the Widget twice", async () => {
    const calls = stubNewPlaylist();
    calls.publish.mockRejectedValueOnce(refuse("editorial_conflict"));
    calls.read
      .mockResolvedValueOnce({ id: "playlist-9", items: [] } as never)
      .mockResolvedValue({
        id: "playlist-9",
        draftRevision: 4,
        items: [{ assetId: "widget-1" }],
      } as never);
    vi.spyOn(api, "assignPlaylist").mockResolvedValue({} as never);
    const onClose = vi.fn();
    open(<AssignWidgetDialog asset={widget} onClose={onClose} />);
    await screen.findByLabelText("New playlist name");
    const user = await choose(/^Lobby/);
    await user.click(screen.getByRole("button", { name: "Assign" }));
    await screen.findByText("The Widget was not assigned");
    await user.click(screen.getByRole("button", { name: "Assign" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.create).toHaveBeenCalledTimes(1);
    expect(calls.add).toHaveBeenCalledTimes(1);
    expect(calls.publish).toHaveBeenLastCalledWith("playlist-9", 4, "csrf");
  });

  it("stops at review instead of assigning", async () => {
    stubNewPlaylist("in_review");
    const assign = vi.spyOn(api, "assignPlaylist");
    open(<AssignWidgetDialog asset={widget} onClose={vi.fn()} />);
    await screen.findByLabelText("New playlist name");
    const user = await choose(/^Lobby/);
    await user.click(screen.getByRole("button", { name: "Assign" }));
    expect(await screen.findByText("Waiting for review")).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it("uses a playlist that already shows the Widget, also for a schedule", async () => {
    vi.spyOn(api, "asset").mockResolvedValue({
      ...widget,
      // A tag playlist keeps the item but does not play it.
      playlistsUsing: [
        { id: "playlist-0", name: "Arrivals by tag", plays: false },
        { id: "playlist-1", name: "Staff loop", plays: true },
      ],
    });
    const create = vi.spyOn(api, "createPlaylist");
    open(<AssignWidgetDialog asset={widget} onClose={vi.fn()} />);
    expect(
      await screen.findByRole("combobox", { name: "Playlist" }),
    ).toHaveTextContent("Staff loop");
    const user = await choose(/^Lobby/);
    await user.click(screen.getByRole("button", { name: "Schedule instead" }));
    await waitFor(() =>
      expect(path()).toBe("/schedules/new?playlist=playlist-1&screen=screen-1"),
    );
    expect(create).not.toHaveBeenCalled();
  });
});
