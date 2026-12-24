// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { CapabilityDefinition, Role } from "../api/types";
import { builtinCapabilities, mockAuthAs } from "../test/capabilities";
import { RolesPage } from "./RolesPage";

const definition = (
  key: string,
  group: CapabilityDefinition["group"],
  extra: Partial<CapabilityDefinition> = {},
): CapabilityDefinition => ({
  key,
  group,
  requires: [],
  ownerReserved: false,
  delegable: true,
  grantable: true,
  ...extra,
});

const catalog: CapabilityDefinition[] = [
  definition("media.read", "media"),
  definition("media.upload", "media", { requires: ["media.read"] }),
  definition("media.edit", "media", { requires: ["media.read"] }),
  definition("media.tags.assign", "media", { requires: ["media.read"] }),
  definition("playlist.read", "playlists"),
  definition("users.manage", "administration", {
    delegable: false,
    grantable: false,
  }),
];

const role = (key: string, extra: Partial<Role> = {}): Role => ({
  key,
  name: key[0]!.toUpperCase() + key.slice(1),
  description: "",
  builtin: true,
  capabilities: builtinCapabilities(key),
  inactiveCapabilities: [],
  pendingCapabilities: [],
  userCount: 1,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  editable: false,
  assignable: true,
  ...extra,
});

const classroom = role("classroom_media", {
  name: "Classroom Media",
  description: "Upload and tag media in assigned folders.",
  builtin: false,
  capabilities: ["media.read", "media.upload"],
  userCount: 2,
  editable: true,
});

