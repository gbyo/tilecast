// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { PresentationOverride } from "../../api/types";
import { ScreenQuickPresentCard } from "./ScreenQuickPresentCard";

const session: PresentationOverride = {
  id: "session-1",
  targetType: "screen",
  targetId: "screen-1",
  targetName: "Cafeteria",
  contentType: "asset",
  contentId: "weather",
  contentName: "Weather",
  durationSeconds: 0,
  startedAt: "2026-12-16T12:00:00Z",
  afterAction: "resume",
  wakeDisplay: false,
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mount(items: PresentationOverride[], canManage = true) {
  const list = vi.spyOn(api, "presentationOverrides").mockResolvedValue({
    items,
    total: items.length,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <ScreenQuickPresentCard
        screenId="screen-1"
        groupId="group-1"
        canManage={canManage}
        csrfToken="token"
      />
    </QueryClientProvider>,
  );
  return list;
}

describe("ScreenQuickPresentCard", () => {
  it("ends the screen session and refetches active sessions", async () => {
    const stop = vi
      .spyOn(api, "stopPresentationOverride")
      .mockResolvedValue(session);
    const list = mount([session]);
    expect(await screen.findByText("Weather")).toBeVisible();
    expect(screen.getByText("Until stopped")).toBeVisible();
    list.mockResolvedValue({ items: [], total: 0 });
    fireEvent.click(screen.getByRole("button", { name: "End Quick Present" }));
    await waitFor(() =>
      expect(stop).toHaveBeenCalledWith("session-1", "token"),
    );
    await waitFor(() =>
      expect(screen.queryByText("Weather")).not.toBeInTheDocument(),
    );
  });

  it("shows matching group sessions but not unrelated or expired sessions", async () => {
    mount([
      {
        ...session,
        id: "group-session",
        targetType: "group",
        targetId: "group-1",
        contentName: "Group weather",
      },
      {
        ...session,
        id: "unrelated",
        targetId: "screen-2",
        contentName: "Other display",
      },
      {
        ...session,
        id: "expired",
        expiresAt: "2000-01-01T00:00:00Z",
        contentName: "Expired",
      },
    ]);
    expect(await screen.findByText("Group weather")).toBeVisible();
    expect(screen.queryByText("Other display")).not.toBeInTheDocument();
    expect(screen.queryByText("Expired")).not.toBeInTheDocument();
  });

  it("does not offer the mutation without assignment permission", async () => {
    mount([session], false);
    expect(await screen.findByText("Weather")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "End Quick Present" }),
    ).not.toBeInTheDocument();
  });
});
