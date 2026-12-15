// @vitest-environment jsdom
// The Widget Explorer at /widgets/new, in the real editor route.
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "@/api/client";
import type {
  ContentDefinitionCatalog,
  DataSourceDetail,
  DataSourceField,
  WidgetDefinition,
} from "@/api/types";
import {
  definitionFrom,
  mockEditorApi,
  useViewport,
  renderEditorRoute,
  repositoryCatalog,
} from "@/components/content/widget-editor/testing";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function open(
  url = "/widgets/new",
  options: Parameters<typeof mockEditorApi>[0] & {
    plugins?: readonly object[] | Error;
    /** Mocks that must exist before the first request. */
    before?: () => void;
  } = {},
) {
  mockEditorApi(options);
  options.before?.();
  const { plugins = [] } = options;
  const list = vi.spyOn(api, "plugins");
  if (plugins instanceof Error) list.mockRejectedValue(plugins);
  else list.mockResolvedValue({ items: plugins } as never);
  return renderEditorRoute(url);
}

/** The catalog with one Widget from a plugin or package. */
function catalogWith(
  source: WidgetDefinition["source"],
  overrides: Partial<WidgetDefinition> = {},
): ContentDefinitionCatalog {
  const catalog = repositoryCatalog();
  catalog.widgets = [
    definitionFrom(catalog, "clock"),
    {
      ...definitionFrom(catalog, "text"),
      id: "siren",
      name: "Siren",
      description: "Show the siren state.",
      keywords: ["alarm"],
      source,
      ...overrides,
    },
  ];
  return catalog;
}

const names = () =>
  [...document.querySelectorAll("[data-widget]")].map((element) =>
    element.getAttribute("data-widget"),
  );
const widget = (name: string) => screen.findByRole("link", { name });
/** The card a Widget's link covers. */
const cardOf = (link: HTMLElement) => link.closest("li")!;

describe("browsing", () => {
  it("lists each Widget once and no superseded type", async () => {
    const { catalog } = { catalog: repositoryCatalog() };
    open(undefined, { catalog });
    await widget("Clock");
    const listed = names();
    expect(new Set(listed).size).toBe(listed.length);
    const superseded = catalog.widgets
      .filter((definition) => definition.deprecation?.deprecated)
      .map((definition) => definition.id);
    expect(superseded.length).toBeGreaterThan(0);
    for (const id of superseded) expect(listed).not.toContain(id);
  });

  it("opens the editor from one link and keeps the return path", async () => {
    const { router } = open("/widgets/new?returnTo=%2Fplaylists%2Fp1");
    const clock = await widget("Clock");
    expect(clock).toHaveAccessibleDescription(/./);
    expect(clock).toHaveAttribute(
      "href",
      "/widgets/new/clock?returnTo=%2Fplaylists%2Fp1",
    );
    const website = screen.getByRole("link", { name: "Website" });
    expect(website).toHaveAttribute(
      "href",
      "/widgets/new/website?returnTo=%2Fplaylists%2Fp1",
    );
    await userEvent.click(clock);
    expect(router.state.location.pathname).toBe("/widgets/new/clock");
  });

  it("reaches a Widget by keyboard", async () => {
    const { router } = open();
    const clock = await widget("Clock");
    act(() => clock.focus());
    await userEvent.keyboard("{Enter}");
    expect(router.state.location.pathname).toBe("/widgets/new/clock");
  });

  it("shows the pictures without running a Widget or reading a source", async () => {
    open();
    const clock = cardOf(await widget("Clock"));
    const image = clock.querySelector("img");
    expect(image).toHaveAttribute("loading", "lazy");
    expect(image).toHaveAttribute("width");
    expect(image).toHaveAttribute("height");
    expect(image).toHaveAttribute("alt", "");
    expect(document.querySelector("tc-widget-host, [data-preview]")).toBeNull();
    expect(
      [...document.querySelectorAll("*")].some((element) =>
        element.localName.startsWith("tc-widget"),
      ),
    ).toBe(false);
    expect(api.listDataSources).not.toHaveBeenCalled();
    expect(api.previewSavedDataSource).not.toHaveBeenCalled();
  });

  it("falls back to the icon when a picture cannot load", async () => {
    open();
    const clock = cardOf(await widget("Clock"));
    fireEvent.error(clock.querySelector("img")!);
    expect(clock.querySelector("img")).toBeNull();
    expect(clock.querySelector("svg")).not.toBeNull();
  });

  it("says when the catalog cannot be read and tries again", async () => {
    mockEditorApi();
    vi.spyOn(api, "plugins").mockResolvedValue({ items: [] } as never);
    const catalog = repositoryCatalog();
    vi.spyOn(api, "contentDefinitions")
      .mockRejectedValueOnce(new ApiError("Server busy", 503, "unavailable"))
      .mockResolvedValue(catalog);
    renderEditorRoute("/widgets/new");
    await screen.findByText("Widgets could not be loaded");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await widget("Clock");
  });

  it("leaves without adding anything", async () => {
    open("/widgets/new?returnTo=%2Fwidgets");
    await userEvent.click(
      await screen.findByRole("button", { name: "Cancel" }),
    );
    expect(await screen.findByText("Widget list")).toBeInTheDocument();
  });

  it("points to the Plugin Store for more", async () => {
    open();
    expect(
      await screen.findByRole("link", { name: /Find more Widgets/ }),
    ).toHaveAttribute("href", "/plugins/store");
  });
});

