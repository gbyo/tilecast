// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PluginManifestV3 } from "@tilecast/plugin-sdk/manifest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderPluginRoute } from "../../testing";
import { toast } from "@/components/ui/toast";
import { builtinCapabilities } from "@/test/capabilities";
import { hostedLandingPage } from "../landing";
import type { ModerationItem, ModerationQueue } from "./api";
import { HostedModerationPage } from "./HostedModerationPage";
import { hasModerationPage } from "./model";

vi.mock("@/auth/AuthProvider", () => ({
  useAuth: () => ({
    status: {
      authenticated: true,
      csrfToken: "csrf",
      user: { id: "owner", role: "owner" },
      capabilities: builtinCapabilities("owner"),
    },
  }),
}));

const manifest = {
  apiVersion: 3,
  id: "photo_wall",
  name: "Photo Wall",
  studio: { route: "/plugins/photo-wall" },
  api: { basePaths: ["/plugins/photo-wall"] },
  services: ["moderation.submit@1"],
  instances: [],
  moderation: [
    {
      id: "photos",
      title: "Photo submissions",
      reviewer: "review",
      pendingRetentionDays: 14,
      fields: [],
    },
  ],
} as unknown as PluginManifestV3;

const queue: ModerationQueue = {
  id: "photos",
  title: "Photo submissions",
  reviewer: "review",
  pending: 2,
  maxPending: 1000,
  takedownsPending: 1,
  hasMedia: true,
  canReview: true,
  fields: [
    { key: "caption", label: "Caption", control: "text" },
    {
      key: "email",
      label: "Email",
      control: "text",
      personal: { retentionDays: 30 },
    },
  ],
};

const pending: ModerationItem[] = [
  {
    itemId: "a",
    state: "pending",
    source: "Web form",
    fields: { caption: "Spring fair", email: "parent@example.org" },
    media: [
      { position: 0, status: "ready" },
      { position: 1, status: "failed", failure: "fetch_failed" },
    ],
    submittedAt: "2026-12-04T10:00:00Z",
    expiresAt: "2026-12-18T10:00:00Z",
    contentPurged: false,
    takedownPending: false,
  },
  {
    itemId: "b",
    state: "pending",
    fields: { caption: "Bake sale" },
    media: [],
    submittedAt: "2026-12-04T11:00:00Z",
    expiresAt: "2026-12-18T11:00:00Z",
    contentPurged: false,
    takedownPending: false,
  },
];

function stub(current: ModerationQueue, items: ModerationItem[]) {
  const sent: { method: string; path: string; body?: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const path =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const method = init?.method ?? "GET";
      if (method !== "GET")
        sent.push({ method, path, body: init?.body as string | undefined });
      let body: unknown = { items: [] };
      if (path.endsWith("/moderation")) body = [current];
      if (path.includes("/items?")) {
        const after = new URLSearchParams(path.split("?")[1]).get("after");
        const start = after
          ? items.findIndex((item) => item.itemId === after) + 1
          : 0;
        body = items.slice(start, start + 50);
      }
      if (path.endsWith("/decisions"))
        body = [
          { itemId: "a", state: "approved" },
          { itemId: "b", state: "pending", code: "hook_failed" },
        ];
      if (path.endsWith("/takedown"))
        body = { itemId: "a", state: "taken_down" };
      return Promise.resolve(new Response(JSON.stringify({ data: body })));
    }),
  );
  return sent;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("moderation page", () => {
  it("exists only for plugins that declare queues", () => {
    expect(hasModerationPage(manifest)).toBe(true);
    expect(hasModerationPage({ ...manifest, moderation: [] })).toBe(false);
    expect(hostedLandingPage(manifest)).toBe("moderation");
  });

  it("shows fields, personal markers, images, and a pending takedown", async () => {
    stub(queue, pending);
    renderPluginRoute(
      <HostedModerationPage pluginId="photo_wall" manifest={manifest} />,
      { path: "/plugins/photo-wall/moderation" },
    );
    expect(await screen.findByText("Spring fair")).toBeVisible();
    expect(screen.getAllByText("Personal")).toHaveLength(2);
    expect(screen.getByRole("img", { name: "Image 1" })).toHaveAttribute(
      "src",
      "/api/v1/plugins/photo_wall/moderation/photos/items/a/media/0",
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Image 1" }));
    expect(
      await screen.findByRole("dialog", { name: "Image 1" }),
    ).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.getByText("The image could not be fetched.")).toBeVisible();
    expect(
      screen.getByText(/1 taken-down item is still waiting/),
    ).toBeVisible();
  });

  it("can reach and review items beyond the first fifty", async () => {
    const items = Array.from({ length: 51 }, (_, index) => ({
      ...pending[0]!,
      itemId: `item-${index}`,
      state: "approved" as const,
      media: [],
    }));
    stub(queue, items);
    const user = userEvent.setup();
    renderPluginRoute(
      <HostedModerationPage pluginId="photo_wall" manifest={manifest} />,
      { path: "/plugins/photo-wall/moderation" },
    );
    await user.selectOptions(await screen.findByLabelText("Show"), "approved");
    await screen.findByText("item-49");
    expect(screen.queryByText("item-50")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("item-50")).toBeVisible();
    expect(screen.getByRole("button", { name: "Take down" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Previous" }));
    expect(await screen.findByText("item-49")).toBeVisible();
  });

  it("decides selected items and reports a decision the plugin refused", async () => {
    const sent = stub(queue, pending);
    const added = vi.spyOn(toast, "add");
    const user = userEvent.setup();
    renderPluginRoute(
      <HostedModerationPage pluginId="photo_wall" manifest={manifest} />,
      { path: "/plugins/photo-wall/moderation" },
    );
    await user.click(await screen.findByRole("checkbox", { name: "Select a" }));
    await user.click(screen.getByRole("checkbox", { name: "Select b" }));
    await user.click(screen.getByRole("button", { name: "Approve 2 items" }));
    await waitFor(() =>
      expect(sent).toContainEqual({
        method: "POST",
        path: "/api/v1/plugins/photo_wall/moderation/photos/decisions",
        body: JSON.stringify({
          decisions: [
            { itemId: "a", decision: "approved" },
            { itemId: "b", decision: "approved" },
          ],
        }),
      }),
    );
    await waitFor(() =>
      expect(added).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "1 decision was not recorded",
          type: "error",
        }),
      ),
    );
  });

  it("takes down an approved item after confirmation", async () => {
    const approved = { ...pending[0]!, state: "approved" as const };
    const sent = stub(queue, [approved]);
    const user = userEvent.setup();
    renderPluginRoute(
      <HostedModerationPage pluginId="photo_wall" manifest={manifest} />,
      { path: "/plugins/photo-wall/moderation" },
    );
    await user.selectOptions(await screen.findByLabelText("Show"), "approved");
    await user.click(await screen.findByRole("button", { name: "Take down" }));
    await user.click(
      await screen.findByRole("button", { name: "Take down", hidden: false }),
    );
    await waitFor(() =>
      expect(sent.map((request) => request.path)).toContain(
        "/api/v1/plugins/photo_wall/moderation/photos/items/a/takedown",
      ),
    );
  });

  it("asks for the reviewer capability instead of listing items", async () => {
    stub({ ...queue, canReview: false }, pending);
    renderPluginRoute(
      <HostedModerationPage pluginId="photo_wall" manifest={manifest} />,
      { path: "/plugins/photo-wall/moderation" },
    );
    expect(
      await screen.findByText(/does not hold the reviewer capability/),
    ).toBeVisible();
    expect(screen.queryByText("Spring fair")).toBeNull();
  });
});
