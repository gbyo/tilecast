// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import type { LayoutPlacement } from "../../api/types";
import { PlacementInspector } from "./PlacementInspector";

vi.mock("../../api/fonts", () => ({
  listFonts: () => Promise.resolve([]),
}));
vi.mock("../../auth/AuthProvider", () => ({
  useAuth: () => ({ status: { csrfToken: "csrf", capabilities: [] } }),
}));
afterEach(cleanup);

const details = {
  dataSourceId: "staff",
  fields: ["name", "room"],
  widgetUsesSource: false,
};

function setup(
  rest: Partial<LayoutPlacement>,
  page: typeof details | undefined = details,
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
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <PlacementInspector
          item={item}
          details={page}
          dataSources={[]}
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
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), item };
}

const text = { primitive: { kind: "text", text: "Hi" } } as const;

it("binds a text to the selected item, without another source", async () => {
  const { user, item } = setup(text);
  await user.click(screen.getByRole("combobox", { name: "Content mode" }));
  await user.click(
    await screen.findByRole("option", { name: "Selected item" }),
  );
  expect(item.primitive?.binding).toEqual({
    dataSourceId: "staff",
    field: "name",
    record: "selected",
    format: "text",
  });
});

it("offers the selected item when the fields of the source are known", async () => {
  const { user, item } = setup(text, { ...details, fields: [] });
  await user.click(screen.getByRole("combobox", { name: "Content mode" }));
  expect(
    await screen.findByRole("option", { name: "Selected item" }),
  ).toHaveAttribute("aria-disabled", "true");
  expect(item.primitive).not.toHaveProperty("binding");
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
