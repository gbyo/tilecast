// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { DataSource, DataSourceDefinition } from "../api/types";
import {
  iconForIdentifier,
  resolveSetup,
  sourceIcon,
} from "../content/dataSourceProviderMeta";
import { DataSourcesPage } from "./DataSourcesPage";
import userEvent from "@testing-library/user-event";
import { builtinCapabilities } from "../test/capabilities";

// The page renders a card list for narrow screens and a table for wide ones,
// and hides one with CSS. jsdom applies no CSS, so tests read the table.
const desktop = async () => within(await screen.findByRole("table"));

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: {
      csrfToken: "csrf-token",
      user: { id: "user-1", role: "administrator" },
      capabilities: builtinCapabilities("administrator"),
    },
  }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// A release-defined Data Source whose provider ID is NOT present in any TypeScript union,
// hardcoded copy map, or icon switch. The open `DataSourceProvider` contract accepts it,
// and Studio must render it entirely from catalog metadata.
// The plain string ID assigns directly to DataSourceProvider, proving the union is open.
const fakeDefinition: DataSourceDefinition = {
  id: "campus-alert",
  version: 1,
  name: "Campus Alert",
  description: "Publish a campus-wide alert as a typed object.",
  category: "Information",
  icon: "beacon", // an icon identifier the Studio does not know
  configurationSchema: { fields: [] },
  defaultConfiguration: {},
  outputSchema: {
    kind: "object",
    fields: [{ key: "headline", label: "Headline", type: "text" }],
  },
  adapterId: "manual_object",
  refreshBehavior: "manual",
  requiresManifestV13: true,
  setup: {
    eyebrow: "Release-defined information",
    tip: "Keep alerts short and actionable.",
    steps: ["Enter the alert.", "Save and connect a Widget."],
  },
};

describe("release-defined Data Source Studio metadata", () => {
  it("resolves setup copy from catalog metadata for an ID not hardcoded in TypeScript", () => {
    const copy = resolveSetup(fakeDefinition.id, fakeDefinition);
    expect(copy.eyebrow).toBe("Release-defined information");
    expect(copy.description).toBe(
      "Publish a campus-wide alert as a typed object.",
    );
    expect(copy.tip).toBe("Keep alerts short and actionable.");
    expect(copy.steps).toHaveLength(2);
  });

  it("keeps hardcoded copy for legacy providers", () => {
    const legacy: DataSourceDefinition = {
      ...fakeDefinition,
      id: "calendar",
      legacyEditor: true,
    };
    const copy = resolveSetup("calendar", legacy);
    expect(copy.eyebrow).toBe("iCalendar feed");
  });

  it("falls back to a safe icon for an unknown icon identifier", () => {
    const { container } = render(iconForIdentifier("beacon"));
    // The default icon renders rather than crashing the gallery.
    expect(container.querySelector("svg")).toBeInTheDocument();
  });

  it("uses the definition icon for a release-defined source", () => {
    const { container } = render(sourceIcon(fakeDefinition.id, fakeDefinition));
    expect(container.querySelector("svg")).toBeInTheDocument();
  });
});