describe("search and categories", () => {
  it("finds a Widget by name, description, or keyword", async () => {
    open(undefined, {
      catalog: catalogWith(undefined),
    });
    await widget("Clock");
    const search = screen.getByRole("searchbox", { name: "Search Widgets" });
    for (const [text, found] of [
      ["sIrEn", ["siren"]],
      ["state", ["siren"]],
      ["alarm show", ["siren"]],
    ] as const) {
      await userEvent.clear(search);
      await userEvent.type(search, text);
      await waitFor(() => expect(names()).toEqual(found));
    }
    expect(screen.getByText("1 Widget")).toBeInTheDocument();
  });

  it("offers a way back from an empty search", async () => {
    open();
    await widget("Clock");
    await userEvent.type(
      screen.getByRole("searchbox", { name: "Search Widgets" }),
      "zzzz",
    );
    await screen.findByText("No Widgets found");
    const [clear] = screen.getAllByRole("button", { name: "Clear search" });
    await userEvent.click(clear!);
    await widget("Clock");
  });

  it("filters by category and looks elsewhere when a search finds nothing", async () => {
    const { router } = open();
    await widget("Clock");
    const rail = screen.getByRole("group", { name: "Widget categories" });
    await userEvent.click(within(rail).getByRole("button", { name: /^Data/ }));
    await waitFor(() => expect(names()).toContain("table"));
    expect(names()).not.toContain("clock");
    expect(names()).not.toContain("website");
    expect(router.state.location.search).toBe("?category=Data+display");

    await userEvent.type(
      screen.getByRole("searchbox", { name: "Search Widgets" }),
      "clock",
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Search all categories" }),
    );
    await waitFor(() => expect(names()).toContain("clock"));
  });

  it("opens on the category in the address", async () => {
    open("/widgets/new?category=Integrations");
    await widget("Website");
    expect(names()).not.toContain("clock");
  });

  it("ignores a category it does not know", async () => {
    open("/widgets/new?category=Nonsense");
    await widget("Clock");
  });
});

