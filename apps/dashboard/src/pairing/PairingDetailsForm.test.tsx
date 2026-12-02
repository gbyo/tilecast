// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n";
import { NativePresentationContext } from "../native-presentation/presentationContext";
import type { ApprovalForm } from "./pairingFlow";
import {
  LocationPicker,
  makeApprovalSchema,
  PairingDetailsForm,
} from "./PairingDetailsForm";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const t = i18n.getFixedT("en", "screens");

function Harness() {
  const { t: translate } = useTranslation("screens");
  const form = useForm<ApprovalForm>({
    resolver: zodResolver(
      useMemo(() => makeApprovalSchema(translate), [translate]),
    ),
    defaultValues: {
      name: "",
      locationId: undefined,
      roomName: "",
      roomNumber: "",
      description: "",
    },
  });
  return <PairingDetailsForm form={form} locations={[]} />;
}

describe("makeApprovalSchema", () => {
  it("requires a screen name of at least two characters", () => {
    const schema = makeApprovalSchema(t);
    expect(
      schema.safeParse({
        name: "Lobby Display",
        roomName: "",
        roomNumber: "",
        description: "",
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        name: "x",
        roomName: "",
        roomNumber: "",
        description: "",
      }).success,
    ).toBe(false);
  });

  it("keeps location and room details optional", () => {
    const parsed = makeApprovalSchema(t).safeParse({
      name: "Lobby Display",
      roomName: "",
      roomNumber: "",
      description: "",
    });
    expect(parsed.success).toBe(true);
  });
});

describe("PairingDetailsForm", () => {
  it("shows name and location first with details collapsed", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Harness />
      </MemoryRouter>,
    );

    expect(screen.getByLabelText("Screen name")).toBeInTheDocument();
    expect(screen.getByText("Location (optional)")).toBeInTheDocument();
    expect(
      screen.queryByLabelText("Room name (optional)"),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "More details" }));

    expect(screen.getByLabelText("Room name (optional)")).toBeInTheDocument();
    expect(screen.getByLabelText("Room number (optional)")).toBeInTheDocument();
    expect(screen.getByLabelText("Description (optional)")).toBeInTheDocument();
  });

  it("leaves a native presentation to create a location", async () => {
    const user = userEvent.setup();
    const navigate = vi.fn();
    render(
      <MemoryRouter>
        <NativePresentationContext.Provider value={{ navigate } as never}>
          <Harness />
        </NativePresentationContext.Provider>
      </MemoryRouter>,
    );

    await user.click(
      screen.getByRole("button", { name: "Create new location" }),
    );

    expect(navigate).toHaveBeenCalledWith("/settings/locations");
  });
});

function LocationHarness({ onChange }: { onChange: (id?: string) => void }) {
  const [value, setValue] = useState<string | undefined>("lobby");
  const locations = [
    { id: "lobby", name: "Lobby" },
    { id: "oak", name: "Oak" },
  ].map((location) => ({
    ...location,
    addressLine1: "",
    addressLine2: "",
    city: "",
    state: "",
    postalCode: "",
    country: "",
    screenCount: 0,
    createdAt: "",
    updatedAt: "",
  }));
  return (
    <MemoryRouter>
      <LocationPicker
        locations={locations}
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange(next);
        }}
      />
      <button type="button">Outside</button>
    </MemoryRouter>
  );
}

describe("LocationPicker", () => {
  it("keeps the committed location when a search is abandoned", async () => {
    const user = userEvent.setup();
    const change = vi.fn();
    render(<LocationHarness onChange={change} />);
    const input = screen.getByRole("combobox", { name: "Location (optional)" });
    expect(input).toHaveValue("Lobby");
    await user.clear(input);
    await user.type(input, "Oak");
    await screen.findByRole("option", { name: "Oak" });
    await user.keyboard("{Escape}");
    expect(input).toHaveValue("Lobby");
    await user.clear(input);
    await user.click(screen.getByRole("button", { name: "Outside" }));
    expect(input).toHaveValue("Lobby");
    expect(change).not.toHaveBeenCalled();
  });

  it("unassigns only when the Unassigned option is selected", async () => {
    const user = userEvent.setup();
    const change = vi.fn();
    render(<LocationHarness onChange={change} />);
    const input = screen.getByRole("combobox", { name: "Location (optional)" });
    await user.clear(input);
    await user.type(input, "Unassigned");
    await user.click(await screen.findByRole("option", { name: "Unassigned" }));
    expect(change).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(input).toHaveValue("Unassigned");
  });

  it("commits a different location when explicitly selected", async () => {
    const user = userEvent.setup();
    const change = vi.fn();
    render(<LocationHarness onChange={change} />);
    const input = screen.getByRole("combobox", { name: "Location (optional)" });
    await user.clear(input);
    await user.type(input, "Oak");
    await user.click(await screen.findByRole("option", { name: "Oak" }));
    expect(change).toHaveBeenCalledExactlyOnceWith("oak");
    expect(input).toHaveValue("Oak");
  });
});
