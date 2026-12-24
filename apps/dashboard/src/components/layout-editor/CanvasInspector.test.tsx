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
    <CanvasInspector
      chooseBackground={vi.fn()}
      document={document(false)}
      update={vi.fn()}
    />,
  );
  expect(screen.queryByText("Visitor session")).toBeNull();
  rerender(
    <CanvasInspector
      chooseBackground={vi.fn()}
      document={document(false)}
      opened
      update={vi.fn()}
    />,
  );
  expect(screen.getByText("Visitor session")).toBeVisible();
});

it("stores the default corner, which differs from the first page's", async () => {
  const draft = document(false);
  render(
    <CanvasInspector
      chooseBackground={vi.fn()}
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
    <CanvasInspector
      chooseBackground={vi.fn()}
      document={draft}
      update={(change) => change(draft)}
    />,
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
    <CanvasInspector
      chooseBackground={vi.fn()}
      document={draft}
      update={(change) => change(draft)}
    />,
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
        chooseBackground={vi.fn()}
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

it("rescales the layers to a new canvas size when the author stops typing", async () => {
  const draft = document(false);
  const update = vi.fn((change: (draft: LayoutDocument) => void) =>
    change(draft),
  );
  render(
    <CanvasInspector
      chooseBackground={vi.fn()}
      document={document(false)}
      update={update}
    />,
  );
  const width = screen.getByLabelText("Width");
  await userEvent.clear(width);
  await userEvent.type(width, "960");
  expect(update).not.toHaveBeenCalled();
  await userEvent.tab();
  expect(update).toHaveBeenCalledOnce();
  expect(draft.canvas).toMatchObject({ width: 960, orientation: "custom" });
  expect(draft.placements[0]).toMatchObject({ x: 0, width: 200, height: 200 });
});

it("offers to choose a background image, and removes a chosen one", async () => {
  const choose = vi.fn();
  const draft = document(false);
  draft.canvas.backgroundAssetId = "photo";
  const { rerender } = render(
    <CanvasInspector
      chooseBackground={choose}
      document={document(false)}
      update={vi.fn()}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Choose image" }));
  expect(choose).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  rerender(
    <CanvasInspector
      chooseBackground={choose}
      document={structuredClone(draft)}
      update={(change) => change(draft)}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Remove" }));
  expect(draft.canvas).not.toHaveProperty("backgroundAssetId");
});