describe("plugins and packages", () => {
  const plugin = { kind: "plugin", pluginId: "alerts" } as const;
  const alerts = { id: "alerts", name: "Emergency Alerts" };

  it("names the plugin of an installed plugin's Widget", async () => {
    open(undefined, {
      catalog: catalogWith(plugin),
      plugins: [{ ...alerts, installed: true }],
    });
    const siren = cardOf(await widget("Siren"));
    expect(within(siren).getByText("Plugin · Emergency Alerts")).toBeVisible();
  });

  it("links to the plugin instead of the editor while it is not installed", async () => {
    open(undefined, {
      catalog: catalogWith(plugin),
      plugins: [{ ...alerts, installed: false }],
    });
    const view = await screen.findByRole("link", { name: "View plugin" });
    expect(view).toHaveAttribute("href", "/plugins/store/alerts");
    const siren = screen.getByRole("group", { name: "Siren" });
    expect(siren).toHaveAccessibleDescription(/Requires Emergency Alerts/);
    expect(screen.queryByRole("link", { name: "Siren" })).toBeNull();
  });

  it("keeps the Widget closed when installation cannot be confirmed", async () => {
    open(undefined, {
      catalog: catalogWith(plugin),
      plugins: new ApiError("Failed", 500, "internal_error"),
    });
    await screen.findByText(/Can't confirm that alerts is installed/);
    expect(screen.queryByRole("link", { name: "Siren" })).toBeNull();
  });

  it("gives the reason a Widget is disabled", async () => {
    open(undefined, {
      catalog: catalogWith(undefined, {
        availability: { enabled: false, reason: "Needs a newer Player." },
      }),
    });
    expect(
      await screen.findByRole("group", { name: "Siren" }),
    ).toHaveAccessibleDescription("Needs a newer Player.");
  });

  it("names the installed package and starts with the data it publishes", async () => {
    const source = {
      kind: "package",
      packageId: "acme.sirens",
      packageVersion: "1.0.0",
      digest: "sha256:1",
    } as const;
    const siren = [
      { key: "title", label: "Title", type: "text", role: "title" },
      { key: "start", label: "Start", type: "datetime", role: "start" },
    ] as DataSourceField[];
    const catalog = catalogWith(undefined);
    catalog.widgets.push({
      ...definitionFrom(repositoryCatalog(), "agenda"),
      id: "acme.sirens.board",
      name: "Siren board",
      source,
    });
    catalog.dataSources.push({
      ...catalog.dataSources[0]!,
      id: "acme.sirens.status",
      source,
      outputSchema: {
        kind: "records",
        fields: siren,
      } as never,
    });
    const feed = {
      id: "feed-1",
      name: "Siren status",
      provider: "acme.sirens.status",
      fields: siren,
    } as unknown as DataSourceDetail;
    open("/widgets/new", {
      catalog,
      before: () => {
        vi.spyOn(api, "providerCatalog").mockResolvedValue({
          revision: 1,
          providers: [
            {
              id: "acme.sirens.status",
              role: "data_source",
              uiHints: { library: "managed" },
            },
          ],
        } as never);
        vi.spyOn(api, "listPackages").mockResolvedValue([
          { packageId: "acme.sirens", manifest: { name: "Siren Status" } },
        ] as never);
        vi.spyOn(api, "listDataSources").mockResolvedValue({
          items: [feed],
          total: 1,
          page: 1,
          pageSize: 100,
        });
        vi.spyOn(api, "getDataSource").mockResolvedValue(feed);
      },
    });
    const board = await widget("Siren board");
    expect(
      await within(cardOf(board)).findByText("Plugin · Siren Status"),
    ).toBeVisible();
    const create = vi
      .spyOn(api, "createWidget")
      .mockRejectedValue(new Error("stop here"));
    await userEvent.click(board);
    expect(
      await screen.findByText(/The plugin publishes this data/),
    ).toBeVisible();
    await userEvent.click(
      await screen.findByRole("button", { name: /Save Widget/ }),
    );
    await waitFor(() =>
      expect(JSON.stringify(create.mock.calls)).toContain("feed-1"),
    );
  });

  it("shows a package's image from this Server, and its icon without one", async () => {
    const source = {
      kind: "package",
      packageId: "acme.sirens",
      packageVersion: "1.0.0",
      digest: "sha256:1",
    } as const;
    const url = "/api/v1/packages/acme.sirens/widgets/siren/preview?v=1a2b";
    const catalog = catalogWith(source, {
      id: "acme.sirens.siren",
      galleryPreview: { url, width: 960, height: 540 },
    });
    // A package Widget that reuses a bundled id never borrows its image.
    catalog.widgets.push({
      ...definitionFrom(catalog, "acme.sirens.siren"),
      id: "agenda",
      name: "Plain",
      galleryPreview: undefined,
    });
    open(undefined, { catalog });
    const siren = cardOf(await widget("Siren"));
    expect(siren.querySelector("img")).toHaveAttribute("src", url);
    expect(siren).toHaveTextContent("Plugin · acme.sirens");
    expect(document.querySelector("iframe")).toBeNull();
    const plain = cardOf(screen.getByRole("link", { name: "Plain" }));
    expect(plain.querySelector("img")).toBeNull();
  });
});

describe("by Data Source", () => {
  const fields = [
    { key: "title", label: "Title", type: "text", role: "title" },
    { key: "start", label: "Start", type: "datetime", role: "start" },
  ] as DataSourceField[];
  const source = {
    id: "source-1",
    name: "Community calendar",
    provider: "manual",
    fields,
  } as unknown as DataSourceDetail;

  function openWithSource(
    url: string,
    detail: DataSourceDetail | Error = source,
  ) {
    return open(url, {
      before: () => {
        vi.spyOn(api, "listDataSources").mockResolvedValue({
          items: [source],
          total: 1,
          page: 1,
          pageSize: 100,
        });
        const get = vi.spyOn(api, "getDataSource");
        if (detail instanceof Error) get.mockRejectedValue(detail);
        else get.mockResolvedValue(detail);
      },
    });
  }

  it("narrows to the Widgets that fit and carries the source along", async () => {
    const { router } = openWithSource(
      "/widgets/new?returnTo=%2Fplaylists%2Fp1",
    );
    await widget("Clock");
    await userEvent.click(screen.getByRole("tab", { name: "By Data Source" }));
    await userEvent.click(
      await screen.findByRole("button", { name: /Community calendar/ }),
    );
    const agenda = await widget("Agenda");
    expect(names()).not.toContain("clock");
    expect(names()).not.toContain("weather");
    expect(agenda).toHaveAttribute(
      "href",
      "/widgets/new/agenda?dataSource=source-1&returnTo=%2Fplaylists%2Fp1",
    );
    expect(api.previewSavedDataSource).not.toHaveBeenCalled();

    await userEvent.click(
      screen.getByRole("button", { name: "Change Data Source" }),
    );
    await screen.findByRole("heading", { name: "Choose a Data Source" });
    await act(() => router.navigate(-1));
    await widget("Agenda");
  });

  it("reads the source only when the author asks to see it", async () => {
    useViewport("desktop");
    openWithSource("/widgets/new?by=data-source&source=source-1");
    const preview = await screen.findByText("Preview with this data");
    expect(api.previewSavedDataSource).not.toHaveBeenCalled();
    // A pending read keeps every preview hidden; only the request matters.
    vi.mocked(api.previewSavedDataSource).mockReturnValue(
      new Promise(() => undefined),
    );
    fireEvent.click(preview);
    await waitFor(() => expect(api.previewSavedDataSource).toHaveBeenCalled());
    for (const [id] of vi.mocked(api.previewSavedDataSource).mock.calls)
      expect(id).toBe("source-1");
  });

  it("connects the source in the editor without counting as an edit", async () => {
    openWithSource("/widgets/new/agenda?dataSource=source-1");
    expect(
      await screen.findByText("Community calendar", {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Unsaved changes")).toBeNull();
  });

  it("explains a source that cannot be read", async () => {
    openWithSource(
      "/widgets/new?by=data-source&source=source-1",
      new ApiError("Not found", 404, "not_found"),
    );
    await screen.findByText("This Data Source could not be loaded");
    expect(
      screen.getByRole("button", { name: "Change Data Source" }),
    ).toBeVisible();
  });
});
