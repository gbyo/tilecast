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
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type {
  ContentDefinitionCatalog,
  ContentDefinitionField,
  DataSource,
  DataSourceDefinition,
  DataSourceDetail,
} from "../api/types";
import {
  localDateTimeToRfc3339,
  rfc3339ToLocalDateTime,
} from "../lib/dateTime";
import {
  dataFormatGuideFor,
  dataSourceKeysIn,
  resolveDataSourceKey,
} from "./dataSourceBindings";
import { DefinitionForm } from "./DefinitionForm";

vi.mock("../components/content-picker", () => ({
  ContentPicker: (props: {
    open: boolean;
    mode: string;
    allowedTypes?: string[];
    selectedIds?: string[];
    onConfirm: (items: { id: string; name: string }[]) => void;
    onClose: () => void;
  }) =>
    props.open ? (
      <div
        data-testid="media-picker"
        data-mode={props.mode}
        data-types={(props.allowedTypes ?? []).join(",")}
        data-selected={(props.selectedIds ?? []).join(",")}
      >
        <button
          type="button"
          onClick={() =>
            props.onConfirm([{ id: "picked-1", name: "Picked clip" }])
          }
        >
          confirm-picked
        </button>
        <button type="button" onClick={props.onClose}>
          close-picker
        </button>
      </div>
    ) : null,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function definition(
  id: string,
  fields: { key: string; label: string; type: string }[],
): DataSourceDefinition {
  return {
    id,
    version: 1,
    name: `${id} source`,
    description: `Connect ${id} data.`,
    category: "Data",
    icon: "table",
    configurationSchema: { fields: [] },
    defaultConfiguration: {},
    outputSchema: { kind: "records", fields },
    adapterId: `${id}_adapter`,
    refreshBehavior: "interval",
  };
}

function source(id: string, provider: string, name: string): DataSource {
  return {
    id,
    provider,
    name,
    description: "",
    configVersion: 2,
    configuration: {},
    status: "ready",
    cachedRecordCount: 3,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

function detail(id: string, fields: DataSourceDetail["fields"]) {
  return {
    ...source(id, "csv", id),
    diagnostics: {} as DataSourceDetail["diagnostics"],
    fields,
    widgetUsage: [],
    bindingUsage: [],
  } as DataSourceDetail;
}

function catalog(dataSources: DataSourceDefinition[]) {
  return {
    revision: "1",
    compilerVersion: "1",
    fingerprint: "abc",
    widgets: [],
    dataSources,
  } as ContentDefinitionCatalog;
}

// Field pickers use the Base UI Select primitive: a combobox trigger with popup
// options and no native select element, so option text is read by opening the
// dropdown. The Data Source control is a chooser dialog and is driven directly.
async function optionsFor(labelText: string | RegExp) {
  const trigger = screen.getByRole("combobox", { name: labelText });
  await userEvent.click(trigger);
  const options = await screen.findAllByRole("option");
  const texts = options.map((option) => option.textContent);
  await userEvent.keyboard("{Escape}");
  return texts;
}

function form(
  fields: ContentDefinitionField[],
  value: Record<string, unknown> = {},
) {
  const onChange = vi.fn<(next: Record<string, unknown>) => void>();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const result = render(
    <QueryClientProvider client={client}>
      <DefinitionForm
        fields={fields}
        value={value}
        onChange={onChange}
        csrf="csrf-token"
      />
    </QueryClientProvider>,
  );
  return { ...result, onChange };
}

describe("DefinitionForm date controls", () => {
  beforeEach(() => {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(catalog([]));
  });

  it("uses the calendar composition and preserves YYYY-MM-DD values", async () => {
    const { onChange } = form(
      [{ key: "publishDate", label: "Publish date", control: "date" }],
      { publishDate: "2026-09-23" },
    );

    await userEvent.click(screen.getByRole("button", { name: "Publish date" }));
    await screen.findByRole("grid");
    await userEvent.click(
      await screen.findByRole("button", { name: /September 25/ }),
    );

    expect(onChange).toHaveBeenLastCalledWith({ publishDate: "2026-09-25" });
    expect(document.querySelector('input[type="date"]')).toBeNull();
  });

  it("shows a date only when the row's choice asks for one", () => {
    const fields: ContentDefinitionField[] = [
      { key: "day", label: "Day", control: "text" },
      {
        key: "date",
        label: "Date",
        control: "date",
        ui: { visibleWhen: { key: "day", equals: "date" } },
      },
    ];
    form(fields, { day: "friday", date: "2026-12-25" });
    expect(screen.queryByRole("button", { name: "Date" })).toBeNull();
    cleanup();
    form(fields, { day: "date", date: "2026-12-25" });
    expect(screen.getByRole("button", { name: "Date" })).toBeInTheDocument();
  });

  it("shows stored instants in local time and saves datetime edits as RFC 3339", () => {
    const stored = "2026-09-23T16:30:00.000Z";
    const local = rfc3339ToLocalDateTime(stored);
    const { onChange } = form(
      [{ key: "startsAt", label: "Starts at", control: "datetime" }],
      { startsAt: stored },
    );
    const time = screen.getByLabelText("Starts at time");

    expect(time).toHaveValue(local.slice(11, 16));
    fireEvent.change(time, { target: { value: "09:45" } });

    expect(onChange).toHaveBeenLastCalledWith({
      startsAt: localDateTimeToRfc3339(`${local.slice(0, 11)}09:45`),
    });
    expect(document.querySelector('input[type="datetime-local"]')).toBeNull();
  });
});

describe("dataSourceKeysIn", () => {
  it("collects every Data Source a configuration references", () => {
    expect(
      dataSourceKeysIn(
        [
          { key: "primarySource", label: "Primary", control: "data_source" },
          { key: "compareSource", label: "Compare", control: "data_source" },
        ],
        { primarySource: "a", compareSource: "b" },
      ),
    ).toEqual(["a", "b"]);
  });

  // itemFields is recursive, so a Data Source inside a repeating group must still be found; missing
  // it would let the Widget editor save while that source's data was still loading.
  it("finds Data Sources nested inside a repeating group", () => {
    expect(
      dataSourceKeysIn(
        [
          { key: "primarySource", label: "Primary", control: "data_source" },
          {
            key: "rows",
            label: "Rows",
            control: "repeating_group",
            maximumItems: 4,
            itemFields: [
              { key: "rowSource", label: "Row data", control: "data_source" },
            ],
          },
        ],
        {
          primarySource: "a",
          rows: [{ rowSource: "b" }, { rowSource: "c" }, {}],
        },
      ),
    ).toEqual(["a", "b", "c"]);
  });

  it("reports each source once even when several fields share it", () => {
    expect(
      dataSourceKeysIn(
        [
          { key: "one", label: "One", control: "data_source" },
          { key: "two", label: "Two", control: "data_source" },
        ],
        { one: "same", two: "same" },
      ),
    ).toEqual(["same"]);
  });
});

describe("resolveDataSourceKey", () => {
  const sourceField: ContentDefinitionField = {
    key: "primarySource",
    label: "Primary",
    control: "data_source",
  };
  const secondSource: ContentDefinitionField = {
    key: "compareSource",
    label: "Compare",
    control: "data_source",
  };

  it("uses the single Data Source control when a definition declares one", () => {
    const field: ContentDefinitionField = {
      key: "valueField",
      label: "Value",
      control: "data_source_field",
    };
    expect(resolveDataSourceKey(field, [sourceField, field])).toBe(
      "primarySource",
    );
  });

  it("honors an explicit dataSourceKey when several sources exist", () => {
    const field: ContentDefinitionField = {
      key: "compareField",
      label: "Compare value",
      control: "data_source_field",
      dataSourceKey: "compareSource",
    };
    expect(
      resolveDataSourceKey(field, [sourceField, secondSource, field]),
    ).toBe("compareSource");
  });

  // Guessing here is what produced the original defect: a second field picker silently listed
  // the first source's schema. With no way to know, offer nothing.
  it("resolves nothing when several sources exist and the field does not say which", () => {
    const field: ContentDefinitionField = {
      key: "valueField",
      label: "Value",
      control: "data_source_field",
    };
    expect(
      resolveDataSourceKey(field, [sourceField, secondSource, field]),
    ).toBeUndefined();
  });

  it("falls back to the root single source for a nested keyless field", () => {
    const nested: ContentDefinitionField = {
      key: "valueField",
      label: "Value",
      control: "data_source_field",
    };
    expect(resolveDataSourceKey(nested, [nested], [sourceField])).toBe(
      "primarySource",
    );
  });
});

describe("dataFormatGuideFor", () => {
  it("derives field roles, accepted types, and an example from the Widget definition", () => {
    const fields: ContentDefinitionField[] = [
      {
        key: "dataSourceId",
        label: "Schedule data",
        control: "data_source",
        acceptedDataSourceKinds: ["records"],
      },
      {
        key: "titleField",
        label: "Title field",
        control: "data_source_field",
        required: true,
        default: "title",
        dataSourceFieldTypes: ["text"],
      },
      {
        key: "startField",
        label: "Start field",
        control: "data_source_field",
        required: true,
        default: "start",
        dataSourceFieldTypes: ["datetime"],
      },
    ];

    expect(dataFormatGuideFor(fields[0]!, fields)).toEqual({
      shape: "Record rows",
      summary:
        "Use these field roles and types. Field names can differ because you map them below.",
      fields: [
        {
          key: "title",
          label: "Title field",
          types: ["text"],
          required: true,
        },
        {
          key: "start",
          label: "Start field",
          types: ["datetime"],
          required: true,
        },
      ],
      example: {
        title: "Period 2",
        start: "2026-08-24T09:03:00-04:00",
      },
    });
  });

  it("merges a required field and a mapped control that describe the same key", () => {
    const fields: ContentDefinitionField[] = [
      {
        key: "dataSourceId",
        label: "Schedule data",
        control: "data_source",
        requiredFields: { start_time: "datetime" },
      },
      {
        key: "startTimeField",
        label: "Start field",
        control: "data_source_field",
        default: "start_time",
        dataSourceFieldTypes: ["date"],
      },
    ];

    const guide = dataFormatGuideFor(fields[0]!, fields);

    expect(guide.fields).toEqual([
      {
        key: "start_time",
        label: "start time",
        types: ["datetime", "date"],
        required: true,
      },
    ]);
    expect(guide.example).toEqual({
      start_time: "2026-08-24T09:03:00-04:00",
    });
  });

  it("includes nested repeating-group fields that read the same source", () => {
    const fields: ContentDefinitionField[] = [
      {
        key: "dataSourceId",
        label: "Metrics data",
        control: "data_source",
        acceptedDataSourceKinds: ["records"],
      },
      {
        key: "metrics",
        label: "Metrics",
        control: "repeating_group",
        itemFields: [
          {
            key: "valueField",
            label: "Value field",
            control: "data_source_field",
            required: true,
            default: "score",
            dataSourceKey: "dataSourceId",
            dataSourceFieldTypes: ["number"],
          },
        ],
      },
    ];

    const guide = dataFormatGuideFor(fields[0]!, fields);

    expect(guide.fields).toEqual([
      {
        key: "score",
        label: "Value field",
        types: ["number"],
        required: true,
      },
    ]);
  });
});

describe("DefinitionForm data source controls", () => {
  it("offers only Data Sources whose output schema the field accepts", async () => {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(
      catalog([
        definition("csv", [{ key: "title", label: "Title", type: "text" }]),
        definition("weather", [
          { key: "temperature", label: "Temperature", type: "number" },
        ]),
      ]),
    );
    vi.spyOn(api, "listDataSources").mockResolvedValue({
      items: [
        source("s-csv", "csv", "Lunch rows"),
        source("s-weather", "weather", "Campus weather"),
      ],
      total: 2,
      page: 1,
      pageSize: 100,
    });

    form([
      {
        key: "dataSourceId",
        label: "Data",
        control: "data_source",
        requiredFields: { temperature: "number" },
      },
    ]);

    // The Data Source control is a chooser rather than a dropdown, so compatibility is read from
    // what the chooser dialog offers. The field pickers below are still selects.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Data: / })).toHaveTextContent(
        "1 compatible source",
      ),
    );
    expect(screen.getByText("Data format")).toBeTruthy();
    // The field appears both as a required role and in the example row beneath it.
    expect(screen.getAllByText("temperature")).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: /^Data: / }));

    const chooser = await screen.findByRole("dialog", { name: "Choose data" });
    expect(within(chooser).getByText("Campus weather")).toBeTruthy();
    expect(within(chooser).queryByText("Lunch rows")).toBeNull();
  });

  it("resolves a nested field picker against the root Data Source", async () => {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(
      catalog([
        definition("csv", [{ key: "title", label: "Title", type: "text" }]),
      ]),
    );
    vi.spyOn(api, "listDataSources").mockResolvedValue({
      items: [source("s-csv", "csv", "Lunch rows")],
      total: 1,
      page: 1,
      pageSize: 100,
    });
    vi.spyOn(api, "getDataSource").mockResolvedValue(
      detail("s-csv", [{ key: "title", label: "Title", type: "text" }]),
    );

    form(
      [
        { key: "dataSourceId", label: "Data", control: "data_source" },
        {
          key: "columns",
          label: "Columns",
          control: "repeating_group",
          maximumItems: 6,
          itemFields: [
            {
              key: "field",
              label: "Field",
              control: "data_source_field",
              dataSourceKey: "dataSourceId",
            },
            { key: "label", label: "Label", control: "text" },
          ],
        },
      ],
      { dataSourceId: "s-csv", columns: [{ label: "Name" }] },
    );

    // The item carries no source id of its own; the picker still lists the
    // root source's fields instead of rendering no options.
    expect(await optionsFor("Field")).toContain("Title (text)");
  });

  it("explains the empty state and offers to connect data instead of disabling the control", async () => {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(
      catalog([definition("csv", [])]),
    );
    vi.spyOn(api, "listDataSources").mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });

    form([{ key: "dataSourceId", label: "Data", control: "data_source" }]);

    await waitFor(() =>
      expect(screen.getByText("No compatible data connected yet")).toBeTruthy(),
    );
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(
      screen.getByRole("button", { name: /Connect new data/ }),
    ).toBeEnabled();
  });

  it("offers the compatible providers when connecting new data", async () => {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(
      catalog([definition("csv", []), definition("form", [])]),
    );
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
      ],
    });
    vi.spyOn(api, "listDataSources").mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });

    form([{ key: "dataSourceId", label: "Data", control: "data_source" }]);

    const connect = await screen.findByRole("button", {
      name: /Connect new data/,
    });
    await userEvent.click(connect);

    // Connecting from a Widget runs the same provider gallery as the Data Sources page.
    expect(await screen.findByRole("dialog")).toHaveAccessibleName(
      "Create Data Source",
    );
    expect(screen.getByRole("button", { name: /csv source/ })).toBeTruthy();
    // Form Data Sources are authored in the Forms portal, never through this editor.
    expect(screen.queryByRole("button", { name: /form source/ })).toBeNull();
  });

  // Without narrowing, an author could connect a provider the field then refuses, leaving them
  // with a new Data Source that does not appear in the picker they created it from.
  it("offers only providers the field accepts when connecting new data", async () => {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(
      catalog([
        definition("csv", [{ key: "title", label: "Title", type: "text" }]),
        definition("weather", [
          { key: "temperature", label: "Temperature", type: "number" },
        ]),
      ]),
    );
    vi.spyOn(api, "listDataSources").mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });

    form([
      {
        key: "dataSourceId",
        label: "Data",
        control: "data_source",
        requiredFields: { temperature: "number" },
      },
    ]);

    await userEvent.click(
      await screen.findByRole("button", { name: /Connect new data/ }),
    );

    expect(screen.getByRole("button", { name: /weather source/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /csv source/ })).toBeNull();
  });

  it("resolves each field picker against its own Data Source", async () => {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(
      catalog([definition("csv", [])]),
    );
    vi.spyOn(api, "listDataSources").mockResolvedValue({
      items: [
        source("primary", "csv", "Primary"),
        source("compare", "csv", "Compare"),
      ],
      total: 2,
      page: 1,
      pageSize: 100,
    });
    vi.spyOn(api, "getDataSource").mockImplementation((id: string) =>
      Promise.resolve(
        id === "primary"
          ? detail("primary", [{ key: "lunch", label: "Lunch", type: "text" }])
          : detail("compare", [
              { key: "dinner", label: "Dinner", type: "text" },
            ]),
      ),
    );

    form(
      [
        { key: "primarySource", label: "Primary", control: "data_source" },
        { key: "compareSource", label: "Compare", control: "data_source" },
        {
          key: "primaryField",
          label: "Primary field",
          control: "data_source_field",
          dataSourceKey: "primarySource",
        },
        {
          key: "compareField",
          label: "Compare field",
          control: "data_source_field",
          dataSourceKey: "compareSource",
        },
      ],
      { primarySource: "primary", compareSource: "compare" },
    );

    // Each picker lists only its own source's fields. Before the fix both listed the source at
    // the hardcoded `dataSourceId` key, so the second picker showed the wrong schema.
    await waitFor(async () =>
      expect(await optionsFor("Primary field")).toContain("Lunch (text)"),
    );
    await waitFor(async () =>
      expect(await optionsFor("Compare field")).toContain("Dinner (text)"),
    );
    expect(await optionsFor("Primary field")).not.toContain("Dinner (text)");
    expect(await optionsFor("Compare field")).not.toContain("Lunch (text)");
  });

  it("tells the author to choose a Data Source before offering fields", async () => {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(
      catalog([definition("csv", [])]),
    );
    vi.spyOn(api, "listDataSources").mockResolvedValue({
      items: [source("primary", "csv", "Primary")],
      total: 1,
      page: 1,
      pageSize: 100,
    });

    form([
      { key: "primarySource", label: "Primary", control: "data_source" },
      {
        key: "primaryField",
        label: "Primary field",
        control: "data_source_field",
      },
    ]);

    await waitFor(async () =>
      expect(await optionsFor("Primary field")).toEqual([
        "Select a Data Source first",
      ]),
    );
  });

  it("renders boolean fields as aligned labeled switches", async () => {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(catalog([]));
    const { onChange } = form(
      [
        {
          key: "showCountdown",
          label: "Show live countdown",
          description: "Show the current event countdown.",
          control: "boolean",
        },
      ],
      { showCountdown: true },
    );

    const toggle = screen.getByRole("switch", {
      name: "Show live countdown",
    });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("Show the current event countdown.")).toBeVisible();

    await userEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith({ showCountdown: false });
  });
});

