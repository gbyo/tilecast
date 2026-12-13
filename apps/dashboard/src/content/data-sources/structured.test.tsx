// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { DataSourceDetail } from "../../api/types";
import { StructuredDataSourceEditor } from "./structured";

const zone = process.env.TZ;

beforeEach(() => {
  // 9:30 PM on Dec 13 in New York is already Dec 14 in UTC.
  process.env.TZ = "America/New_York";
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-14T02:30:00Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

const saved = {
  id: "ds-1",
  name: "Events",
  description: "",
  provider: "json",
  configuration: {
    url: "https://example.com/events.json",
    dateSelection: {
      enabled: true,
      dateFormat: "auto",
      timezone: "America/New_York",
      mode: "today",
      excludePast: false,
      noMatchBehavior: "empty",
    },
  },
} as unknown as DataSourceDetail;

describe("structured Data Source date preview", () => {
  it("previews today's local date, not the UTC date", async () => {
    vi.spyOn(api, "settings").mockResolvedValue({
      values: {
        "organization.locale": "en-US",
        "organization.timezone": "America/New_York",
        "organization.time_format": "locale",
      },
    } as never);
    vi.spyOn(api, "dataSourceDiagnostics").mockResolvedValue({} as never);
    const preview = vi
      .spyOn(api, "previewStructuredSource")
      .mockResolvedValue({ configuration: { data: { records: [] } } } as never);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <StructuredDataSourceEditor
          provider="json"
          dataSource={saved}
          csrf="csrf"
          onClose={() => undefined}
          onSaved={() => undefined}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Preview mapped data" }),
    );
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    expect(preview.mock.calls[0]?.[3]).toBe("2026-12-13");
  }, 15_000);
});
