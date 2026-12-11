// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  GitHubInstallReview,
  InstalledPackage,
  PackageFeed,
} from "../api/types";
import { hostedSettingsKey } from "../plugin-host/hosted/api";
import { renderPluginRoute } from "../plugin-host/testing";
import { capabilityRows } from "@tilecast/catalog/plugin-model";
import { feedChanges } from "./detail/feedChanges";
import { PackageFeedReview } from "./detail/PackageFeedReview";
import { PackageHostedPage } from "./packageHost";
import { packageHostManifest } from "./packageHostModel";

const packageId = "example.repository-status";
const connectionId = "6b0f5c1e-3a8e-4a49-9f39-1c1b2f8d4e10";

const installed = {
  packageId,
  version: "1.0.0",
  manifest: {
    name: "Repository Status",
    description: "GitHub repository status on every screen.",
    publisherId: "example",
    publisherName: "Example",
    license: "Apache-2.0",
    tilecastRange: ">=0.27.0",
  },
  digest: `sha256:${"a".repeat(64)}`,
  sourceKind: "custom",
  sourceReference: "https://github.com/example/repository-status",
  registryReference: "ghcr.io/example/repository-status",
  trust: "verified",
  installedAt: "2026-12-05T00:00:00Z",
  installedBy: null,
  activatedAt: "2026-12-05T00:00:00Z",
  hasRollback: false,
  contributions: [],
  capabilities: {
    services: ["settings.read@1", "http.fetch@1"],
    connections: [
      {
        id: "github",
        title: "GitHub",
        hosts: ["api.github.com"],
        methods: ["GET"],
        maxResponseBytes: 262144,
        timeoutSeconds: 10,
      },
    ],
  },
  settings: {
    organization: [
      {
        key: "github",
        label: "GitHub connection",
        control: "connection",
        connection: "github",
        required: true,
      },
      {
        key: "token",
        label: "Access token",
        control: "secret",
        maxLength: 512,
      },
    ],
  },
} as unknown as InstalledPackage;

const feeds: PackageFeed[] = [
  {
    id: "repositories",
    title: "Repositories",
    provider: `${packageId}.repositories`,
    expectedRefreshSeconds: 900,
    fields: [
      { key: "name", label: "Name", type: "text" },
      { key: "stars", label: "Stars", type: "number" },
    ],
  },
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stub(answers: Record<string, unknown>) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : null;
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const path = new URL(url, "http://localhost").pathname;
      const method = init?.method ?? request?.method ?? "GET";
      if (method !== "GET") {
        const text =
          typeof init?.body === "string"
            ? init.body
            : request
              ? await request.clone().text()
              : "";
        writes.push({ method, path, body: text ? JSON.parse(text) : {} });
      }
      const key = Object.keys(answers).find((candidate) =>
        path.endsWith(candidate),
      );
      return new Response(
        JSON.stringify({ data: key ? answers[key] : { items: [], total: 0 } }),
        { headers: { "Content-Type": "application/json" } },
      );
    }),
  );
  return writes;
}

