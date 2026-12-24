// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { DataSource, LayoutPrimitive } from "../../api/types";
import { TextContentFields } from "./LiveDataFields";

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

it("keeps the settings of each selected text when they take a value", async () => {
  vi.spyOn(api, "previewSavedDataSource").mockResolvedValue({
    fields: [
      // i18n-ignore: fixture user content, not UI text
      { key: "room", label: "Room", type: "text" },
      // i18n-ignore: fixture user content, not UI text
      { key: "name", label: "Name", type: "text" },
    ],
    records: [{ id: "1", values: { room: "12", name: "Ada" } }],
  } as never);
  const bound = (prefix: string): LayoutPrimitive => ({
    kind: "text",
    binding: { dataSourceId: "s", field: "room", prefix },
  });
  const layers = [
    bound("Room "),
    {
      ...bound("Now in "),
      binding: { ...bound("Now in ").binding!, hideWhenEmpty: true },
    },
  ];
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TextContentFields
        primitive={layers[0]!}
        sources={[
          { id: "s", name: "Staff", provider: "csv" } as unknown as DataSource,
        ]}
        csrf="csrf"
        update={(change) => layers.forEach(change)}
      />
    </QueryClientProvider>,
  );
  await user.click(await screen.findByRole("button", { name: /12.*Room/ }));
  await user.click(await screen.findByRole("button", { name: /Name.*Ada/ }));
  expect(layers.map((layer) => layer.binding)).toEqual([
    { dataSourceId: "s", field: "name", prefix: "Room ", format: "text" },
    {
      dataSourceId: "s",
      field: "name",
      prefix: "Now in ",
      hideWhenEmpty: true,
      format: "text",
    },
  ]);
});
