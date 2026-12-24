// @vitest-environment jsdom
// A source with several named datasets: which one a Widget reads, which
// fields it offers, and what connecting the source does to the Widget.
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api/client";
import type {
  ContentDefinitionField,
  DataSourceDataset,
  DataSourceDetail,
} from "@/api/types";
import type { WidgetConfiguration } from "../widgetEditorModel";
import {
  connectedDataset,
  selectableFields,
  type SourceData,
} from "./sourceDatasets";
import {
  connectDataSource,
  useAutomaticFieldMapping,
} from "./useAutomaticFieldMapping";
import { WidgetDatasetField } from "./WidgetDatasetField";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const dataset = (
  id: string,
  label: string,
  fields: string[],
): DataSourceDataset => ({ id, label, kind: "records", fields });

const views = dataset("approved", "Approved", ["name", "lunch"]);
const results = dataset("results.lunch", "Results: Lunch", [
  "result-choice",
  "result-responses",
]);
const fields = [
  { key: "name", label: "Name", type: "text" },
  { key: "lunch", label: "Lunch", type: "text" },
  { key: "result-choice", label: "Choice", type: "text", role: "label" },
  {
    key: "result-responses",
    label: "Responses",
    type: "number",
    role: "value",
  },
];
const form: SourceData = { fields, datasets: [views, results] };
const poll: SourceData = { fields: fields.slice(2), datasets: [results] };

const chart: ContentDefinitionField[] = [
  { key: "dataSourceId", label: "Data", control: "data_source" },
  {
    key: "dataset",
    label: "Dataset",
    control: "text",
    ui: { datasetOf: "dataSourceId" },
  },
  {
    key: "categoryField",
    label: "Category",
    control: "data_source_field",
    dataSourceFieldTypes: ["text"],
    ui: { semanticRole: "label" },
  },
  {
    key: "series",
    label: "Series",
    control: "repeating_group",
    itemFields: [
      { key: "label", label: "Label", control: "text", default: "" },
      {
        key: "field",
        label: "Value",
        control: "data_source_field",
        dataSourceFieldTypes: ["number"],
        ui: { semanticRole: "value" },
      },
    ],
  },
];
const empty = { dataSourceId: "", dataset: "", categoryField: "", series: [] };
const keys = (source: SourceData, name: string) =>
  selectableFields(source, name).map(({ key }) => key);

describe("the fields of the dataset a Widget reads", () => {
  it("leaves out fields that only another dataset has", () => {
    expect(keys(form, "")).toEqual(["name", "lunch"]);
    expect(keys(form, "results.lunch")).toEqual([
      "result-choice",
      "result-responses",
    ]);
    // The Player reads the first dataset when the named one is gone.
    expect(keys(form, "results.gone")).toEqual(["name", "lunch"]);
  });

  it("offers every field of a source without stored data", () => {
    expect(keys({ fields, datasets: [] }, "")).toHaveLength(4);
    expect(keys({ fields }, "anything")).toHaveLength(4);
  });

  it("names a dataset only for a source that labels them", () => {
    expect(connectedDataset(form, "")).toBe("approved");
    expect(connectedDataset(form, "results.lunch")).toBe("results.lunch");
    expect(connectedDataset(form, "of-another-source")).toBe("approved");
    expect(
      connectedDataset({ datasets: [dataset("records", "", ["a"])] }, ""),
    ).toBe("");
  });
});

describe("connecting a source with results", () => {
  it("shows a poll without another choice", () => {
    expect(
      connectDataSource(chart, empty, "dataSourceId", { id: "poll", ...poll }),
    ).toEqual({
      dataSourceId: "poll",
      dataset: "results.lunch",
      categoryField: "result-choice",
      series: [{ label: "", field: "result-responses" }],
    });
  });

  it("adds no series when the source declares no value", () => {
    expect(
      connectDataSource(chart, empty, "dataSourceId", { id: "form", ...form }),
    ).toMatchObject({ dataset: "approved", series: [] });
  });
});

function sources() {
  const all: Record<string, SourceData> = { form, poll };
  vi.spyOn(api, "getDataSource").mockImplementation((id: string) =>
    Promise.resolve({ id, name: id, ...all[id] } as DataSourceDetail),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

function editor(initial: WidgetConfiguration) {
  return renderHook(
    () => {
      const [configuration, setConfiguration] = useState(initial);
      useAutomaticFieldMapping({
        fields: chart,
        configuration,
        readOnly: false,
        updateConfiguration: setConfiguration,
      });
      return { configuration, setConfiguration };
    },
    { wrapper: sources() },
  );
}

describe("choosing another dataset in the editor", () => {
  it("changes nothing when a saved Widget opens", async () => {
    const saved = {
      ...empty,
      dataSourceId: "form",
      dataset: "results.lunch",
    };
    const { result } = editor(saved);
    await settle();
    expect(result.current.configuration).toBe(saved);
  });

  it("maps the fields of the dataset, and then leaves them alone", async () => {
    const { result } = editor({
      ...empty,
      dataSourceId: "form",
      dataset: "approved",
      categoryField: "name",
    });
    await settle();
    act(() =>
      result.current.setConfiguration((current) => ({
        ...current,
        dataset: "results.lunch",
      })),
    );
    await waitFor(() =>
      expect(result.current.configuration).toMatchObject({
        categoryField: "result-choice",
        series: [{ field: "result-responses" }],
      }),
    );
    act(() =>
      result.current.setConfiguration((current) => ({
        ...current,
        series: [],
      })),
    );
    await settle();
    expect(result.current.configuration.series).toEqual([]);
  });
});

describe("following the first dataset", () => {
  it("keeps that choice instead of naming the dataset", async () => {
    const { result } = editor({
      ...empty,
      dataSourceId: "form",
      dataset: "results.lunch",
      categoryField: "result-choice",
    });
    await settle();
    act(() =>
      result.current.setConfiguration((current) => ({
        ...current,
        dataset: "",
      })),
    );
    await settle();
    expect(result.current.configuration.dataset).toBe("");
    // The fields still follow the dataset that the Widget reads now.
    expect(result.current.configuration.categoryField).not.toBe(
      "result-choice",
    );
  });
});

describe("the dataset control", () => {
  function control(sourceId: string, value: string) {
    const onChange = vi.fn();
    const Wrapper = sources();
    render(
      <Wrapper>
        <WidgetDatasetField
          sourceKey="dataSourceId"
          field={chart[1]!}
          fields={chart}
          path="dataset"
          value={value}
          values={{}}
          rootFields={chart}
          rootValues={{ dataSourceId: sourceId }}
          onChange={onChange}
          readOnly={false}
          csrf="token"
          focusPath={null}
          focusNonce={0}
          errorFor={() => undefined}
        />
      </Wrapper>,
    );
    return onChange;
  }

  it("offers the names of the datasets", async () => {
    const onChange = control("form", "approved");
    const select = await screen.findByRole("combobox");
    await waitFor(() => expect(select).toHaveTextContent("Approved"));
    const user = userEvent.setup();
    await user.click(select);
    await user.click(
      await screen.findByRole("option", { name: "Results: Lunch" }),
    );
    expect(onChange).toHaveBeenCalledWith("results.lunch");
  });

  it("keeps showing a dataset that the source no longer has", async () => {
    control("form", "results.gone");
    await waitFor(() =>
      expect(screen.getByRole("combobox")).toHaveTextContent(
        "results.gone (no longer available)",
      ),
    );
  });
});