describe("DefinitionForm automatic semantic mapping", () => {
  const titlePicker: ContentDefinitionField = {
    key: "titleField",
    label: "Title",
    control: "data_source_field",
    dataSourceFieldTypes: ["text"],
    ui: { section: "data", semanticRole: "title", legacyKeys: ["name"] },
  };
  const sourceControl: ContentDefinitionField = {
    key: "dataSourceId",
    label: "Data",
    control: "data_source",
  };
  const menuSource = () =>
    detail("s-menu", [
      { key: "dish", label: "Dish", type: "text", role: "title" },
      { key: "notes", label: "Notes", type: "text" },
      { key: "cost", label: "Cost", type: "currency" },
    ]);

  function mocks() {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(
      catalog([
        definition("csv", [{ key: "dish", label: "Dish", type: "text" }]),
      ]),
    );
    vi.spyOn(api, "listDataSources").mockResolvedValue({
      items: [source("s-menu", "csv", "Lunch rows")],
      total: 1,
      page: 1,
      pageSize: 100,
    });
    vi.spyOn(api, "getDataSource").mockResolvedValue(menuSource());
  }

  it("fills an empty picker from the declared role when a source connects", async () => {
    mocks();
    const { onChange } = form([sourceControl, titlePicker], {
      dataSourceId: "s-menu",
    });
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({ titleField: "dish" }),
      ),
    );
  });

  it("maps feed roles onto ticker text slots when a feed connects", async () => {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(
      catalog([
        definition("feed", [{ key: "title", label: "Title", type: "text" }]),
      ]),
    );
    vi.spyOn(api, "listDataSources").mockResolvedValue({
      items: [source("s-feed", "feed", "Morning wire")],
      total: 1,
      page: 1,
      pageSize: 100,
    });
    vi.spyOn(api, "getDataSource").mockResolvedValue(
      detail("s-feed", [
        { key: "title", label: "Title", type: "text", role: "headline" },
        {
          key: "description",
          label: "Description",
          type: "text",
          role: "summary",
        },
        { key: "date", label: "Date", type: "datetime", role: "published_at" },
        { key: "source", label: "Source", type: "text", role: "source_name" },
      ]),
    );
    const primaryPicker: ContentDefinitionField = {
      key: "primaryField",
      label: "Primary text field",
      control: "data_source_field",
      dataSourceFieldTypes: ["text"],
      ui: {
        section: "data",
        semanticRole: "headline",
        legacyKeys: ["title", "headline", "field", "name"],
      },
    };
    const secondaryPicker: ContentDefinitionField = {
      key: "secondaryField",
      label: "Secondary text field",
      control: "data_source_field",
      dataSourceFieldTypes: ["text"],
      ui: {
        section: "data",
        semanticRole: "summary",
        legacyKeys: ["description", "summary", "source", "date"],
      },
    };
    const { onChange } = form([sourceControl, primaryPicker, secondaryPicker], {
      dataSourceId: "s-feed",
    });
    // Each empty picker maps independently, so the changes arrive separately.
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
    expect(onChange.mock.calls.map(([next]) => next)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ primaryField: "title" }),
        expect.objectContaining({ secondaryField: "description" }),
      ]),
    );
  });

  it("leaves an author-chosen field alone once the source loads", async () => {
    mocks();
    const { onChange } = form([sourceControl, titlePicker], {
      dataSourceId: "s-menu",
      titleField: "notes",
    });
    // Let the source detail load; the author choice must stand.
    await screen.findByRole("combobox", { name: "Title" });
    await waitFor(() =>
      expect(api.getDataSource).toHaveBeenCalledWith("s-menu"),
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it("remaps a key the newly connected source does not have", async () => {
    mocks();
    vi.mocked(api.getDataSource).mockImplementation((id: string) =>
      Promise.resolve(
        id === "s-dessert"
          ? detail("s-dessert", [
              { key: "sweet", label: "Sweet", type: "text", role: "title" },
            ])
          : menuSource(),
      ),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const onChange = vi.fn();
    const fields = [sourceControl, titlePicker];
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <DefinitionForm
          fields={fields}
          value={{ dataSourceId: "s-menu", titleField: "notes" }}
          onChange={onChange}
          csrf="csrf-token"
        />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(api.getDataSource).toHaveBeenCalledWith("s-menu"),
    );
    expect(onChange).not.toHaveBeenCalled();
    rerender(
      <QueryClientProvider client={client}>
        <DefinitionForm
          fields={fields}
          value={{ dataSourceId: "s-dessert", titleField: "notes" }}
          onChange={onChange}
          csrf="csrf-token"
        />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({ titleField: "sweet" }),
      ),
    );
  });
});

