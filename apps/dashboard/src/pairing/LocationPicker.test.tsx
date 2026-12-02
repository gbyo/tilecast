// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { LocationPicker } from "./PairingDetailsForm";
import type { Location } from "../api/types";

afterEach(cleanup);

it("finds locations by their address and keeps unassigned available", async () => {
  const location = (
    id: string,
    name: string,
    addressLine1: string,
  ): Location => ({
    id,
    name,
    addressLine1,
    addressLine2: "",
    city: "Springfield",
    state: "",
    postalCode: "",
    country: "",
    screenCount: 0,
    createdAt: "",
    updatedAt: "",
  });
  const onChange = vi.fn();
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <LocationPicker
        locations={[
          location("a", "Lobby", "23 Pine Street"),
          location("b", "Office", "81 Oak Street"),
        ]}
        onChange={onChange}
      />
    </MemoryRouter>,
  );
  const input = screen.getByRole("combobox", { name: "Location (optional)" });
  await user.click(input);
  await user.clear(input);
  await user.type(input, "Oak");
  expect(
    await screen.findByRole("option", { name: /Office.*81 Oak Street/ }),
  ).toBeVisible();
  expect(
    screen.queryByRole("option", { name: /Lobby/ }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("option", { name: /Office/ }));
  expect(onChange).toHaveBeenCalledWith("b");
});
