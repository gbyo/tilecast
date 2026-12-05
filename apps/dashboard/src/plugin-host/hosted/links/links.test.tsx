// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PluginManifestV3 } from "@tilecast/plugin-sdk/manifest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderPluginRoute } from "../../testing";
import { builtinCapabilities } from "@/test/capabilities";
import { hostedLandingPage } from "../landing";
import type { PluginLinks } from "./api";
import { HostedLinksPage } from "./HostedLinksPage";
import { hasLinksPage } from "./model";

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
  id: "flyer_wall",
  name: "Flyer Wall",
  studio: { route: "/plugins/flyer-wall" },
  api: { basePaths: ["/plugins/flyer-wall"] },
  services: ["links.create@1"],
  instances: [],
  links: [
    {
      id: "signup",
      title: "Sign-up page",
      origins: ["https://forms.example.org"],
      counting: "total",
      maxLifetimeDays: 30,
    },
    {
      id: "partner",
      title: "Partner page",
      operator: true,
      counting: "screen",
      maxLifetimeDays: 400,
    },
  ],
} as unknown as PluginManifestV3;

const state: PluginLinks = {
  publicAddress: true,
  kinds: [
    {
      id: "signup",
      title: "Sign-up page",
      counting: "total",
      maxLifetimeDays: 30,
      operator: false,
      origins: ["https://forms.example.org"],
      approvedOrigins: [],
      links: [
        {
          code: "aB3dE5gH7j",
          kind: "signup",
          target: "https://forms.example.org/volunteer",
          expiresAt: new Date(
            Date.now() + 30 * 24 * 60 * 60 * 1000,
          ).toISOString(),
          url: "https://signs.example.org/api/v1/links/aB3dE5gH7j",
          createdAt: "2026-12-04T10:00:00Z",
          scans: 12,
        },
        {
          code: "Zz9Yy8Xx7W",
          kind: "signup",
          target: "https://forms.example.org/old",
          expiresAt: "2026-12-01T10:00:00Z",
          url: "https://signs.example.org/api/v1/links/Zz9Yy8Xx7W",
          createdAt: "2026-11-01T10:00:00Z",
          deletedAt: "2026-11-20T10:00:00Z",
          scans: 3,
        },
      ],
    },
    {
      id: "partner",
      title: "Partner page",
      counting: "screen",
      maxLifetimeDays: 400,
      operator: true,
      origins: [],
      approvedOrigins: [
        {
          origin: "https://partner.example.org",
          approvedAt: "2026-12-01T10:00:00Z",
        },
      ],
      links: [],
    },
  ],
};

function stub(data: PluginLinks) {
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
      if (method === "DELETE")
        return Promise.resolve(new Response(null, { status: 204 }));
      const body =
        method === "POST"
          ? {
              origin: "https://shop.example.org",
              approvedAt: "2026-12-04T10:00:00Z",
            }
          : path.includes("/links")
            ? data
            : { items: [] };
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

describe("public links page", () => {
  it("exists only for plugins that declare links, after webhooks", () => {
    expect(hasLinksPage(manifest)).toBe(true);
    expect(hasLinksPage({ ...manifest, links: [] })).toBe(false);
    expect(hostedLandingPage(manifest)).toBe("links");
  });

  it("shows the QR address, scans, and ended links without calling scans viewers", async () => {
    stub(state);
    renderPluginRoute(
      <HostedLinksPage pluginId="flyer_wall" manifest={manifest} />,
      {
        path: "/plugins/flyer-wall/links",
        role: "viewer",
      },
    );
    const card = await screen.findByRole("region", { name: /Sign-up page/ });
    expect(
      within(card).getByRole("textbox", { name: "QR code address" }),
    ).toHaveValue("https://signs.example.org/api/v1/links/aB3dE5gH7j");
    expect(within(card).getByText(/12 scans/)).toBeInTheDocument();
    expect(
      within(card).getByText("1 ended link, 3 scans in total."),
    ).toBeInTheDocument();
    expect(
      within(card).getByText("https://forms.example.org"),
    ).toBeInTheDocument();
    expect(screen.getByText(/not a count of people/)).toBeInTheDocument();
    // A viewer sees the links but cannot change them.
    expect(screen.queryByRole("button", { name: "Delete link" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("warns when the installation has no public address", async () => {
    stub({ ...state, publicAddress: false });
    renderPluginRoute(
      <HostedLinksPage pluginId="flyer_wall" manifest={manifest} />,
      {
        path: "/plugins/flyer-wall/links",
      },
    );
    expect(
      await screen.findByText(/Phones off this network cannot open them/),
    ).toBeVisible();
  });

  it("approves and removes operator origins and deletes a link", async () => {
    const sent = stub(state);
    const user = userEvent.setup();
    renderPluginRoute(
      <HostedLinksPage pluginId="flyer_wall" manifest={manifest} />,
      {
        path: "/plugins/flyer-wall/links",
      },
    );
    const partner = await screen.findByRole("region", { name: /Partner page/ });
    await user.type(
      within(partner).getByLabelText("Site to approve"),
      "https://shop.example.org",
    );
    await user.click(within(partner).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(sent).toContainEqual({
        method: "POST",
        path: "/api/v1/plugins/flyer_wall/link-kinds/partner/origins",
        body: JSON.stringify({ origin: "https://shop.example.org" }),
      }),
    );

    await user.click(within(partner).getByRole("button", { name: "Remove" }));
    await user.click(
      await screen.findByRole("button", { name: "Remove", hidden: false }),
    );
    await waitFor(() =>
      expect(sent.map((request) => request.path)).toContain(
        "/api/v1/plugins/flyer_wall/link-kinds/partner/origins?origin=https%3A%2F%2Fpartner.example.org",
      ),
    );

    const signup = screen.getByRole("region", { name: /Sign-up page/ });
    await user.click(
      within(signup).getByRole("button", { name: "Delete link" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Delete link", hidden: false }),
    );
    await waitFor(() =>
      expect(sent).toContainEqual({
        method: "DELETE",
        path: "/api/v1/plugins/flyer_wall/links/aB3dE5gH7j",
        body: undefined,
      }),
    );
  });
});