describe("DefinitionForm large libraries", () => {
  it("surfaces a valid Data Source past a hundred incompatible entries", async () => {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(
      catalog([
        definition("csv", [{ key: "title", label: "Title", type: "text" }]),
        definition("weather", [
          { key: "temperature", label: "Temperature", type: "number" },
        ]),
      ]),
    );
    const items = Array.from({ length: 140 }, (_, index) =>
      source(`s-legacy-${index}`, "legacy", `Legacy feed ${index}`),
    );
    items.push(source("s-weather", "weather", "Campus weather"));
    items.push(source("s-weather-2", "weather", "Harbor weather"));
    vi.spyOn(api, "listDataSources").mockResolvedValue({
      items,
      total: items.length,
      page: 1,
      pageSize: 100,
    });

    form([
      {
        key: "dataSourceId",
        label: "Data",
        control: "data_source",
        requiredFields: { temperature: "number" },
      },
    ]);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Data: / })).toHaveTextContent(
        "2 compatible sources",
      ),
    );
    await userEvent.click(screen.getByRole("button", { name: /^Data: / }));
    const chooser = await screen.findByRole("dialog", { name: "Choose data" });
    expect(within(chooser).getByText("Campus weather")).toBeTruthy();
    expect(within(chooser).queryByText("Legacy feed 139")).toBeNull();
    await userEvent.type(
      within(chooser).getByRole("searchbox", {
        name: "Search compatible sources",
      }),
      "Campus",
    );
    expect(within(chooser).getByText("Campus weather")).toBeTruthy();
    expect(within(chooser).queryByText("Harbor weather")).toBeNull();
  });

  it("selects media through the paginated picker instead of a page snapshot", async () => {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(catalog([]));
    const assets = vi.spyOn(api, "assets");
    vi.spyOn(api, "asset").mockImplementation((id: string) =>
      Promise.resolve({ id, name: "Current hero", type: "image" } as never),
    );

    const { onChange } = form(
      [
        {
          key: "heroAssetId",
          label: "Hero",
          control: "media_asset",
          mediaTypes: ["video"],
        },
      ],
      { heroAssetId: "a-current" },
    );

    // The current selection resolves by ID; no fixed page is fetched.
    expect(assets).not.toHaveBeenCalled();
    const trigger = await screen.findByRole("button", { name: "Hero" });
    await waitFor(() => expect(trigger).toHaveTextContent("Current hero"));
    await userEvent.click(trigger);

    const picker = await screen.findByTestId("media-picker");
    expect(picker).toHaveAttribute("data-mode", "single");
    expect(picker).toHaveAttribute("data-types", "video");
    expect(picker).toHaveAttribute("data-selected", "a-current");
    await userEvent.click(
      screen.getByRole("button", { name: "confirm-picked" }),
    );
    expect(onChange).toHaveBeenCalledWith({ heroAssetId: "picked-1" });
    expect(
      screen.getByRole("button", { name: "Clear media selection" }),
    ).toBeTruthy();
  });
});

