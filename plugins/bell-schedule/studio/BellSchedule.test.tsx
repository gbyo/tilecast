// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chooseOption,
  renderPluginRoute,
  stubStudioApi,
} from "@tilecast/studio/testing";
import { BellSchedulePage } from "./BellSchedulePage";
import { ScheduleEditorPage } from "./ScheduleEditorPage";
import type { SchoolDay, SchoolDocument, SchoolOverview } from "./types";

const day = (date: string, over: Partial<SchoolDay> = {}): SchoolDay => ({
  date,
  dayType: "Regular",
  label: "",
  closed: false,
  source: "weekday",
  periods: [
    {
      name: "1st Period",
      kind: "class",
      start: `${date}T13:00:00Z`,
      end: `${date}T14:00:00Z`,
    },
    {
      name: "Lunch",
      kind: "lunch",
      start: `${date}T14:05:00Z`,
      end: `${date}T14:35:00Z`,
    },
  ],
  ...over,
});

const overview: SchoolOverview = {
  id: "s1",
  name: "High School",
  enabled: true,
  timezone: "America/New_York",
  dayTypes: ["Regular", "2-hour delay"],
  days: [
    day("2026-12-16"),
    day("2026-12-17", {
      closed: true,
      dayType: "",
      label: "Snow day",
      source: "change",
      periods: [],
    }),
  ],
};

const school: SchoolDocument = {
  id: "s1",
  name: "High School",
  enabled: true,
  revision: 4,
  timezone: "America/New_York",
  dayTypes: [
    { name: "Regular", weekdays: [1, 2, 3, 4, 5] },
    { name: "2-hour delay", weekdays: [] },
  ],
  periods: [
    {
      dayType: "Regular",
      name: "1st Period",
      kind: "class",
      start: "08:00",
      end: "09:00",
    },
  ],
  rotation: [],
  rotationDays: [1, 2, 3, 4, 5],
  calendar: [],
};

function api(items: SchoolOverview[] = [overview]) {
  return stubStudioApi({
    installed: ["bell_schedule"],
    respond: (path) => {
      if (path.endsWith("/bell-schedule/overview"))
        return { items, total: items.length };
      if (path.endsWith("/screens"))
        return { items: [{ id: "scr1", name: "Hallway" }], total: 1 };
      if (path.includes("/days/")) return overview;
      if (path.endsWith("/schools/s1")) return school;
      if (path.endsWith("/bell_schedule/feeds"))
        return { items: [{ id: "ds1", instanceId: "s1" }], total: 1 };
      return undefined;
    },
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Bell Schedule page", () => {
  it("shows the period on now and leads to a Widget of the feed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime("2026-12-16T13:30:00Z");
    api();
    renderPluginRoute(<BellSchedulePage />, { path: "/plugins/bell-schedule" });
    expect(await screen.findByText(/1st Period until 9:00/)).toBeVisible();
    const link = await screen.findByRole("link", { name: "Add to a screen" });
    expect(link).toHaveAttribute(
      "href",
      "/widgets/new/bell_schedule_bell-schedule?dataSource=ds1&returnTo=%2Fplugins%2Fbell-schedule",
    );
  });

  it("changes today and undoes the change of another day", async () => {
    const user = userEvent.setup();
    const { submitted } = api();
    renderPluginRoute(<BellSchedulePage />, {
      path: "/plugins/bell-schedule",
      capabilities: ["plugins.use", "plugin.bell_schedule.change_day"],
    });
    await user.click(
      await screen.findByRole("button", { name: "Change today" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("radio", { name: "2-hour delay" }),
    );
    await user.type(within(dialog).getByRole("textbox"), "Ice");
    await user.click(
      within(dialog).getByRole("button", { name: "Change day" }),
    );
    await waitFor(() =>
      expect(submitted).toEqual([
        { closed: false, dayType: "2-hour delay", label: "Ice" },
      ]),
    );
    await user.click(screen.getByRole("button", { name: /Snow day/ }));
    await user.click(
      await screen.findByRole("button", { name: "Undo change" }),
    );
    await waitFor(() => expect(submitted).toHaveLength(2));
    // This account changes days and does not edit schedules.
    expect(screen.queryByRole("link", { name: /Edit/ })).toBeNull();
  });

  it("offers no change without the capability", async () => {
    api();
    renderPluginRoute(<BellSchedulePage />, {
      path: "/plugins/bell-schedule",
      capabilities: ["plugins.use"],
    });
    await screen.findByText("High School");
    expect(screen.queryByRole("button", { name: "Change today" })).toBeNull();
  });

  it("invites the first schedule", async () => {
    api([]);
    renderPluginRoute(<BellSchedulePage />, { path: "/plugins/bell-schedule" });
    expect(await screen.findByText("Add your bell schedule")).toBeVisible();
    expect(screen.getByRole("link", { name: "New schedule" })).toHaveAttribute(
      "href",
      "/plugins/bell-schedule/editor",
    );
  });
});

describe("schedule editor", () => {
  it("duplicates a day type, fits it to a delay, and saves", async () => {
    const user = userEvent.setup();
    const { submitted } = api();
    renderPluginRoute(<ScheduleEditorPage />, {
      path: "/plugins/bell-schedule/editor/s1",
      patterns: ["/plugins/bell-schedule/editor/:id"],
    });
    await user.click(await screen.findByRole("button", { name: "Duplicate" }));
    await user.click(screen.getByRole("button", { name: "Set all times" }));
    const dialog = await screen.findByRole("dialog");
    const first = within(dialog).getByLabelText("First bell");
    await user.clear(first);
    await user.type(first, "08:30");
    await user.click(within(dialog).getByRole("button", { name: "Set times" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({
      expectedRevision: 4,
      dayTypes: [
        { name: "Regular" },
        { name: "2-hour delay" },
        { name: "Regular copy", weekdays: [] },
      ],
      periods: [
        { dayType: "Regular", start: "08:00", end: "09:00" },
        { dayType: "Regular copy", start: "08:30", end: "09:00" },
      ],
    });
  });

  it("puts a countdown bar on chosen screens", async () => {
    const user = userEvent.setup();
    const { submitted } = api();
    renderPluginRoute(<ScheduleEditorPage />, {
      path: "/plugins/bell-schedule/editor/s1",
      patterns: ["/plugins/bell-schedule/editor/:id"],
    });
    await user.click(
      await screen.findByRole("switch", { name: "Countdown bar" }),
    );
    await chooseOption("Target type", "Individual screens");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText(
        "Choose at least one screen, group, or location.",
      ),
    ).toBeVisible();
    expect(submitted).toHaveLength(0);
    await user.click(await screen.findByRole("checkbox", { name: "Hallway" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({
      barEnabled: true,
      targetScope: "screens",
      targetIds: ["scr1"],
      barWhen: "always",
    });
  });

  it("starts with a whole day and asks for a name", async () => {
    const user = userEvent.setup();
    const { submitted } = api();
    renderPluginRoute(<ScheduleEditorPage />, {
      path: "/plugins/bell-schedule/editor",
      patterns: ["/plugins/bell-schedule/editor"],
    });
    expect(
      await screen.findAllByRole("group", { name: /^Period \d+$/ }),
    ).toHaveLength(8);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Enter a name.")).toBeVisible();
    expect(submitted).toHaveLength(0);
  });
});
