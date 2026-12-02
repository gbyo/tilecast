// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  Command,
  CommandDialog,
  CommandInput,
  CommandItem,
  CommandList,
} from "./command";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the palette title and description inside the dialog", async () => {
  render(
    <CommandDialog open title="Search Studio" description="Find a destination">
      <Command label="Search">
        <CommandInput aria-label="Search" />
        <CommandList>
          <CommandItem>Layouts</CommandItem>
        </CommandList>
      </Command>
    </CommandDialog>,
  );
  const dialog = await screen.findByRole("dialog", { name: "Search Studio" });
  expect(dialog).toHaveAccessibleDescription("Find a destination");
  expect(
    within(dialog).getByRole("heading", { name: "Search Studio" }),
  ).toBeInTheDocument();
  expect(
    within(dialog).getByRole("combobox", { name: "Search" }),
  ).toBeInTheDocument();
});
