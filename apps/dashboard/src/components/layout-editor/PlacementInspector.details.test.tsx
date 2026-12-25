// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { api } from "../../api/client";
import type { DataSource, LayoutPlacement } from "../../api/types";
import { PlacementInspector } from "./PlacementInspector";

vi.mock("../../api/fonts", () => ({
  listFonts: () => Promise.resolve([]),
}));
vi.mock("../../auth/AuthProvider", () => ({
  useAuth: () => ({ status: { csrfToken: "csrf", capabilities: [] } }),
}));
vi.mock("../../settings/regionalProfile", () => ({
  useOrganizationRegionalProfile: () => ({
    locale: "en-US",
    timezone: "UTC",
    dateFormat: "locale",
    timeFormat: "locale",
    firstDayOfWeek: "sunday",
    ready: true,
  }),
}));
vi.spyOn(api, "previewSavedDataSource");
vi.spyOn(api, "providerCatalog").mockResolvedValue({ providers: [] } as never);
afterEach(cleanup);

const details = {
  dataSourceId: "staff",
  fields: ["name", "room"],
  widgetUsesSource: false,
};

function setup(
  rest: Partial<LayoutPlacement>,
  page: typeof details | null = details,
  dataSources: DataSource[] = [],
) {
  const item: LayoutPlacement = {
    id: "a",
    type: "primitive",
    name: "Name",
    x: 0,
    y: 0,
    width: 800,
    height: 200,
    layer: 0,
    opacity: 1,
    visible: true,
    locked: false,
    ...structuredClone(rest),
  };
  const client = new QueryClient();
  const view = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PlacementInspector
          item={structuredClone(item)}
          details={page ?? undefined}
          dataSources={dataSources}
          update={(change) => change(item)}
          arrange={vi.fn()}
          openSections={["data"]}
          onOpenSectionsChange={vi.fn()}
          group={vi.fn()}
          ungroup={vi.fn()}
          canGroup={false}
          rotate={() => undefined}
          playEntrances={() => undefined}
        />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const { rerender } = render(view());
  return { user: userEvent.setup(), item, rerender: () => rerender(view()) };
}

const text = { primitive: { kind: "text", text: "Hi" } } as const;
const staff = {
  fields: [
    // i18n-ignore: fixture user content, not UI text
    { key: "name", label: "Name", type: "text" },
    // i18n-ignore: fixture user content, not UI text
    { key: "room", label: "Room", type: "text" },
  ],
  records: [{ id: "1", values: { name: "Ada", room: "" } }],
};
const weather = {
  fields: [
    // i18n-ignore: fixture user content, not UI text
    { key: "temperature", label: "Temperature", type: "number" },
    // i18n-ignore: fixture user content, not UI text
    { key: "temperatureUnit", label: "Unit", type: "text" },
  ],
  records: [
    { id: "current", values: { temperature: "72", temperatureUnit: "°F" } },
  ],
};
const lobby = {
  id: "weather",
  name: "Lobby weather",
  provider: "weather",
  status: "ready",
} as unknown as DataSource;

it("shows a weather value in a text, and goes back to typed text", async () => {
  vi.mocked(api.previewSavedDataSource).mockResolvedValue(weather as never);
  const { user, item, rerender } = setup(text, null, [lobby]);
  await user.click(screen.getByRole("button", { name: "Use live data" }));
  await user.click(
    await screen.findByRole("button", { name: /Lobby weather/ }),
  );
  // Nothing is bound until a value is chosen.
  expect(item.primitive).not.toHaveProperty("binding");
  await user.click(
    await screen.findByRole("button", { name: /Temperature.*72°F/ }),
  );
  expect(item.primitive?.binding).toEqual({
    dataSourceId: "weather",
    field: "temperature",
    suffix: "°F",
    format: "auto",
  });
  rerender();
  expect(
    await screen.findByRole("button", { name: /72°F.*Temperature/ }),
  ).toBeVisible();
  await user.type(screen.getByRole("textbox", { name: "Text before" }), "!");
  expect(item.primitive?.binding?.prefix).toBe("!");
  await user.click(screen.getByRole("button", { name: "Type text instead" }));
  // i18n-ignore: fixture user content, not UI text
  expect(item.primitive).toEqual({ kind: "text", text: "Hi" });
});

it("says when the value is gone from its source", async () => {
  vi.mocked(api.previewSavedDataSource).mockResolvedValue(weather as never);
  const binding = { dataSourceId: "weather", field: "title" };
  setup({ primitive: { kind: "text", binding } }, null, [lobby]);
  expect(await screen.findByRole("alert")).toHaveTextContent("“title”");
});

it("shows a group only while a value is not empty", async () => {
  vi.mocked(api.previewSavedDataSource).mockResolvedValue(weather as never);
  const { user, item } = setup({ primitive: { kind: "group" } }, null, [lobby]);
  await user.click(screen.getByRole("combobox", { name: "Visibility" }));
  await user.click(
    await screen.findByRole("option", {
      name: "Only while a value is not empty",
    }),
  );
  await user.click(
    await screen.findByRole("button", { name: /Lobby weather/ }),
  );
  await user.click(await screen.findByRole("button", { name: /Temperature/ }));
  expect(item.primitive?.binding).toEqual({
    dataSourceId: "weather",
    field: "temperature",
    hideWhenEmpty: true,
  });
});

it("binds a text to the selected item, without another source", async () => {
  vi.mocked(api.previewSavedDataSource).mockResolvedValue(staff as never);
  const { user, item } = setup(text);
  await user.click(screen.getByRole("button", { name: "Use live data" }));
  await user.click(
    await screen.findByRole("button", { name: /Selected item/ }),
  );
  await user.click(await screen.findByRole("button", { name: /Name.*Ada/ }));
  expect(item.primitive?.binding).toEqual({
    dataSourceId: "staff",
    field: "name",
    record: "selected",
    format: "text",
  });
});

it("offers the selected item when the fields of the source are known", async () => {
  const { user } = setup(text, { ...details, fields: [] });
  await user.click(screen.getByRole("button", { name: "Use live data" }));
  expect(await screen.findByText("No data connected yet")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Selected item/ })).toBeNull();
});

it("limits a Widget to the selected item when it has the same source", async () => {
  const widget = { type: "widget", widgetId: "w" } as const;
  const { user, item } = setup(widget, { ...details, widgetUsesSource: true });
  await user.click(
    screen.getByRole("switch", { name: "Show only the selected item" }),
  );
  expect(item.record).toBe("selected");
  cleanup();
  setup(widget);
  expect(screen.queryByRole("switch")).toBeNull();
});