function renderPage() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RolesPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockAuthAs("administrator");
  vi.spyOn(api, "roles").mockResolvedValue([
    role("owner"),
    role("viewer"),
    classroom,
  ]);
  vi.spyOn(api, "capabilityCatalog").mockResolvedValue(catalog);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Roles", () => {
  it("lists built-in roles as fixed and custom roles as editable", async () => {
    renderPage();
    const custom = (await screen.findByText("Classroom Media")).closest(
      '[data-slot="item"]',
    ) as HTMLElement;
    expect(within(custom).getByText("Custom")).toBeInTheDocument();
    expect(within(custom).getByText(/2 people/)).toBeInTheDocument();
    expect(
      within(custom).getByRole("button", { name: "Edit" }),
    ).toBeInTheDocument();
    await userEvent.click(
      within(custom).getByRole("button", {
        name: "Actions for Classroom Media",
      }),
    );
    expect(
      await screen.findByRole("menuitem", { name: "Delete" }),
    ).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    const builtin = screen
      .getByText("Viewer")
      .closest('[data-slot="item"]') as HTMLElement;
    expect(within(builtin).getByText("Built-in")).toBeInTheDocument();
    // Built-in roles can be read and copied, never changed or removed.
    expect(
      within(builtin).getByRole("button", { name: "View" }),
    ).toBeInTheDocument();
    expect(within(builtin).queryByRole("button", { name: "Edit" })).toBeNull();
    await userEvent.click(
      within(builtin).getByRole("button", { name: "Actions for Viewer" }),
    );
    await screen.findByRole("menuitem", { name: "Duplicate" });
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  });

  it("offers role creation only to an account that manages roles", async () => {
    mockAuthAs("editor");
    renderPage();
    await screen.findByText("Classroom Media");
    expect(screen.queryByRole("button", { name: "Create role" })).toBeNull();
    // Without role management a built-in row has no menu at all.
    expect(
      screen.queryByRole("button", { name: "Actions for Viewer" }),
    ).toBeNull();
  });

  it("creates the Classroom Media role with only the Media capabilities it needs", async () => {
    const create = vi
      .spyOn(api, "createRole")
      .mockResolvedValue(role("classroom_media_2", { builtin: false }));
    renderPage();
    await userEvent.click(
      await screen.findByRole("button", { name: "Create role" }),
    );
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(
      within(dialog).getByLabelText("Name"),
      "Classroom Media",
    );
    // Applying tags needs viewing, so choosing it also turns viewing on.
    await userEvent.click(
      within(dialog).getByRole("checkbox", { name: /Apply tags/ }),
    );
    expect(
      within(dialog).getByRole("checkbox", { name: /View media/ }),
    ).toBeChecked();
    await userEvent.click(
      within(dialog).getByRole("checkbox", { name: /Upload media/ }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create role" }),
    );

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]![0]).toEqual({
      name: "Classroom Media",
      description: "",
      capabilities: ["media.read", "media.tags.assign", "media.upload"],
    });
  });

  it("shows a capability the account cannot grant as locked with the reason", async () => {
    renderPage();
    await userEvent.click(
      await screen.findByRole("button", { name: "Create role" }),
    );
    const dialog = await screen.findByRole("dialog");
    const manageUsers = within(dialog).getByRole("checkbox", {
      name: /Manage people/,
    });
    expect(manageUsers).toHaveAttribute("aria-disabled", "true");
    expect(
      within(dialog).getByText("Only an Owner can grant this."),
    ).toBeInTheDocument();
  });

  it("groups plugin capabilities by plugin and locks an inactive one the role still holds", async () => {
    const queueCall = definition("plugin.queue.call", "plugin", {
      plugin: "queue",
      pluginName: "Now Serving",
      title: "Call the next number",
      description: "Advance the queue from the counter.",
    });
    const oldRun = definition("plugin.old.run", "plugin", {
      plugin: "old",
      pluginName: "Old Plugin",
      title: "Run the old plugin",
      description: "Old.",
      active: false,
      grantable: false,
    });
    vi.spyOn(api, "capabilityCatalog").mockResolvedValue([
      ...catalog,
      queueCall,
      oldRun,
    ]);
    vi.spyOn(api, "roles").mockResolvedValue([
      role("owner"),
      { ...classroom, inactiveCapabilities: ["plugin.old.run"] },
    ]);
    renderPage();
    const custom = (await screen.findByText("Classroom Media")).closest(
      '[data-slot="item"]',
    ) as HTMLElement;
    await userEvent.click(within(custom).getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Plugin: Now Serving")).toBeInTheDocument();
    expect(
      within(dialog).getByRole("checkbox", { name: /Call the next number/ }),
    ).not.toBeChecked();
    const inactive = within(dialog).getByRole("checkbox", {
      name: /Run the old plugin/,
    });
    expect(inactive).toBeChecked();
    expect(inactive).toHaveAttribute("aria-disabled", "true");
    expect(
      within(dialog).getByText("Inactive: the plugin is not installed."),
    ).toBeInTheDocument();
  });

  describe("a saved grant that waits for a prerequisite", () => {
    const queueCall = definition("plugin.queue.call", "plugin", {
      plugin: "queue",
      pluginName: "Now Serving",
      title: "Call the next number",
      description: "Advance the queue from the counter.",
      requires: ["playlist.read"],
    });
    const waitingRole = {
      ...classroom,
      pendingCapabilities: ["plugin.queue.call"],
    };
    beforeEach(() => {
      vi.spyOn(api, "capabilityCatalog").mockResolvedValue([
        ...catalog,
        queueCall,
      ]);
      vi.spyOn(api, "roles").mockResolvedValue([role("owner"), waitingRole]);
    });
    const openCustom = async (action: RegExp) => {
      renderPage();
      const custom = (await screen.findByText("Classroom Media")).closest(
        '[data-slot="item"]',
      ) as HTMLElement;
      if (action.test("Duplicate")) {
        await userEvent.click(
          within(custom).getByRole("button", { name: /^Actions for/ }),
        );
        await userEvent.click(
          await screen.findByRole("menuitem", { name: action }),
        );
      } else {
        await userEvent.click(
          within(custom).getByRole("button", { name: action }),
        );
      }
      return screen.findByRole("dialog");
    };

    it("stays selected without its prerequisite in an edit", async () => {
      const update = vi.spyOn(api, "updateRole").mockResolvedValue(classroom);
      const dialog = await openCustom(/^Edit$/);
      expect(
        within(dialog).getByRole("checkbox", { name: /Call the next number/ }),
      ).toBeChecked();
      expect(
        within(dialog).getByRole("checkbox", { name: /View playlists/ }),
      ).not.toBeChecked();
      expect(
        within(dialog).getByText(/Waiting: the role lacks a capability/),
      ).toBeInTheDocument();
      // A save that only renames sends the grant without its prerequisite,
      // so it never activates the grant by itself.
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Save changes" }),
      );
      await waitFor(() => expect(update).toHaveBeenCalled());
      const sent = update.mock.calls[0]![1].capabilities;
      expect(sent).toContain("plugin.queue.call");
      expect(sent).not.toContain("playlist.read");
    });

    it("adds its prerequisites when an action that needs it is checked", async () => {
      const queueReset = definition("plugin.queue.reset", "plugin", {
        plugin: "queue",
        pluginName: "Now Serving",
        title: "Reset the queue",
        description: "Start the numbers again.",
        requires: ["plugin.queue.call"],
      });
      vi.spyOn(api, "capabilityCatalog").mockResolvedValue([
        ...catalog,
        queueCall,
        queueReset,
      ]);
      const update = vi.spyOn(api, "updateRole").mockResolvedValue(classroom);
      const dialog = await openCustom(/^Edit$/);
      await userEvent.click(
        within(dialog).getByRole("checkbox", { name: /Reset the queue/ }),
      );
      expect(
        within(dialog).getByRole("checkbox", { name: /View playlists/ }),
      ).toBeChecked();
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Save changes" }),
      );
      await waitFor(() => expect(update).toHaveBeenCalled());
      expect(update.mock.calls[0]![1].capabilities).toEqual(
        expect.arrayContaining([
          "plugin.queue.reset",
          "plugin.queue.call",
          "playlist.read",
        ]),
      );
    });

    it("is left out of a duplicate", async () => {
      const dialog = await openCustom(/^Duplicate/);
      expect(
        within(dialog).getByRole("checkbox", { name: /Call the next number/ }),
      ).not.toBeChecked();
      expect(
        within(dialog).getByRole("checkbox", { name: /View playlists/ }),
      ).not.toBeChecked();
    });
  });

  it("will not create a role with nothing selected", async () => {
    renderPage();
    await userEvent.click(
      await screen.findByRole("button", { name: "Create role" }),
    );
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText("Name"), "Empty role");
    expect(
      within(dialog).getByRole("button", { name: "Create role" }),
    ).toBeDisabled();
  });

  it("refuses to delete a role people still hold", async () => {
    const remove = vi.spyOn(api, "deleteRole").mockResolvedValue(undefined);
    renderPage();
    const custom = (await screen.findByText("Classroom Media")).closest(
      '[data-slot="item"]',
    ) as HTMLElement;
    await userEvent.click(
      within(custom).getByRole("button", {
        name: "Actions for Classroom Media",
      }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Delete" }),
    );
    expect(
      await screen.findByText(/2 people still hold this role/),
    ).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
  });
});
