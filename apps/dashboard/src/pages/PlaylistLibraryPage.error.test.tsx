// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { PlaylistLibraryPage } from "./PlaylistLibraryPage";

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: { csrfToken: "csrf", user: { role: "viewer" } },
  }),
}));

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <PlaylistLibraryPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PlaylistLibraryPage loading", () => {
  it("shows a retry state instead of the empty state when loading fails", async () => {
    const playlists = vi
      .spyOn(api, "playlistPage")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
    vi.spyOn(api, "packagePlaylists").mockResolvedValue([]);

    renderPage();

    expect(
      await screen.findByText("Playlists could not be loaded."),
    ).toBeInTheDocument();
    expect(screen.queryByText("No playlists yet")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("No playlists yet")).toBeInTheDocument();
    expect(playlists).toHaveBeenCalledTimes(2);
  });

  it("shows no empty library while managed presentations are still loading", async () => {
    vi.spyOn(api, "playlistPage").mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });
    let finish: (items: []) => void = () => {};
    vi.spyOn(api, "packagePlaylists").mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );

    renderPage();

    await waitFor(() => expect(api.playlistPage).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("No playlists yet")).not.toBeInTheDocument();

    finish([]);
    expect(await screen.findByText("No playlists yet")).toBeInTheDocument();
  });

  it("offers to clear a filter that matches nothing", async () => {
    vi.spyOn(api, "packagePlaylists").mockResolvedValue([]);
    const playlistPage = vi
      .spyOn(api, "playlistPage")
      .mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
    renderPage();
    expect(await screen.findByText("No playlists yet")).toBeInTheDocument();
    const search = screen.getByRole("searchbox", { name: "Search playlists" });
    fireEvent.change(search, { target: { value: "nothing" } });
    fireEvent.blur(search);
    expect(
      await screen.findByText("No matching playlists"),
    ).toBeInTheDocument();
    expect(playlistPage).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByText("No playlists yet")).toBeInTheDocument();
    expect(search).toHaveValue("");
  });
});
