// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlaylistCollection } from "./PlaylistCollection";
import type {
  PlaylistLibraryItem,
  PlaylistLibraryView,
} from "./playlistLibraryModel";

const previewItems = ["Portrait", "Landscape", "Square", "Wide"].map(
  (name) => ({
    id: name,
    name,
    type: "image" as const,
    thumbnailUrl: `/${name}.png`,
  }),
);

const lobby: PlaylistLibraryItem = {
  id: "lobby",
  name: "Lobby",
  description: "Front desk",
  revision: 2,
  createdAt: "2026-07-01T12:00:00Z",
  updatedAt: "2026-07-01T12:00:00Z",
  itemCount: 4,
  sourceType: "static",
  previewItems,
};

function renderCollection(
  playlist: PlaylistLibraryItem,
  view: PlaylistLibraryView = "grid",
  onSelect = vi.fn(),
) {
  return render(
    <MemoryRouter>
      <PlaylistCollection
        view={view}
        entries={[
          {
            playlist,
            actions: [
              { actions: [{ id: "open", label: "Edit playlist", onSelect }] },
            ],
          },
        ]}
      />
    </MemoryRouter>,
  );
}

afterEach(cleanup);

describe("playlist cards", () => {
  it("links to the playlist and summarizes it", () => {
    renderCollection(lobby);
    const card = screen.getByRole("article", { name: "Lobby" });
    expect(within(card).getByRole("link", { name: "Lobby" })).toHaveAttribute(
      "href",
      "/playlists/lobby",
    );
    expect(within(card).getByText(/^4 items · Updated/)).toBeInTheDocument();
    expect(within(card).getByText("Front desk")).toBeInTheDocument();
    expect(within(card).queryByText("Standard")).not.toBeInTheDocument();
  });

  it("shows every preview whole, whatever its shape", () => {
    const { container } = renderCollection(lobby);
    const images = [...container.querySelectorAll("img")];
    expect(images.map((image) => image.getAttribute("src"))).toEqual(
      previewItems.map((item) => item.thumbnailUrl),
    );
    for (const image of images) {
      expect(image).toHaveClass("object-contain");
      expect(image.parentElement).toHaveClass("aspect-video");
    }
  });

  it("keeps the same number of tiles for any item count", () => {
    const tiles = (itemCount: number, shown: number) => {
      const { container, unmount } = renderCollection({
        ...lobby,
        itemCount,
        previewItems: previewItems.slice(0, shown),
      });
      const count = container.querySelectorAll(".aspect-video").length;
      unmount();
      return count;
    };
    expect([tiles(0, 0), tiles(1, 1), tiles(3, 3), tiles(120, 4)]).toEqual([
      5, 5, 5, 5,
    ]);
  });

  it("counts only the items the strip does not show", () => {
    const { rerender, container } = renderCollection({
      ...lobby,
      itemCount: 120,
    });
    expect(screen.getByText("+116")).toBeInTheDocument();
    rerender(
      <MemoryRouter>
        <PlaylistCollection
          view="grid"
          entries={[{ playlist: lobby, actions: [] }]}
        />
      </MemoryRouter>,
    );
    expect(container).not.toHaveTextContent("+");
  });

  it("falls back to the item name when its picture fails to load", () => {
    const { container } = renderCollection(lobby);
    fireEvent.error(container.querySelector("img")!);
    expect(screen.getByText("Portrait")).toBeInTheDocument();
  });

  it("badges tag-driven playlists and unpublished changes only", () => {
    const { unmount } = renderCollection({
      ...lobby,
      sourceType: "tag",
      hasUnpublishedChanges: true,
    });
    expect(screen.getByText("Tag-driven")).toBeInTheDocument();
    expect(screen.getByText("Unpublished changes")).toBeInTheDocument();
    unmount();
    renderCollection({
      ...lobby,
      itemCount: 0,
      previewItems: [],
      hasUnpublishedChanges: true,
    });
    expect(screen.getByText("No content yet")).toBeInTheDocument();
    expect(screen.queryByText("Unpublished changes")).not.toBeInTheDocument();
  });
});

describe("playlist list", () => {
  it("shows one row per playlist with its cover and item count", () => {
    const { container } = renderCollection(lobby, "list");
    const row = screen.getByRole("row", { name: /Lobby/ });
    expect(within(row).getByRole("link", { name: "Lobby" })).toHaveAttribute(
      "href",
      "/playlists/lobby",
    );
    expect(within(row).getByRole("cell", { name: "4" })).toBeInTheDocument();
    expect(container.querySelectorAll("img")).toHaveLength(1);
    expect(
      within(row).getByRole("button", { name: "Actions for Lobby" }),
    ).toBeInTheDocument();
  });
});
