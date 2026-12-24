// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DataSource, LayoutDocument } from "../../api/types";
import { CanvasInspector } from "./CanvasInspector";

const document = (interactive: boolean): LayoutDocument => ({
  schemaVersion: 2,
  canvas: {
    width: 1920,
    height: 1080,
    orientation: "landscape",
    backgroundColor: "#000000",
    safeAreaPercent: 5,
  },
  placements: [
    {
      id: "card",
      type: "primitive",
      name: "Card",
      x: 0,
      y: 0,
      width: 400,
      height: 200,
      layer: 0,
      opacity: 1,
      visible: true,
      locked: false,
      primitive: { kind: "rectangle" },
      ...(interactive
        ? {
            interaction: {
              label: "Rooms",
              on: { activate: { action: "open_layout", layoutId: "rooms" } },
            },
          }
        : {}),
    },
  ],
  // The Server accepts values that the list does not offer.
  ...(interactive ? { interaction: { idleSeconds: 45 } } : {}),
});

afterEach(cleanup);

it("offers session limits only for a Layout that a visit can show", () => {
  const { rerender } = render(
    <CanvasInspector document={document(false)} update={vi.fn()} />,
  );
  expect(screen.queryByText("Visitor session")).toBeNull();
  rerender(
    <CanvasInspector document={document(false)} opened update={vi.fn()} />,
  );
  expect(screen.getByText("Visitor session")).toBeVisible();
});

it("stores the default corner, which differs from the first page's", async () => {
  const draft = document(false);
  render(
    <CanvasInspector
      document={draft}
      opened
      update={(change) => change(draft)}
    />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Visitor session" }));
  const corner = screen.getByRole("combobox", {
    name: "Back and Home buttons",
  });
  expect(corner).toHaveTextContent("Same as the first page");
  await user.click(corner);
  await user.click(await screen.findByRole("option", { name: "Bottom left" }));
  expect(draft.interaction).toEqual({ wayBack: "bottom_left" });
});

it("keeps an unlisted limit, and stores nothing for a default", async () => {
  const draft = document(true);
  render(
    <CanvasInspector document={draft} update={(change) => change(draft)} />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Visitor session" }));
  const idle = screen.getByRole("combobox", { name: "Start over after" });
  expect(idle).toHaveTextContent("45 seconds");
  await user.click(idle);
  await user.click(await screen.findByRole("option", { name: "1 minute" }));
  expect(draft.interaction).toBeUndefined();
});

it("moves the way back, and keeps the limits of the visit", async () => {
  const draft = document(true);
  render(
    <CanvasInspector document={draft} update={(change) => change(draft)} />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Visitor session" }));
  await user.click(
    screen.getByRole("combobox", { name: "Back and Home buttons" }),
  );
  await user.click(await screen.findByRole("option", { name: "Top right" }));
  expect(draft.interaction).toEqual({ idleSeconds: 45, wayBack: "top_right" });
});

it("makes the Layout a details page of a source", async () => {
  const draft = document(false);
  const staff = {
    id: "staff",
    name: "Staff",
    provider: "directory-entries",
    configuration: {},
  } as unknown as DataSource;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CanvasInspector
        document={draft}
        detailsSources={[staff]}
        update={(change) => change(draft)}
      />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Details page/ }));
  await user.click(
    screen.getByRole("button", { name: "Shows an item from: Choose data" }),
  );
  await user.click(await screen.findByText("Staff"));
  expect(draft.interaction).toEqual({ record: { dataSourceId: "staff" } });
});
