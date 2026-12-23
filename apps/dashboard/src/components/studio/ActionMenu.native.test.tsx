// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativeHostProvider } from "../../native-host/NativeHostProvider";
import {
  installResultHost,
  removeResultHost,
  renderInPresentation,
} from "../../test/nativeResultHost";
import { ActionMenuButton, type StudioActionGroup } from "./ActionMenu";
import { ActionMenuPresentation } from "./ActionMenuPresentation";

function stubPhone() {
  const queries = ["(any-pointer: coarse)", "(max-width: 639px)"];
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: queries.includes(query),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }));
}

function menu(listeners: {
  onEdit?: () => void;
  onDelete?: () => void;
  onMove?: () => void;
  deleteDisabled?: boolean;
}): StudioActionGroup[] {
  return [
    {
      actions: [
        {
          id: "edit",
          label: "Edit details",
          icon: "details",
          onSelect: listeners.onEdit ?? (() => {}),
        },
        {
          id: "move",
          label: "Move to",
          items: [
            {
              id: "lobby",
              label: "Lobby",
              onSelect: listeners.onMove ?? (() => {}),
            },
          ],
        },
      ],
    },
    {
      actions: [
        {
          id: "delete",
          label: "Delete",
          icon: "trash",
          role: "destructive",
          disabled: listeners.deleteDisabled,
          onSelect: listeners.onDelete ?? (() => {}),
        },
      ],
    },
  ];
}

function renderInApp(actions: StudioActionGroup[]) {
  return render(
    <NativeHostProvider>
      <ActionMenuButton label="Actions for Lobby" actions={actions} />
    </NativeHostProvider>,
  );
}

beforeEach(stubPhone);

afterEach(() => {
  cleanup();
  removeResultHost();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ActionMenuButton in the iOS app", () => {
  it("opens the menu in a native sheet and runs the command chosen there", async () => {
    const host = installResultHost();
    const onDelete = vi.fn();
    renderInApp(menu({ onDelete }));
    await waitFor(() => expect(host.ready()).toBe(true));

    await userEvent.click(
      screen.getByRole("button", { name: "Actions for Lobby" }),
    );
    await waitFor(() => expect(host.opened()).toHaveLength(1));
    expect(host.opened()[0]).toMatchObject({
      path: "/__native/modal/action-menu",
      title: "Actions for Lobby",
      size: "compact",
      result: "action-selection",
      input: {
        title: "Actions for Lobby",
        groups: [
          {
            actions: [
              { id: "edit", label: "Edit details", icon: "details" },
              {
                id: "move",
                label: "Move to",
                items: [{ id: "lobby", label: "Lobby" }],
              },
            ],
          },
          {
            actions: [
              {
                id: "delete",
                label: "Delete",
                icon: "trash",
                role: "destructive",
              },
            ],
          },
        ],
      },
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    host.end({
      outcome: "completed",
      resultType: "action-selection",
      value: { id: "delete" },
    });
    await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1));
  });

  it("runs a submenu command only under its own submenu", async () => {
    const host = installResultHost();
    const onMove = vi.fn();
    renderInApp(menu({ onMove }));
    await waitFor(() => expect(host.ready()).toBe(true));
    await userEvent.click(
      screen.getByRole("button", { name: "Actions for Lobby" }),
    );
    await waitFor(() => expect(host.opened()).toHaveLength(1));

    host.end({
      outcome: "completed",
      resultType: "action-selection",
      value: { id: "lobby", submenuId: "move" },
    });
    await waitFor(() => expect(onMove).toHaveBeenCalledTimes(1));
  });

  it("runs nothing for a cancelled sheet or a command the menu no longer offers", async () => {
    const host = installResultHost();
    const onDelete = vi.fn();
    const onEdit = vi.fn();
    const view = renderInApp(menu({ onDelete, onEdit }));
    await waitFor(() => expect(host.ready()).toBe(true));
    await userEvent.click(
      screen.getByRole("button", { name: "Actions for Lobby" }),
    );
    await waitFor(() => expect(host.opened()).toHaveLength(1));

    view.rerender(
      <NativeHostProvider>
        <ActionMenuButton
          label="Actions for Lobby"
          actions={menu({ onDelete, onEdit, deleteDisabled: true })}
        />
      </NativeHostProvider>,
    );
    host.end({
      outcome: "completed",
      resultType: "action-selection",
      value: { id: "delete" },
    });
    // A choice that names no current command, or another result type.
    host.end({ outcome: "cancelled" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onDelete).not.toHaveBeenCalled();
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("falls back to the touch drawer when the app cannot present the menu", async () => {
    const host = installResultHost({
      openReply: { ok: false, error: { code: "unsupported", message: "No" } },
    });
    const onEdit = vi.fn();
    renderInApp(menu({ onEdit }));
    await waitFor(() => expect(host.ready()).toBe(true));

    await userEvent.click(
      screen.getByRole("button", { name: "Actions for Lobby" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "Actions for Lobby",
    });
    expect(drawer).toHaveAttribute("data-slot", "drawer-popup");
    await userEvent.click(screen.getByRole("button", { name: "Edit details" }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
});

describe("ActionMenuPresentation", () => {
  const input = {
    title: "Actions for Lobby",
    groups: [
      {
        actions: [
          { id: "edit", label: "Edit details", icon: "details" },
          {
            id: "move",
            label: "Move to",
            items: [{ id: "lobby", label: "Lobby" }],
          },
          { id: "archive", label: "Archive", disabled: true },
        ],
      },
    ],
  };

  it("returns the chosen command and names the menu in the native header", async () => {
    const sheet = renderInPresentation(
      <ActionMenuPresentation />,
      input,
      "action-selection",
    );
    await waitFor(() =>
      expect(sheet.lastHeader()).toMatchObject({
        title: "Actions for Lobby",
        navigation: "close",
      }),
    );
    // The sheet page holds still: no sideways pan, bounce, or zoom.
    expect(document.documentElement.style.overflow).toBe("hidden");
    expect(document.body.style.overscrollBehavior).toBe("none");
    expect(document.body.style.touchAction).toBe("pan-y");
    expect(screen.getByRole("button", { name: "Archive" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Lobby" }));
    expect(sheet.complete).toHaveBeenCalledWith("action-selection", {
      id: "lobby",
      submenuId: "move",
    });
    // One choice per sheet: a second tap while it closes sends nothing.
    await userEvent.click(screen.getByRole("button", { name: "Edit details" }));
    expect(sheet.complete).toHaveBeenCalledTimes(1);
  });

  it("refuses input that is not an action menu", () => {
    const sheet = renderInPresentation(
      <ActionMenuPresentation />,
      { title: "Actions", groups: [{ actions: [{ id: "x", onSelect: 1 }] }] },
      "action-selection",
    );
    expect(screen.getByText("These actions are not available.")).toBeVisible();
    expect(sheet.complete).not.toHaveBeenCalled();
  });
});
