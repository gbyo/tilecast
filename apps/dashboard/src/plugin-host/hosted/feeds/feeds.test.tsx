// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PluginManifestV3 } from "@tilecast/plugin-sdk/manifest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderPluginRoute } from "../../testing";
import type { PluginFeedField, PluginFeedRecords } from "./api";
import { HostedFeedRecordsPage } from "./HostedFeedRecordsPage";
import { HostedFeedsPage } from "./HostedFeedsPage";
import { cellText, overridable, overrideValue, tableColumns } from "./model";

const manifest = {
  apiVersion: 3,
  id: "menu_board",
  name: "Menu Board",
  studio: { route: "/plugins/menu-board" },
  api: { basePaths: ["/plugins/menu-board"] },
  instances: [],
  feeds: [],
} as unknown as PluginManifestV3;

const field = (overrides: Partial<PluginFeedField>): PluginFeedField => ({
  key: "name",
  label: "Name",
  control: "text",
  type: "text",
  override: "upstream",
  personal: false,
  image: false,
  required: false,
  ...overrides,
});

const dataset = {
  id: "d1",
  feed: "items",
  feedVersion: 1,
  title: "Menu items",
  provider: "menu_board.items",
  name: "Lunch: Menu items",
  revision: 4,
  records: 1,
  publishedAt: "2026-11-23T09:00:00Z",
  stale: false,
  state: "healthy",
  imageIssues: 1,
  overrides: 1,
  widgetsUsing: 2,
  layoutsUsing: 0,
};

const page: PluginFeedRecords = {
  dataset,
  fields: [
    field({ key: "name", label: "Name", override: "local_until_changed" }),
    field({ key: "price", label: "Price", control: "number", type: "number" }),
    field({
      key: "photo",
      label: "Photo",
      control: "url",
      type: "asset",
      image: true,
    }),
  ],
  items: [
    {
      id: "item-1",
      upstream: { name: "Tea", price: 3 },
      overrides: {},
      effective: { name: "Tea", price: "3", photo: "" },
      removedOverrides: {
        name: { reason: "upstream_changed", removedAt: "2026-11-23T08:00:00Z" },
      },
      imageFailures: { photo: "invalid_image" },
    },
  ],
  total: 1,
};

function stub(records: PluginFeedRecords = page, reads: string[] = []) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const path =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const reply = (data: unknown) =>
        Promise.resolve(new Response(JSON.stringify({ data })));
      if (init?.method === "PUT") {
        sent.push({
          method: "PUT",
          path,
          body: JSON.parse(
            typeof init.body === "string" ? init.body : "{}",
          ) as unknown,
        });
        return reply(records.items[0]);
      }
      if (path.includes("/records")) {
        reads.push(path);
        return reply(records);
      }
      if (path.endsWith("/feeds")) return reply({ items: [dataset], total: 1 });
      return reply({ items: [] });
    }),
  );
  return sent;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("feed rules", () => {
  it("leaves ID and empty fields out of the records table", () => {
    const columns = tableColumns(
      [{ ...page.items[0]!, effective: { sku: "item-1", name: "Tea" } }],
      [field({ key: "sku" }), field({ key: "name" }), field({ key: "note" })],
    );
    expect(columns.map((column) => column.key)).toEqual(["name"]);
  });

  it("allows overrides only for local fields and types the value", () => {
    expect(overridable(field({ override: "upstream" }))).toBe(false);
    expect(overridable(field({ override: "local", image: true }))).toBe(false);
    expect(overridable(field({ override: "local_until_changed" }))).toBe(true);
    expect(overrideValue(field({ control: "number" }), " 2.5 ")).toEqual({
      ok: true,
      value: 2.5,
    });
    expect(overrideValue(field({ control: "boolean" }), "true")).toEqual({
      ok: true,
      value: true,
    });
    expect(overrideValue(field({ control: "boolean" }), "false")).toEqual({
      ok: true,
      value: false,
    });
    expect(overrideValue(field({}), "  ")).toEqual({ ok: true, value: null });
    expect(overrideValue(field({ control: "integer" }), "-12")).toEqual({
      ok: true,
      value: -12,
    });
  });

  it("refuses override drafts that are not their type", () => {
    for (const text of ["1.5", "1abc", "1e3", "99999999999999999999"]) {
      expect(overrideValue(field({ control: "integer" }), text)).toEqual({
        ok: false,
        problem: "integer",
      });
    }
    for (const text of ["abc", "0x10", "1e999", "Infinity", "2."]) {
      const result = overrideValue(field({ control: "number" }), text);
      if (text === "2.") expect(result).toEqual({ ok: true, value: 2 });
      else expect(result).toEqual({ ok: false, problem: "number" });
    }
    expect(overrideValue(field({ control: "boolean" }), "yes")).toEqual({
      ok: false,
      problem: "boolean",
    });
    expect(cellText(page.items[0]!, page.fields[2]!)).toBe("");
  });
});

