// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import type { LayoutPlacement, LayoutTapAction } from "../api/types";
import { LayoutPreviewPage } from "./LayoutPreviewPage";

const mocks = vi.hoisted(() => ({
  layout: vi.fn(),
  playlist: vi.fn(),
  settings: vi.fn(),
}));
vi.mock("../api/client", async (original) => {
  const module = await original<{ api: object }>();
  return { ...module, api: { ...module.api, ...mocks } };
});
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ status: { authenticated: true } }),
}));
vi.mock("./PlaylistPreviewPage", () => ({
  PlaylistPreviewPage: ({ onComplete }: { onComplete: () => void }) => (
    <button onClick={onComplete}>End of playlist</button>
  ),
}));

const card = (label: string, activate: LayoutTapAction): LayoutPlacement => ({
  id: label,
  type: "primitive",
  name: label,
  x: 0,
  y: 0,
  width: 400,
  height: 200,
  layer: 0,
  opacity: 1,
  visible: true,
  locked: false,
  primitive: { kind: "rectangle" },
  interaction: { label, on: { activate } },
});
const layout = (
  id: string,
  publishedRevision: number | null,
  ...placements: LayoutPlacement[]
) => ({
  id,
  name: `Layout ${id}`,
  publishedRevision,
  draft: {
    schemaVersion: 2,
    canvas: {
      width: 1920,
      height: 1080,
      orientation: "landscape",
      backgroundColor: "#000000",
      safeAreaPercent: 5,
    },
    placements,
    interaction: { idleSeconds: 20, warningSeconds: 5 },
  },
});

async function open(id: string) {
  render(
    <MemoryRouter initialEntries={[`/layouts/${id}/preview`]}>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <Routes>
          <Route path="/layouts/:id/preview" element={<LayoutPreviewPage />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await pass(50);
}
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const tap = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  // A new page ignores taps for a moment, as on a Player.
  await pass(400);
};

beforeEach(() => {
  vi.useFakeTimers();
  mocks.settings.mockResolvedValue({ values: {} });
  mocks.playlist.mockResolvedValue({ id: "p", name: "Tour", items: [] });
  const pages: Record<string, object> = {
    start: layout(
      "start",
      1,
      card("Rooms", { action: "open_layout", layoutId: "rooms" }),
      card("Tour", { action: "open_playlist", playlistId: "p" }),
      card("Unused", { action: "home" }),
    ),
    rooms: layout(
      "rooms",
      null,
      card("Room 12", { action: "open_layout", layoutId: "room" }),
    ),
    room: layout("room", 1, card("Leave", { action: "back" })),
    plain: layout("plain", 1),
  };
  mocks.layout.mockImplementation((id: string) =>
    pages[id]
      ? Promise.resolve(pages[id])
      : Promise.reject(new Error("not found")),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("follows taps, and offers a way back on a page without one", async () => {
  await open("start");
  expect(screen.queryByRole("button", { name: "Unused" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Home" })).toBeNull();
  await tap("Rooms");
  expect(screen.getByText(/Layout rooms is not published/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Home" })).toBeVisible();
  await tap("Room 12");
  expect(screen.getByText("Showing Layout room")).toBeVisible();
  // This page has its own control.
  expect(screen.queryByRole("button", { name: "Home" })).toBeNull();
  await tap("Leave");
  await tap("Home");
  expect(screen.getByRole("button", { name: "Tour" })).toBeVisible();
});

it("goes back after a playlist played once", async () => {
  await open("start");
  await tap("Tour");
  expect(screen.getByRole("button", { name: "Home" })).toBeVisible();
  await tap("End of playlist");
  expect(screen.getByRole("button", { name: "Tour" })).toBeVisible();
});

it("asks for the visitor and then starts over", async () => {
  await open("start");
  await tap("Rooms");
  await pass(15_000);
  expect(screen.getByText("Are you still there?")).toBeVisible();
  await tap("Continue");
  expect(screen.queryByText("Are you still there?")).toBeNull();
  expect(screen.getByRole("button", { name: "Room 12" })).toBeVisible();
  await pass(21_000);
  expect(screen.getByRole("button", { name: "Rooms" })).toBeVisible();
});

it("adds nothing to a Layout without actions", async () => {
  await open("plain");
  expect(screen.queryByRole("button", { name: "Show tap areas" })).toBeNull();
  await pass(60_000);
  expect(screen.queryByText("Are you still there?")).toBeNull();
});
