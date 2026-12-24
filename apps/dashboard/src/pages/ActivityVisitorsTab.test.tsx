// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { getVisitorReport } from "../api/domains/activity";
import { VisitorsTab } from "./ActivityVisitorsTab";

vi.mock("../api/domains/activity", async (original) => ({
  ...(await original<typeof import("../api/domains/activity")>()),
  getVisitorReport: vi.fn(),
}));

const empty = {
  sessions: 0,
  averageDurationMs: 0,
  averagePages: 0,
  actions: 0,
  topActions: [],
  screens: [],
};
const range = {
  from: "2026-12-01T00:00:00.000Z",
  to: "2026-12-02T00:00:00.000Z",
};

function show(filters: Record<string, string> = {}) {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter>
        <VisitorsTab range={range} filters={filters} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

it("reports sessions, actions and screens, and names what is gone", async () => {
  vi.mocked(getVisitorReport).mockResolvedValue({
    sessions: 12,
    averageDurationMs: 60_000,
    averagePages: 2.5,
    actions: 31,
    topActions: [
      {
        layoutId: "layout-1",
        layoutName: "Lobby home",
        placementId: "menu",
        label: "Lunch menu",
        uses: 30,
        sessions: 9,
      },
      {
        layoutId: "layout-2",
        layoutName: "",
        placementId: "old",
        label: "",
        uses: 1,
        sessions: 1,
      },
    ],
    screens: [
      {
        screenId: "screen-1",
        screenName: "Lobby",
        sessions: 12,
        averageDurationMs: 60_000,
        actions: 31,
      },
    ],
  });
  show({ screen: "screen-1", group: "" });
  const actions = within(
    await screen.findByRole("table", { name: "Most used tap actions" }),
  );
  expect(
    actions.getByRole("row", { name: "Lunch menu Lobby home 30 9" }),
  ).toBeVisible();
  expect(
    actions.getByRole("row", {
      name: "No longer in the Layout Deleted Layout 1 1",
    }),
  ).toBeVisible();
  expect(screen.getByRole("link", { name: "Lobby" })).toHaveAttribute(
    "href",
    "/screens/screen-1",
  );
  expect(getVisitorReport).toHaveBeenCalledWith({
    ...range,
    screen: "screen-1",
    group: undefined,
  });
});

it("shows sessions that arrive while the tab is open", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    vi.mocked(getVisitorReport)
      .mockResolvedValueOnce(empty)
      .mockResolvedValue({ ...empty, sessions: 4 });
    show();
    expect(await screen.findByText("No visitor sessions")).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(await screen.findByText("4")).toBeVisible();
    expect(screen.queryByText("No visitor sessions")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("says what starts a session when there is none", async () => {
  vi.mocked(getVisitorReport).mockResolvedValue(empty);
  show();
  expect(await screen.findByText("No visitor sessions")).toBeVisible();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
});