describe("installed package configuration", () => {
  it("reads a package as a Plugin Manifest API 3 host with fixed https origins", () => {
    const manifest = packageHostManifest(installed);
    expect(manifest.api?.basePaths).toEqual([`/packages/${packageId}`]);
    expect(manifest.studio?.route).toBe(`/plugins/store/${packageId}`);
    expect(manifest.instances).toEqual([]);
    expect(manifest.connections).toEqual([
      {
        id: "github",
        title: "GitHub",
        type: "http",
        origins: ["https://api.github.com"],
        maxResponseBytes: 262144,
        timeoutSeconds: 10,
      },
    ]);
    expect(manifest.settings?.organization.map((field) => field.key)).toEqual([
      "github",
      "token",
    ]);
  });

  it("caches package settings per version so a retired field never seeds the form", () => {
    const next = `sha256:${"b".repeat(64)}`;
    expect(hostedSettingsKey(packageId, installed.digest)).not.toEqual(
      hostedSettingsKey(packageId, next),
    );
    expect(hostedSettingsKey(packageId, installed.digest)).not.toEqual(
      hostedSettingsKey(packageId),
    );
    expect(hostedSettingsKey("room_sign")).toEqual([
      "plugin-settings",
      "room_sign",
    ]);
  });

  it("lists a declared connection among the reviewed capabilities", () => {
    const rows = capabilityRows(installed.capabilities);
    expect(rows.some((row) => row.kind === "connection")).toBe(true);
  });

  it("edits package settings through the package route and leads back to the package", async () => {
    const writes = stub({
      [`/packages/${packageId}/settings/organization`]: {
        scope: "organization",
        values: { github: connectionId },
        secrets: { token: "not_set" },
        revision: 0,
      },
      [`/plugins/${packageId}/connections`]: {
        items: [
          {
            id: connectionId,
            definition: "github",
            name: "GitHub",
            origins: ["https://api.github.com"],
            status: "ready",
          },
        ],
        total: 1,
      },
      [`/packages/${packageId}`]: installed,
    });
    renderPluginRoute(<PackageHostedPage page="settings" />, {
      path: `/plugins/store/${packageId}/settings`,
      patterns: ["/plugins/store/:id/settings"],
      role: "owner",
    });
    expect(
      await screen.findByRole("heading", { name: "Settings" }),
    ).toBeVisible();
    const back = screen.getByRole("link", {
      name: /Back to Repository Status/,
    });
    expect(back).toHaveAttribute("href", `/plugins/store/${packageId}`);
    // A package is managed from its own page: no plugin menu here.
    expect(
      screen.queryByRole("button", { name: /More actions/i }),
    ).not.toBeInTheDocument();
    const token = await screen.findByLabelText("Access token");
    fireEvent.change(token, { target: { value: "github_pat_example" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({
      method: "PUT",
      path: `/api/v1/packages/${packageId}/settings/organization`,
      body: {
        values: { github: connectionId },
        secrets: { token: "github_pat_example" },
        expectedRevision: 0,
      },
    });
  }, 15_000);

  it("shows a package feed that waits for its first publication", async () => {
    const dataset = {
      id: "d1",
      feed: "repositories",
      feedVersion: 1,
      title: "Repositories",
      provider: `${packageId}.repositories`,
      name: "Repositories",
      revision: 0,
      records: 0,
      stale: false,
      state: "pending",
      imageIssues: 0,
      overrides: 0,
      widgetsUsing: 1,
      layoutsUsing: 2,
    };
    stub({
      [`/plugins/${packageId}/feeds`]: { items: [dataset], total: 1 },
      [`/plugins/${packageId}/feeds/d1/records`]: {
        dataset,
        fields: [],
        items: [],
        total: 0,
      },
      [`/packages/${packageId}`]: { ...installed, feeds },
    });
    const patterns = [
      "/plugins/store/:id/feeds",
      "/plugins/store/:id/feeds/:datasetId",
    ];
    renderPluginRoute(<PackageHostedPage page="feeds" />, {
      path: `/plugins/store/${packageId}/feeds`,
      patterns,
    });
    expect(await screen.findByText("Waiting for data")).toBeVisible();
    expect(
      screen.getByText(/Used by 1 Widget · Used by 2 Layouts/),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Records" })).toHaveAttribute(
      "href",
      `/plugins/store/${packageId}/feeds/d1`,
    );
    cleanup();
    renderPluginRoute(<PackageHostedPage page="feed" />, {
      path: `/plugins/store/${packageId}/feeds/d1`,
      patterns,
    });
    expect(
      await screen.findByText(/The plugin has not published data yet/),
    ).toBeVisible();
  });

  it("names the Data Sources a package publishes and what an update changes", () => {
    const review = {
      feeds: [
        { ...feeds[0]!, fields: [feeds[0]!.fields[0]!] },
        { ...feeds[0]!, id: "releases", title: "Releases" },
      ],
    } as unknown as GitHubInstallReview;
    renderPluginRoute(
      <PackageFeedReview review={review} installed={{ ...installed, feeds }} />,
      { path: "/", patterns: ["/"] },
    );
    const rows = screen.getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("RepositoriesChanged");
    expect(rows[0]).toHaveTextContent("Fields: Name");
    expect(rows[1]).toHaveTextContent("ReleasesNew");
    expect(screen.getByText(/refuses the update while/)).toBeVisible();
    expect(
      feedChanges([], feeds).map(({ feed, change }) => [feed.id, change]),
    ).toEqual([["repositories", "removed"]]);
  });

  it("says so when a package declares nothing to configure", async () => {
    stub({
      [`/packages/${packageId}`]: {
        ...installed,
        settings: undefined,
        capabilities: { services: [] },
      },
    });
    renderPluginRoute(<PackageHostedPage page="connections" />, {
      path: `/plugins/store/${packageId}/connections`,
      patterns: ["/plugins/store/:id/connections"],
    });
    expect(
      await screen.findByText("This package declares no such configuration."),
    ).toBeVisible();
  });
});
