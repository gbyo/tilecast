// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type {
  DataSourceDetail,
  DataSourceProvider,
  SavedDataSource,
} from "../../api/types";
import { DataSourceEditor } from "./dispatcher";

const capabilities = vi.hoisted(() => ({ list: [] as string[] }));

vi.mock("../../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: {
      csrfToken: "csrf",
      user: { id: "user-1", role: "administrator" },
      capabilities: capabilities.list,
    },
  }),
}));

// jsdom measures every element as empty, so the split would take each click for
// a drag of its handle.
vi.mock("../../components/ui/resizable", () => ({
  ResizablePanelGroup: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  ResizablePanel: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  ResizableHandle: () => null,
}));

const weather = {
  id: "ds-1",
  name: "Campus weather",
  description: "",
  provider: "weather",
  configuration: {
    locationLabel: "Main campus",
    latitude: 34.1,
    longitude: -82.0,
    timezone: "America/New_York",
    units: "imperial",
    forecastDays: 5,
    contact: "it@example.org",
    refreshIntervalSeconds: 1800,
    stalenessLimitHours: 24,
  },
  widgetUsage: [{ id: "widget-1", name: "Lobby forecast" }],
  bindingUsage: [],
} as unknown as DataSourceDetail;

beforeEach(() => {
  capabilities.list = [
    "datasource.read",
    "datasource.edit",
    "datasource.manage",
    "widget.edit",
  ];
  // Wide enough for the split, so both panes are on screen.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width: 1024px"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.spyOn(api, "contentDefinitions").mockResolvedValue({
    revision: "1",
    compilerVersion: "1",
    fingerprint: "test",
    widgets: [],
    dataSources: [],
  });
  vi.spyOn(api, "settings").mockResolvedValue({
    values: {
      "organization.locale": "en-US",
      "organization.timezone": "America/New_York",
      "organization.region": "US",
      "organization.time_format": "locale",
    },
  } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderEditor({
  provider = "weather",
  dataSource,
  readOnly = false,
}: {
  provider?: DataSourceProvider;
  dataSource?: DataSourceDetail;
  readOnly?: boolean;
} = {}) {
  const onSaved = vi.fn();
  const router = createMemoryRouter(
    [
      {
        path: "/data-sources/editor",
        element: (
          <DataSourceEditor
            provider={provider}
            dataSource={dataSource}
            csrf="csrf"
            readOnly={readOnly}
            onClose={() => void router.navigate("/data-sources")}
            onSaved={(saved) => {
              onSaved(saved);
              if (!dataSource) void router.navigate("/data-sources");
            }}
            page
          />
        ),
      },
      { path: "/data-sources", element: <p>Data Source library</p> },
      { path: "/widgets/new", element: <p>Widget explorer</p> },
    ],
    { initialEntries: ["/data-sources/editor"] },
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
  return { router, onSaved, user: userEvent.setup() };
}

const back = () => screen.getByRole("button", { name: "Back to Data Sources" });

describe("Data Source workspace", () => {
  it("leaves without asking when only regional defaults changed", async () => {
    const { user } = renderEditor();
    await user.click(
      await screen.findByRole("button", { name: "More options" }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Timezone")).toHaveValue("America/New_York"),
    );
    await user.click(back());
    expect(await screen.findByText("Data Source library")).toBeVisible();
  });

  it("asks before edits are lost, and keeps them when asked to", async () => {
    const { user } = renderEditor({ dataSource: weather });
    const location = await screen.findByLabelText("Location label");
    await user.type(location, " north");
    expect(screen.getByRole("status")).toHaveTextContent("Unsaved changes");

    await user.click(back());
    await user.click(
      await screen.findByRole("button", { name: "Keep editing" }),
    );
    expect(location).toHaveValue("Main campus north");

    await user.click(back());
    await user.click(
      await screen.findByRole("button", { name: "Discard changes" }),
    );
    expect(await screen.findByText("Data Source library")).toBeVisible();
  });

  it("saves only when something changed, and is clean afterwards", async () => {
    const update = vi
      .spyOn(api, "updateDataSource")
      .mockResolvedValue({ id: "ds-1" } as SavedDataSource);
    const { user } = renderEditor({ dataSource: weather });
    const save = await screen.findByRole("button", { name: /Save changes/ });
    expect(save).toBeDisabled();

    await user.type(screen.getByLabelText("Location label"), " north");
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]?.[1]).toMatchObject({
      name: "Campus weather",
      configuration: { locationLabel: "Main campus north" },
    });
    await waitFor(() => expect(save).toBeDisabled());
    await user.click(back());
    expect(await screen.findByText("Data Source library")).toBeVisible();
  });

  it("asks for a name instead of saving without one", async () => {
    const create = vi
      .spyOn(api, "createDataSource")
      .mockResolvedValue({ id: "ds-2" } as SavedDataSource);
    const { user, onSaved } = renderEditor();
    const save = await screen.findByRole("button", {
      name: /Save Data Source/,
    });
    await user.click(save);
    const name = screen.getByLabelText("Name");
    expect(name).toHaveFocus();
    expect(name).toHaveAccessibleDescription("Give this Data Source a name.");
    expect(create).not.toHaveBeenCalled();

    // Creating leaves the editor without asking about the work just saved.
    await user.type(name, "Campus weather");
    await user.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Data Source library")).toBeVisible();
  });

  it("keeps the draft and offers a retry when saving fails", async () => {
    vi.spyOn(api, "updateDataSource").mockRejectedValue(new Error("offline"));
    const { user } = renderEditor({ dataSource: weather });
    const location = await screen.findByLabelText("Location label");
    await user.type(location, " north");
    await user.click(screen.getByRole("button", { name: /Save changes/ }));
    expect(await screen.findByRole("button", { name: "Retry" })).toBeEnabled();
    expect(location).toHaveValue("Main campus north");
  });

  it("discards edits from the actions menu", async () => {
    const { user } = renderEditor({ dataSource: weather });
    const location = await screen.findByLabelText("Location label");
    await user.type(location, " north");
    await user.click(
      screen.getByRole("button", { name: "Data Source actions" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Discard unsaved changes" }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Location label")).toHaveValue(
        "Main campus",
      ),
    );
    expect(screen.getByRole("button", { name: /Save changes/ })).toBeDisabled();
  });

  it("deletes after a confirmation and returns to the library", async () => {
    const remove = vi
      .spyOn(api, "deleteDataSource")
      .mockResolvedValue(undefined);
    const { user } = renderEditor({ dataSource: weather });
    await user.type(await screen.findByLabelText("Location label"), " north");
    await user.click(
      screen.getByRole("button", { name: "Data Source actions" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("ds-1", "csrf"));
    expect(await screen.findByText("Data Source library")).toBeVisible();
  });

  it("offers Delete only to someone who may delete", async () => {
    capabilities.list = ["datasource.read", "datasource.edit"];
    const { user } = renderEditor({ dataSource: weather });
    await user.click(
      await screen.findByRole("button", { name: "Data Source actions" }),
    );
    expect(
      await screen.findByRole("menuitem", { name: "Duplicate" }),
    ).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "Use in a Widget" }),
    ).toBeNull();
  });

  it("opens the Widget explorer with this Data Source chosen", async () => {
    const { user, router } = renderEditor({ dataSource: weather });
    await user.click(
      await screen.findByRole("button", { name: "Data Source actions" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Use in a Widget" }),
    );
    expect(await screen.findByText("Widget explorer")).toBeVisible();
    expect(
      Object.fromEntries(new URLSearchParams(router.state.location.search)),
    ).toEqual({
      by: "data-source",
      source: "ds-1",
      returnTo: "/data-sources/ds-1",
    });
  });

  it("lists what uses the Data Source", async () => {
    const { user } = renderEditor({ dataSource: weather });
    await user.click(await screen.findByRole("button", { name: "Used by 1" }));
    expect(
      await screen.findByRole("link", { name: "Lobby forecast" }),
    ).toHaveAttribute("href", "/widgets/widget-1");
  });

  it("gives a reader the settings and the saved data without any way to change them", async () => {
    vi.spyOn(api, "previewSavedRecordSource").mockResolvedValue({
      records: [
        {
          id: "now",
          values: {
            condition: "Rain",
            temperature: "61",
            temperatureUnit: "°",
          },
        },
      ],
      attribution: "MET Norway",
    } as never);
    renderEditor({ dataSource: weather, readOnly: true });
    expect(await screen.findByLabelText("Name")).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("View only");
    expect(screen.queryByRole("button", { name: /Save/ })).toBeNull();
    expect(await screen.findByText(/Rain/)).toBeVisible();
  });

  it("shows the settings and the data as tabs when there is no room", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const { user } = renderEditor({ provider: "manual" });
    expect(await screen.findByLabelText("Name")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Data" }));
    expect(screen.getByRole("textbox", { name: /, row 1$/ })).toBeVisible();

    // The name is on the other tab, so asking for it goes there.
    await user.click(screen.getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveFocus());
  });
});

describe("automatic field mapping", () => {
  const unmapped = {
    ...weather,
    provider: "json",
    configuration: {
      url: "https://example.com/items.json",
      mapping: { title: "", subtitle: "", date: "", imageUrl: "", link: "" },
    },
  } as unknown as DataSourceDetail;

  it("can be saved, and is not treated as someone's edit", async () => {
    vi.spyOn(api, "dataSourceDiagnostics").mockResolvedValue({
      parseStatus: "ready",
      availableItemCount: 0,
    } as never);
    vi.spyOn(api, "inspectDataSource").mockResolvedValue({
      fields: [{ key: "/name", label: "name", type: "text", samples: [] }],
      suggested: { title: "/name" },
    } as never);
    const { user } = renderEditor({ provider: "json", dataSource: unmapped });
    await waitFor(
      () =>
        expect(
          screen.getByRole("button", { name: /Save changes/ }),
        ).toBeEnabled(),
      { timeout: 3_000 },
    );
    await user.click(back());
    expect(await screen.findByText("Data Source library")).toBeVisible();
  });
});

describe("a stored CSV upload", () => {
  const uploaded = {
    ...weather,
    provider: "csv",
    configuration: {
      url: "",
      uploaded: true,
      mapping: { title: "title", subtitle: "", date: "", imageUrl: "" },
    },
  } as unknown as DataSourceDetail;

  const rows = (title: string) =>
    ({
      configuration: { data: { records: [{ id: "record-1", title }] } },
    }) as never;

  it("shows its rows at once, and again after an unsaved edit", async () => {
    vi.spyOn(api, "dataSourceDiagnostics").mockResolvedValue({
      parseStatus: "ready",
      availableItemCount: 1,
    } as never);
    vi.spyOn(api, "inspectSavedDataSource").mockResolvedValue({
      fields: [
        { key: "title", label: "title", type: "text", samples: [] },
        { key: "room", label: "room", type: "text", samples: [] },
      ],
      suggested: {},
    } as never);
    const saved = vi
      .spyOn(api, "previewSavedStructuredSource")
      .mockResolvedValue(rows("Concert"));
    const draft = vi
      .spyOn(api, "previewStructuredSource")
      .mockResolvedValue(rows("Auditorium"));
    const { user } = renderEditor({ provider: "csv", dataSource: uploaded });
    expect(await screen.findByRole("cell", { name: "Concert" })).toBeVisible();
    expect(saved).toHaveBeenCalledWith("ds-1", undefined);
    expect(draft).not.toHaveBeenCalled();

    await user.click(await screen.findByRole("combobox", { name: "Title" }));
    await user.click(await screen.findByRole("option", { name: "room" }));
    expect(
      await screen.findByRole(
        "cell",
        { name: "Auditorium" },
        { timeout: 3_000 },
      ),
    ).toBeVisible();
    // Only the Server has the file, so the edit names the source it belongs to.
    expect(draft).toHaveBeenCalledTimes(1);
    expect(draft.mock.calls[0]?.[4]).toBe("ds-1");
  });

  it("keeps the last rows when a later read fails", async () => {
    vi.spyOn(api, "dataSourceDiagnostics").mockResolvedValue({
      parseStatus: "ready",
      availableItemCount: 1,
    } as never);
    vi.spyOn(api, "inspectSavedDataSource").mockResolvedValue({
      fields: [],
      suggested: {},
    } as never);
    vi.spyOn(api, "previewSavedStructuredSource")
      .mockResolvedValueOnce(rows("Concert"))
      .mockRejectedValueOnce(new Error("The source did not answer."));
    const { user } = renderEditor({ provider: "csv", dataSource: uploaded });
    await screen.findByRole("cell", { name: "Concert" });
    await user.click(screen.getByRole("button", { name: "Refresh preview" }));
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.getByRole("cell", { name: "Concert" })).toBeVisible();
  });
});

describe("rows for a date in a Manual Table", () => {
  const table = (columns: object[]) =>
    ({
      ...weather,
      provider: "manual",
      configuration: {
        columns,
        rows: [{ id: "row-1", values: {} }],
        dateSelection: {
          enabled: false,
          dateFormat: "auto",
          timezone: "America/New_York",
          mode: "today",
          excludePast: false,
          noMatchBehavior: "empty",
        },
      },
    }) as unknown as DataSourceDetail;
  const dish = { key: "dish", label: "Dish", type: "text" };
  const served = { key: "served", label: "Served", type: "date" };

  it("is not offered without a date column", async () => {
    renderEditor({ provider: "manual", dataSource: table([dish]) });
    expect(await screen.findByText(/Every row shows/)).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "Show" })).toBeNull();
  });

  it("uses the table's date column without asking for it", async () => {
    const update = vi
      .spyOn(api, "updateDataSource")
      .mockResolvedValue({ id: "ds-1" } as SavedDataSource);
    const { user } = renderEditor({
      provider: "manual",
      dataSource: table([dish, served]),
    });
    await user.click(await screen.findByRole("combobox", { name: "Show" }));
    await user.click(
      await screen.findByRole("option", { name: "Today’s rows" }),
    );
    expect(screen.queryByRole("combobox", { name: "Date column" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Save changes/ }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]?.[1]).toMatchObject({
      configuration: {
        dateField: "served",
        dateSelection: { enabled: true, mode: "today" },
      },
    });
  });
});

