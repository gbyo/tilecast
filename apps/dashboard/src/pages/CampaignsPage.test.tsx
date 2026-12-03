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
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { Campaign } from "../api/types";
import { CampaignsPage } from "./CampaignsPage";

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: {
      csrfToken: "csrf",
      user: { role: "viewer" },
      capabilities: ["campaign.edit"],
    },
  }),
}));

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <CampaignsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CampaignsPage library", () => {
  it("shows a retry state instead of the empty state when loading fails", async () => {
    const campaigns = vi
      .spyOn(api, "campaignPage")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });

    renderPage();

    expect(
      await screen.findByText("Campaigns could not be loaded."),
    ).toBeInTheDocument();
    expect(screen.queryByText("No campaigns yet")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("No campaigns yet")).toBeInTheDocument();
    expect(campaigns).toHaveBeenCalledTimes(2);
  });
});

describe("CampaignsPage editor timezones", () => {
  it("rejects offset choices in the campaign and block fields and saves named zones", async () => {
    const campaign: Campaign = {
      id: "campaign-1",
      name: "Lobby campaign",
      description: "",
      timezone: "UTC",
      destinations: [],
      draft: {
        name: "Lobby campaign",
        description: "",
        timezone: "UTC",
        destinations: [],
        blocks: [
          {
            id: "block-1",
            name: "Lobby content",
            contentType: "playlist",
            contentId: "playlist-1",
            priority: 0,
            type: "one_time",
            timezone: "UTC",
            oneTimeStart: "2026-01-01T08:00:00Z",
            oneTimeEnd: "2026-01-01T09:00:00Z",
            enabled: true,
          },
        ],
      },
      draftRevision: 1,
      status: "draft",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    vi.spyOn(api, "campaign").mockResolvedValue(campaign);
    vi.spyOn(api, "screens").mockResolvedValue({ items: [], total: 0 });
    vi.spyOn(api, "screenGroups").mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });
    vi.spyOn(api, "campaignPreflight").mockResolvedValue({
      valid: false,
      issues: [],
      blockCount: 1,
      destinationCount: 0,
      screenCount: 0,
      locationCount: 0,
      previewedScreenCount: 0,
      previewScreenLimit: 100,
    });
    vi.spyOn(api, "campaignReleases").mockResolvedValue({ items: [] });
    vi.spyOn(api, "publicationHistory").mockResolvedValue({ items: [] });
    const save = vi
      .spyOn(api, "updateCampaignDraft")
      .mockImplementation((_id, revision, snapshot) =>
        Promise.resolve({
          ...campaign,
          draft: snapshot,
          draftRevision: revision + 1,
        }),
      );
    const router = createMemoryRouter(
      [{ path: "/campaigns/:id", element: <CampaignsPage /> }],
      { initialEntries: ["/campaigns/campaign-1"] },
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
    const campaignZone = await screen.findByRole("combobox", {
      name: "Timezone",
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const blockZone = screen.getAllByRole("combobox", { name: "Timezone" })[1]!;
    for (const [field, query, label] of [
      [campaignZone, "america/new_york", "New York (America/New_York)"],
      [blockZone, "Asia/Tokyo", "Tokyo (Asia/Tokyo)"],
    ] as const) {
      await user.click(field);
      fireEvent.change(field, { target: { value: "+05:30" } });
      expect(
        screen.queryByRole("option", { name: /\+05:30/ }),
      ).not.toBeInTheDocument();
      await user.keyboard("{Escape}");
      expect(field).toHaveValue("UTC");
      await user.click(field);
      fireEvent.change(field, { target: { value: query } });
      await user.click(await screen.findByRole("option", { name: label }));
      expect(field).toHaveValue(label);
    }
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        "campaign-1",
        1,
        expect.objectContaining({
          timezone: "America/New_York",
          blocks: [expect.objectContaining({ timezone: "Asia/Tokyo" })],
        }),
        "csrf",
      ),
    );
  });
});
