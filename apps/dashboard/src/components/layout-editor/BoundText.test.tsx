// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../../api/client";
import { EditorBoundText } from "./BoundText";

vi.mock("../../settings/regionalProfile", () => ({
  useOrganizationRegionalProfile: () => ({
    locale: "en-US",
    timezone: "UTC",
    dateFormat: "locale",
    timeFormat: "locale",
    firstDayOfWeek: "sunday",
  }),
}));

it("shows the value on the canvas, or its name while it is empty", async () => {
  vi.spyOn(api, "previewSavedDataSource").mockResolvedValue({
    fields: [
      // i18n-ignore: fixture user content, not UI text
      { key: "temperature", label: "Temperature", type: "number" },
      // i18n-ignore: fixture user content, not UI text
      { key: "high", label: "Daily high", type: "number" },
    ],
    records: [{ id: "current", values: { temperature: "46.6" } }],
  } as never);
  const binding = { dataSourceId: "s", format: "auto", suffix: "°F" } as const;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EditorBoundText binding={{ ...binding, field: "temperature" }} />
      <EditorBoundText binding={{ ...binding, field: "high" }} />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("46.6°F")).toBeVisible();
  expect(screen.getByText("Daily high")).toBeVisible();
});