describe("extra fields", () => {
  it("adds the next unused column, already named and typed", async () => {
    vi.spyOn(api, "dataSourceDiagnostics").mockResolvedValue({
      parseStatus: "ready",
      availableItemCount: 1,
    } as never);
    vi.spyOn(api, "inspectDataSource").mockResolvedValue({
      fields: [
        { key: "/name", label: "name", type: "text", samples: [] },
        { key: "/seats", label: "seats", type: "number", samples: ["60"] },
      ],
      suggested: {},
    } as never);
    const update = vi
      .spyOn(api, "updateDataSource")
      .mockResolvedValue({ id: "ds-1" } as SavedDataSource);
    const { user } = renderEditor({
      provider: "json",
      dataSource: {
        ...weather,
        provider: "json",
        configuration: {
          url: "https://example.com/items.json",
          mapping: {
            title: "/name",
            subtitle: "",
            date: "",
            imageUrl: "",
            link: "",
          },
        },
      } as unknown as DataSourceDetail,
    });
    await screen.findByRole("combobox", { name: "Title" }, { timeout: 3_000 });
    await user.click(screen.getByRole("button", { name: "Add a field" }));
    await user.click(screen.getByRole("button", { name: /Save changes/ }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]?.[1]).toMatchObject({
      configuration: {
        mapping: {
          valueFields: { seats: "/seats" },
          valueFieldTypes: { seats: "number" },
        },
      },
    });
  });
});