describe("Data Source card actions", () => {
  const source = {
    id: "source-1",
    provider: "rss",
    name: "District news",
    description: "",
    configuration: {},
    createdAt: "2026-07-21T12:00:00Z",
    updatedAt: "2026-07-21T12:00:00Z",
    status: "ready",
    diagnostics: {},
    fields: [],
    cachedRecordCount: 4,
    widgetUsage: [],
    bindingUsage: [],
  } as unknown as DataSource;
  const formSource = {
    ...source,
    id: "form-1",
    provider: "form",
    name: "Staff announcements",
  } as DataSource;

  const feedSource = {
    ...source,
    id: "feed-1",
    provider: "acme.fleet.screens",
    name: "Screen status",
  } as DataSource;

  function renderPage() {
    vi.spyOn(api, "listDataSourcesPage").mockResolvedValue({
      items: [source, formSource, feedSource],
      total: 3,
      page: 1,
      pageSize: 100,
    });
    vi.spyOn(api, "contentDefinitions").mockResolvedValue({
      revision: "1",
      compilerVersion: "1",
      fingerprint: "test",
      widgets: [],
      dataSources: [],
    });
    // The Forms plugin hides its provider from the generic gallery through
    // its contribution; the generic list honors that without naming Forms.
    vi.spyOn(api, "providerCatalog").mockResolvedValue({
      revision: 1,
      providers: [
        {
          id: "form",
          role: "data_source",
          label: "Form",
          group: "Interactive",
          description: "Collect submissions.",
          capabilities: {},
          uiHints: { gallery: "hidden" },
        },
        {
          id: "acme.fleet.screens",
          role: "data_source",
          label: "Screens",
          group: "Fleet",
          description: "Screens.",
          capabilities: {},
          uiHints: { gallery: "hidden", library: "managed" },
        },
      ],
    });
    return render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter>
          <DataSourcesPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it("duplicates a Data Source from its right-click menu", async () => {
    const duplicate = vi
      .spyOn(api, "duplicateDataSource")
      .mockResolvedValue({ ...source, id: "source-2" });
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(any-hover: hover) and (any-pointer: fine)",
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    renderPage();
    fireEvent.contextMenu(await (await desktop()).findByText("District news"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    await waitFor(() =>
      expect(duplicate).toHaveBeenCalledWith("source-1", "csrf-token"),
    );
  });

  it("keeps Forms out of the Data Source library", async () => {
    renderPage();
    expect(
      await (await desktop()).findByText("District news"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Staff announcements")).toBeNull();
  });

  it("lists a plugin feed without offering to change it", async () => {
    renderPage();
    const row = (await (await desktop()).findByText("Screen status")).closest(
      "tr",
    )!;
    fireEvent.click(within(row).getByRole("button", { name: /Screen status/ }));
    expect(await screen.findByRole("menuitem", { name: "Open" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Duplicate" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  });

  it("shows only the load error when the list query fails", async () => {
    vi.spyOn(api, "listDataSourcesPage").mockRejectedValue(
      new Error("Network unavailable"),
    );
    vi.spyOn(api, "contentDefinitions").mockResolvedValue({
      revision: "1",
      compilerVersion: "1",
      fingerprint: "test",
      widgets: [],
      dataSources: [],
    });
    vi.spyOn(api, "providerCatalog").mockResolvedValue({
      revision: 1,
      providers: [],
    });
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter>
          <DataSourcesPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText("Data Sources could not be loaded."),
    ).toBeInTheDocument();
    expect(screen.queryByText("No Data Sources yet")).toBeNull();
  });

  it("confirms in a dialog before deleting a Data Source", async () => {
    const remove = vi
      .spyOn(api, "deleteDataSource")
      .mockResolvedValue(undefined);
    renderPage();
    fireEvent.click(
      await (
        await desktop()
      ).findByRole("button", { name: "Actions for District news" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(
      await screen.findByRole("alertdialog", { name: "Delete District news?" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(
      (await desktop()).getByRole("button", {
        name: "Actions for District news",
      }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete",
      }),
    );
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith("source-1", "csrf-token"),
    );
  });

  it("narrows the server query through the provider facet", async () => {
    const list = vi
      .spyOn(api, "listDataSourcesPage")
      .mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
    vi.spyOn(api, "contentDefinitions").mockResolvedValue({
      revision: "1",
      compilerVersion: "1",
      fingerprint: "test",
      widgets: [],
      dataSources: [{ id: "rss", name: "RSS" } as DataSourceDefinition],
    });
    vi.spyOn(api, "providerCatalog").mockResolvedValue({
      revision: 1,
      providers: [],
    });
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter>
          <DataSourcesPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("combobox", {
        name: "Filter by Data Source provider",
      }),
    );
    await user.click(await screen.findByRole("option", { name: "RSS" }));

    await waitFor(() =>
      expect(
        list.mock.calls.some((call) => call[0]?.get("provider") === "rss"),
      ).toBe(true),
    );
    expect(
      screen.getByRole("combobox", { name: "Filter by Data Source provider" }),
    ).toHaveTextContent("RSS");
  });

  it("offers both update orders", async () => {
    vi.spyOn(api, "listDataSourcesPage").mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });
    vi.spyOn(api, "contentDefinitions").mockResolvedValue({
      revision: "1",
      compilerVersion: "1",
      fingerprint: "test",
      widgets: [],
      dataSources: [],
    });
    vi.spyOn(api, "providerCatalog").mockResolvedValue({
      revision: 1,
      providers: [],
    });
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter>
          <DataSourcesPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", { name: "Sort: Recently updated" }),
    );
    await user.click(
      await screen.findByRole("menuitemradio", {
        name: "Least recently updated",
      }),
    );
    expect(
      await screen.findByRole("button", {
        name: "Sort: Least recently updated",
      }),
    ).toBeInTheDocument();
  });

  it("names a plugin feed by its plugin, not its identifier", async () => {
    renderPage();
    expect(
      await (await desktop()).findByText("Fleet: Screens"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/acme\.fleet/i)).toBeNull();
  });
});