describe("feed pages", () => {
  it("lists datasets with their state", async () => {
    stub();
    renderPluginRoute(
      <HostedFeedsPage pluginId="menu_board" manifest={manifest} />,
      {
        path: "/plugins/menu-board/feeds",
      },
    );
    expect(await screen.findByText("Lunch: Menu items")).toBeInTheDocument();
    expect(screen.getByText("Up to date")).toBeInTheDocument();
    expect(screen.getByText("1 image problem")).toBeInTheDocument();
    expect(screen.getByText(/Used by 2 Widgets/)).toBeInTheDocument();
  });

  it("links to the other generated pages of a plugin that lands on Feeds", async () => {
    stub();
    const landing = {
      ...manifest,
      webhooks: [{ id: "changes", title: "Changes", authentication: "token" }],
    } as unknown as PluginManifestV3;
    renderPluginRoute(
      <HostedFeedsPage pluginId="menu_board" manifest={landing} />,
      { path: "/plugins/menu-board/feeds" },
    );
    expect(
      await screen.findByRole("link", { name: /Webhooks/ }),
    ).toHaveAttribute("href", "/plugins/menu-board/webhooks");
    expect(screen.queryByRole("link", { name: /^Feeds$/ })).toBeNull();
  });

  it("shows upstream and effective values and saves an override", async () => {
    const sent = stub();
    renderPluginRoute(
      <HostedFeedRecordsPage pluginId="menu_board" manifest={manifest} />,
      {
        path: "/plugins/menu-board/feeds/d1",
        patterns: ["/plugins/menu-board/feeds/:datasetId"],
      },
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "View record item-1" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/because the provider changed this field/),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText("The file is not a supported image."),
    ).toBeInTheDocument();
    // Price is upstream only: no input.
    expect(within(dialog).getAllByLabelText("Your value")).toHaveLength(1);
    fireEvent.change(within(dialog).getByLabelText("Your value"), {
      target: { value: "Green tea" },
    });
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.path).toMatch(
      /\/plugins\/menu_board\/feeds\/d1\/overrides$/,
    );
    expect(sent[0]!.body).toEqual({
      recordId: "item-1",
      field: "name",
      value: "Green tea",
    });
  });

  it("lets a viewer read without editing", async () => {
    stub();
    renderPluginRoute(
      <HostedFeedRecordsPage pluginId="menu_board" manifest={manifest} />,
      {
        path: "/plugins/menu-board/feeds/d1",
        patterns: ["/plugins/menu-board/feeds/:datasetId"],
        role: "viewer",
      },
    );
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "View record item-1" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Your value")).toBeDisabled();
    expect(within(dialog).queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("refuses an override that is not its type", async () => {
    const sent = stub({
      ...page,
      fields: [
        field({
          key: "count",
          label: "Count",
          control: "integer",
          type: "integer",
          override: "local",
        }),
        field({
          key: "open",
          label: "Open",
          control: "boolean",
          type: "boolean",
          override: "local",
        }),
      ],
      items: [
        {
          ...page.items[0]!,
          upstream: {},
          effective: {},
          removedOverrides: {},
          imageFailures: {},
        },
      ],
    });
    renderPluginRoute(
      <HostedFeedRecordsPage pluginId="menu_board" manifest={manifest} />,
      {
        path: "/plugins/menu-board/feeds/d1",
        patterns: ["/plugins/menu-board/feeds/:datasetId"],
      },
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "View record item-1" }),
    );
    const dialog = await screen.findByRole("dialog");
    const [count, open] = within(dialog).getAllByLabelText("Your value");
    const [saveCount, saveOpen] = within(dialog).getAllByRole("button", {
      name: "Save",
    });
    fireEvent.change(count!, { target: { value: "1.5" } });
    await user.click(saveCount!);
    expect(
      within(dialog).getByText("Enter a whole number."),
    ).toBeInTheDocument();
    expect(count).toHaveAttribute("aria-invalid", "true");
    expect(sent).toHaveLength(0);
    // A boolean is an explicit choice, never free text.
    expect(open!.tagName).toBe("SELECT");
    await user.selectOptions(open!, "No");
    await user.click(saveOpen!);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body).toEqual({
      recordId: "item-1",
      field: "open",
      value: false,
    });
  });

  it("keeps the line breaks of a multiline override", async () => {
    const sent = stub({
      ...page,
      fields: [
        field({
          key: "notes",
          label: "Notes",
          control: "multiline_text",
          type: "text",
          override: "local",
        }),
      ],
      items: [
        {
          ...page.items[0]!,
          upstream: {},
          effective: {},
          removedOverrides: {},
          imageFailures: {},
        },
      ],
    });
    renderPluginRoute(
      <HostedFeedRecordsPage pluginId="menu_board" manifest={manifest} />,
      {
        path: "/plugins/menu-board/feeds/d1",
        patterns: ["/plugins/menu-board/feeds/:datasetId"],
      },
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "View record item-1" }),
    );
    const dialog = await screen.findByRole("dialog");
    const notes = within(dialog).getByLabelText("Your value");
    expect(notes.tagName).toBe("TEXTAREA");
    fireEvent.change(notes, { target: { value: "Soup\nBread" } });
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body).toEqual({
      recordId: "item-1",
      field: "notes",
      value: "Soup\nBread",
    });
  });

  it("pages through every record", async () => {
    const reads: string[] = [];
    stub(
      {
        ...page,
        items: Array.from({ length: 100 }, (_, index) => ({
          ...page.items[0]!,
          id: `item-${index + 1}`,
        })),
        total: 250,
      },
      reads,
    );
    renderPluginRoute(
      <HostedFeedRecordsPage pluginId="menu_board" manifest={manifest} />,
      {
        path: "/plugins/menu-board/feeds/d1",
        patterns: ["/plugins/menu-board/feeds/:datasetId"],
      },
    );
    const pager = await screen.findByRole("navigation", {
      name: "Feed record pages",
    });
    expect(within(pager).getByText("1–100 of 250")).toBeInTheDocument();
    expect(
      within(pager).getByRole("button", { name: "Previous" }),
    ).toBeDisabled();
    await userEvent
      .setup()
      .click(within(pager).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(reads.at(-1)).toMatch(/offset=100&limit=100$/));
    expect(
      await within(pager).findByText("101–200 of 250"),
    ).toBeInTheDocument();
  });
});
