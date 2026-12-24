// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { DataSource } from "../api/types";
import { NativeHostProvider } from "../native-host/NativeHostProvider";
import { NativePresentationNavigation } from "../native-presentation/NativePresentationNavigation";
import {
  installResultHost,
  removeResultHost,
  renderInPresentation,
} from "../test/nativeResultHost";
import {
  DataSourcePicker,
  DataSourcePickerPresentation,
} from "./DataSourcePicker";

const source = (id: string, name: string): DataSource => ({
  id,
  provider: "csv",
  name,
  description: "",
  configVersion: 2,
  configuration: {},
  status: "ready",
  cachedRecordCount: 12,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
});

const lunch = source("lunch", "Lunch rows");
const events = source("events", "Events");

function withClient(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{node}</QueryClientProvider>;
}

async function renderMain(
  ready: () => boolean,
  sources: DataSource[],
  props: { onChange?: (id: string) => void; value?: string } = {},
) {
  vi.spyOn(api, "previewSavedDataSource").mockResolvedValue({} as never);
  render(
    withClient(
      <MemoryRouter>
        <NativeHostProvider>
          <NativePresentationNavigation />
          <DataSourcePicker
            value={props.value ?? ""}
            sources={sources}
            csrf="csrf-token"
            onChange={props.onChange ?? vi.fn()}
          />
        </NativeHostProvider>
      </MemoryRouter>,
    ),
  );
  await waitFor(() => expect(ready()).toBe(true));
  await userEvent.click(screen.getByRole("button", { name: /Data Source: / }));
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  removeResultHost();
});

describe("DataSourcePicker in the iOS app", () => {
  it("sends the accepted ids and applies the returned source", async () => {
    const host = installResultHost();
    const onChange = vi.fn();
    await renderMain(host.ready, [lunch, events], {
      onChange,
      value: "events",
    });
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    expect(host.opened()[0]).toMatchObject({
      path: "/__native/modal/data-source-picker",
      result: "data-source-selection",
      size: "compact",
      input: {
        ids: ["lunch", "events"],
        value: "events",
        allowEmpty: true,
        canCreate: true,
      },
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    host.end({
      outcome: "completed",
      resultType: "data-source-selection",
      value: { kind: "source", id: "lunch" },
    });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("lunch"));
  });

  it("clears the field when the sheet returns no source", async () => {
    const host = installResultHost();
    const onChange = vi.fn();
    await renderMain(host.ready, [lunch], { onChange, value: "lunch" });
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    host.end({
      outcome: "completed",
      resultType: "data-source-selection",
      value: { kind: "none" },
    });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(""));
  });

  it("explains a source the field no longer accepts", async () => {
    const host = installResultHost();
    const onChange = vi.fn();
    await renderMain(host.ready, [lunch], { onChange });
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    host.end({
      outcome: "completed",
      resultType: "data-source-selection",
      value: { kind: "source", id: "deleted" },
    });
    expect(
      await screen.findByText(
        "That choice is no longer available. Choose again.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("changes nothing when the sheet is cancelled", async () => {
    const host = installResultHost();
    const onChange = vi.fn();
    await renderMain(host.ready, [lunch], { onChange });
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    host.end({ outcome: "cancelled" });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows the web dialog when the host cannot present it", async () => {
    const host = installResultHost({
      openReply: { ok: false, error: { code: "unavailable", message: "No" } },
    });
    await renderMain(host.ready, [lunch]);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });
});

function renderPresentation(
  input: unknown,
  resultType = "data-source-selection",
) {
  return renderInPresentation(
    <DataSourcePickerPresentation />,
    input,
    resultType,
    withClient,
  );
}

describe("DataSourcePickerPresentation", () => {
  it("shows only the offered sources and returns the one chosen", async () => {
    vi.spyOn(api, "listDataSources").mockResolvedValue({
      items: [events, lunch, source("other", "Not offered")],
      total: 3,
      page: 1,
      pageSize: 100,
    });
    const sheet = renderPresentation({
      ids: ["lunch", "events"],
      allowEmpty: false,
      canCreate: false,
    });
    await userEvent.click(
      await screen.findByRole("button", { name: /Events/ }),
    );
    expect(screen.queryByText("Not offered")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /No data/ })).toBeNull();
    expect(sheet.complete).toHaveBeenCalledWith("data-source-selection", {
      kind: "source",
      id: "events",
    });
  });

  it("loads an offered source beyond the first page", async () => {
    vi.spyOn(api, "listDataSources").mockResolvedValue({
      items: [lunch],
      total: 101,
      page: 1,
      pageSize: 100,
    });
    const load = vi
      .spyOn(api, "getDataSource")
      .mockResolvedValue(source("late", "Late source") as never);
    renderPresentation({
      ids: ["lunch", "late"],
      allowEmpty: true,
      canCreate: false,
    });
    expect(
      await screen.findByRole("button", { name: /Late source/ }),
    ).toBeInTheDocument();
    expect(load).toHaveBeenCalledWith("late");
  });

  it("returns Connect to the main page", async () => {
    vi.spyOn(api, "listDataSources").mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });
    const sheet = renderPresentation({
      ids: [],
      allowEmpty: true,
      canCreate: true,
    });
    await waitFor(() =>
      expect(sheet.lastHeader()?.actions?.[0]).toMatchObject({ id: "connect" }),
    );
    sheet.act("connect");
    expect(sheet.complete).toHaveBeenCalledWith("data-source-selection", {
      kind: "connect",
    });
  });

  it("refuses input it does not understand", () => {
    renderPresentation({ ids: "lunch", allowEmpty: true, canCreate: false });
    expect(
      screen.getByText("This picker could not open. Close it and try again."),
    ).toBeInTheDocument();
  });
});
