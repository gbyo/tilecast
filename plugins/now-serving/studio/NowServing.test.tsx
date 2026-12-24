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
import { CounterPage } from "./CounterPage";
import { QueuesPage } from "./QueuesPage";
import type { Queue } from "./types";

const queue: Queue = {
  id: "q1",
  name: "Front office",
  enabled: true,
  counters: ["Window 1", "Window 2"],
  next: "A48",
  nextNumber: 48,
  firstNumber: 1,
  lastNumber: 99,
  calls: [
    {
      id: "c2",
      ticket: "A47",
      counter: "Window 2",
      calledAt: "2026-12-16T15:18:00Z",
      number: 47,
    },
    {
      id: "c1",
      ticket: "A46",
      counter: "Window 1",
      calledAt: "2026-12-16T15:16:00Z",
      number: 46,
    },
  ],
};
const called: Queue = {
  ...queue,
  next: "A49",
  nextNumber: 49,
  calls: [
    {
      id: "c3",
      ticket: "A48",
      counter: "Window 1",
      calledAt: "2026-12-16T15:20:00Z",
      number: 48,
    },
    ...queue.calls,
  ],
};

const clerk = ["plugins.use", "plugin.now_serving.call"];
const manager = [
  ...clerk,
  "plugins.manage",
  "widget.edit",
  "plugin.now_serving.reset",
];

function api(items: Queue[] = [queue]) {
  return stubStudioApi({
    installed: ["now_serving"],
    respond: (path) => {
      if (path.endsWith("/overview")) return { items, total: items.length };
      if (path.includes("/queues/q1/")) return called;
      if (path.endsWith("/now_serving/feeds"))
        return { items: [{ id: "ds1", instanceId: "q1" }] };
      return undefined;
    },
  });
}

const counterPage = (path: string) =>
  renderPluginRoute(<CounterPage />, { path, capabilities: clerk });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("counter page", () => {
  it("calls the next number for the counter in the address", async () => {
    const user = userEvent.setup();
    const { submitted } = api();
    counterPage("/now-serving?queue=q1&counter=Window+1");
    // It shows what this window serves, not the newest call.
    expect(await screen.findByRole("status")).toHaveTextContent("A46");
    await user.click(screen.getByRole("button", { name: "Call A48" }));
    expect(submitted).toEqual([{ counter: "Window 1", ticket: "" }]);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("A48"),
    );
    expect(screen.getByRole("button", { name: "Call A49" })).toBeEnabled();
  });

  it("asks for a counter first", async () => {
    const user = userEvent.setup();
    api();
    counterPage("/now-serving");
    expect(
      await screen.findByRole("button", { name: "Call A48" }),
    ).toBeDisabled();
    await chooseOption("Counter", "Window 2");
    await user.click(screen.getByRole("button", { name: "Call A48" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Call A49" })).toBeEnabled(),
    );
  });

  it("calls a typed number", async () => {
    const user = userEvent.setup();
    const { submitted } = api();
    counterPage("/now-serving?queue=q1&counter=Window+2");
    await user.type(
      await screen.findByLabelText("Call another number"),
      "Order 12{Enter}",
    );
    expect(submitted).toEqual([{ counter: "Window 2", ticket: "Order 12" }]);
  });

  it("says when no queue is on", async () => {
    api([{ ...queue, enabled: false }]);
    counterPage("/now-serving");
    expect(await screen.findByText("No queue is on")).toBeVisible();
  });
});

describe("queues page", () => {
  it("shows where a queue stands and leads to its counter page", async () => {
    api();
    renderPluginRoute(<QueuesPage />, {
      path: "/plugins/now-serving",
      capabilities: manager,
    });
    expect(
      await screen.findByRole("link", { name: "Open counter page" }),
    ).toHaveAttribute("href", "/now-serving?queue=q1");
    expect(
      await screen.findByRole("link", { name: "Add to a screen" }),
    ).toHaveAttribute(
      "href",
      "/widgets/new/now_serving_now-serving?dataSource=ds1&returnTo=%2Fplugins%2Fnow-serving",
    );
  });

  it("moves the queue to another number", async () => {
    const user = userEvent.setup();
    const { submitted } = api();
    renderPluginRoute(<QueuesPage />, {
      path: "/plugins/now-serving",
      capabilities: manager,
    });
    await user.click(
      await screen.findByRole("button", { name: "Change next number" }),
    );
    const dialog = await screen.findByRole("dialog");
    const number = within(dialog).getByLabelText(/Next number/);
    await user.clear(number);
    await user.type(number, "120");
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
    await user.clear(number);
    await user.type(number, "1");
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(submitted).toEqual([{ number: 1, clear: true }]);
  });

  it("offers a viewer nothing to change", async () => {
    api();
    renderPluginRoute(<QueuesPage />, {
      path: "/plugins/now-serving",
      capabilities: ["plugins.use"],
    });
    expect(await screen.findByText("Front office")).toBeVisible();
    expect(screen.queryByRole("link", { name: /Edit/ })).toBeNull();
    expect(
      screen.queryByRole("link", { name: "Open counter page" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Change next number" }),
    ).toBeNull();
  });
});