describe("DefinitionForm repeating groups", () => {
  const fields: ContentDefinitionField[] = [
    {
      key: "stops",
      label: "Stops",
      control: "repeating_group",
      maximumItems: 4,
      itemFields: [{ key: "name", label: "Stop name", control: "text" }],
    },
  ];

  function Host() {
    const [value, setValue] = useState<Record<string, unknown>>({
      stops: [{ name: "Alpha" }, { name: "Beta" }, { name: "Gamma" }],
    });
    return (
      <QueryClientProvider client={new QueryClient()}>
        <DefinitionForm fields={fields} value={value} onChange={setValue} />
      </QueryClientProvider>
    );
  }

  it("keeps each item's own input when an earlier item is removed", async () => {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(catalog([]));
    render(<Host />);
    const [, beta, gamma] = screen.getAllByRole("textbox");
    await userEvent.click(
      screen.getByRole("button", { name: "Remove Stops item 1" }),
    );
    const remaining = screen.getAllByRole("textbox");
    expect(remaining.map((input) => (input as HTMLInputElement).value)).toEqual(
      ["Beta", "Gamma"],
    );
    // The same elements, not other inputs rewritten to look like them.
    expect(remaining[0]).toBe(beta);
    expect(remaining[1]).toBe(gamma);
  });

  it("adds an empty item without disturbing the others", async () => {
    vi.spyOn(api, "contentDefinitions").mockResolvedValue(catalog([]));
    render(<Host />);
    const before = screen.getAllByRole("textbox");
    await userEvent.click(screen.getByRole("button", { name: "Add item" }));
    const after = screen.getAllByRole("textbox");
    expect(after).toHaveLength(4);
    before.forEach((input, index) => expect(after[index]).toBe(input));
    expect((after[3] as HTMLInputElement).value).toBe("");
  });
});
