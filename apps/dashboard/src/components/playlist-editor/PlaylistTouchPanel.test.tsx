// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Playlist } from "../../api/types";
import { playlistKeys } from "../../data/playlists";
import { PlaylistTouchPanel } from "./PlaylistTouchPanel";

const { api } = vi.hoisted(() => ({
  api: { layouts: vi.fn(), setPlaylistInteraction: vi.fn() },
}));
vi.mock("../../api/client", async (original) => ({
  ...(await original<object>()),
  api,
}));

const playlist = {
  id: "loop",
  name: "Lobby loop",
  items: [],
} as unknown as Playlist;
const started = {
  ...playlist,
  interaction: {
    startLayoutId: "start",
    startLayoutName: "Welcome",
    published: false,
  },
};

function show(value: Playlist, canManage = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PlaylistTouchPanel
          playlist={value}
          canManage={canManage}
          csrf="csrf"
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

beforeEach(() => {
  api.layouts.mockResolvedValue({
    items: [
      { id: "start", name: "Welcome" },
      { id: "other", name: "Map", publishedRevision: 2 },
    ],
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("saves the chosen start page in the playlist", async () => {
  api.setPlaylistInteraction.mockResolvedValue(started);
  const client = show(playlist);
  const user = userEvent.setup();
  expect(screen.queryByRole("button", { name: "Open nothing" })).toBeNull();
  await user.click(screen.getByRole("combobox", { name: "First touch opens" }));
  await user.click(await screen.findByRole("option", { name: /Welcome/ }));
  await waitFor(() =>
    expect(api.setPlaylistInteraction).toHaveBeenCalledWith(
      "loop",
      "start",
      "csrf",
    ),
  );
  await waitFor(() =>
    expect(client.getQueryData(playlistKeys.detail("loop"))).toEqual(started),
  );
});

it("says that the start page is not published, and removes it", async () => {
  api.setPlaylistInteraction.mockResolvedValue(playlist);
  show(started);
  expect(await screen.findByText(/Not published yet/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Open nothing" }));
  expect(api.setPlaylistInteraction).toHaveBeenCalledWith("loop", null, "csrf");
});

it("only shows the start page to someone who cannot edit", async () => {
  show(started, false);
  expect(
    await screen.findByRole("combobox", { name: "First touch opens: Welcome" }),
  ).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Open nothing" })).toBeNull();
});
