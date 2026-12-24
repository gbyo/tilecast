// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../i18n";
import { SidebarProvider, useSidebar } from "../components/ui/sidebar";
import { SettingsIndex, SettingsShell } from "./SettingsShell";
import {
  settingsNavigation,
  type SettingsSectionId,
} from "./settingsNavigation";
import { mockAuthAs } from "../test/capabilities";

beforeEach(() => {
  mockAuthAs("owner");
});

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});

function Location() {
  return <output aria-label="location">{useLocation().pathname}</output>;
}

function PrimarySidebarState() {
  return <output aria-label="primary sidebar">{useSidebar().state}</output>;
}

function shellTree({
  active = "general",
  dirty = [],
}: {
  active?: SettingsSectionId;
  dirty?: SettingsSectionId[];
} = {}) {
  return (
    <MemoryRouter initialEntries={["/settings/general"]}>
      <SidebarProvider>
        <SettingsShell active={active} dirty={new Set(dirty)}>
          <Location />
          <PrimarySidebarState />
        </SettingsShell>
      </SidebarProvider>
    </MemoryRouter>
  );
}

function renderShell(
  opts: {
    active?: SettingsSectionId;
    dirty?: SettingsSectionId[];
  } = {},
) {
  return render(shellTree(opts));
}

const sections = () =>
  screen.getByRole("navigation", { name: "Settings sections" });

async function expandGroup(nav: HTMLElement, name: string | RegExp) {
  const trigger = within(nav).getByRole("button", { name });
  if (trigger.getAttribute("aria-expanded") === "false") {
    await userEvent.click(trigger);
  }
}

describe("SettingsShell navigation", () => {
  it("renders every group and section as a link", async () => {
    renderShell();
    const nav = sections();
    for (const group of settingsNavigation) {
      expect(
        within(nav).getByRole("button", { name: group.label }),
      ).toBeInTheDocument();
      await expandGroup(nav, group.label);
      for (const item of group.items) {
        expect(
          within(nav).getByRole("link", { name: item.label }),
        ).toHaveAttribute("href", `/settings/${item.path}`);
      }
    }
  });

  it("starts with only the active group expanded", () => {
    renderShell({ active: "general" });
    const nav = sections();
    expect(
      within(nav).getByRole("link", { name: "General" }),
    ).toBeInTheDocument();
    expect(
      within(nav).queryByRole("link", { name: "Data retention" }),
    ).not.toBeInTheDocument();
    expect(
      within(nav).getByRole("button", { name: "Organization" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      within(nav).getByRole("button", { name: "Operations" }),
    ).toHaveAttribute("aria-expanded", "false");
  });

  it("collapses and reopens groups on toggle", async () => {
    renderShell({ active: "general" });
    const nav = sections();
    const trigger = within(nav).getByRole("button", { name: "Organization" });
    await userEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(
      within(nav).queryByRole("link", { name: "General" }),
    ).not.toBeInTheDocument();
    await userEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(
      within(nav).getByRole("link", { name: "General" }),
    ).toBeInTheDocument();
  });

  it("expands the newly active group when navigation lands elsewhere", () => {
    const view = renderShell({ active: "general" });
    expect(
      within(sections()).queryByRole("link", { name: "Data retention" }),
    ).not.toBeInTheDocument();
    view.rerender(shellTree({ active: "retention" }));
    expect(
      within(sections()).getByRole("link", { name: "Data retention" }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("marks only the active section as current", async () => {
    renderShell({ active: "presentation-networks" });
    const nav = sections();
    const current = within(nav).getByRole("link", {
      name: "Presentation Networks",
    });
    expect(current).toHaveAttribute("aria-current", "page");
    expect(current).toHaveAttribute("data-active");
    expect(
      within(nav)
        .getAllByRole("link")
        .filter((link) => link.hasAttribute("aria-current")),
    ).toEqual([current]);
    await expandGroup(nav, "Organization");
    const general = within(nav).getByRole("link", { name: "General" });
    expect(general).not.toHaveAttribute("aria-current");
    expect(general).not.toHaveAttribute("data-active");
  });

  it("surfaces a dirty section on its collapsed group until expanded", async () => {
    renderShell({ dirty: ["takeover"] });
    const nav = sections();
    expect(
      within(nav).queryByRole("link", { name: "Takeovers and commands" }),
    ).not.toBeInTheDocument();
    const trigger = within(nav).getByRole("button", { name: /Operations/ });
    expect(within(trigger).getByText("Unsaved")).toBeInTheDocument();
    expect(within(nav).getAllByText("Unsaved")).toHaveLength(1);
    await userEvent.click(trigger);
    expect(
      within(nav).getByRole("link", { name: "Takeovers and commands" }),
    ).toHaveAccessibleDescription("Unsaved");
    expect(within(nav).getAllByText("Unsaved")).toHaveLength(1);
  });

  it("uses translated labels", async () => {
    await i18n.changeLanguage("es");
    renderShell({ dirty: ["branding"] });
    const nav = screen.getByRole("navigation", {
      name: i18n.t("settings:shell.sectionsLabel"),
    });
    const group = i18n.t("settings:nav.groups.organization");
    const label = i18n.t("settings:nav.items.branding");
    const badge = i18n.t("settings:shell.unsavedBadge");
    expect(group).not.toBe("Organization");
    expect(within(nav).getByText(group)).toBeInTheDocument();
    expect(
      within(nav).getByRole("link", { name: label }),
    ).toHaveAccessibleDescription(badge);
  });

  it("navigates to another section", async () => {
    renderShell();
    const nav = sections();
    await expandGroup(nav, "Operations");
    await userEvent.click(
      within(nav).getByRole("link", { name: "Data retention" }),
    );
    expect(screen.getByLabelText("location")).toHaveTextContent(
      "/settings/operations/retention",
    );
  });
});

describe("SettingsShell secondary sidebar", () => {
  it("stays expanded while the shortcut toggles the primary sidebar", async () => {
    renderShell();
    const primary = screen.getByLabelText("primary sidebar");
    expect(primary).toHaveTextContent("expanded");
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(primary).toHaveTextContent("collapsed");
    const nav = sections();
    expect(within(nav).getByRole("link", { name: "General" })).toBeVisible();
    expect(nav.querySelector('[data-slot="sidebar"]')).not.toHaveAttribute(
      "data-state",
    );
  });
});

describe("SettingsIndex", () => {
  it("lists every section the account can see under its localized group", async () => {
    await i18n.changeLanguage("es");
    render(
      <MemoryRouter initialEntries={["/settings"]}>
        <SettingsIndex dirty={new Set(["users"])} />
        <Location />
      </MemoryRouter>,
    );
    const nav = screen.getByRole("navigation", {
      name: i18n.t("settings:shell.sectionsLabel"),
    });
    for (const group of settingsNavigation) {
      expect(
        within(nav).getByRole("heading", {
          name: i18n.t(`settings:${group.labelKey}`),
        }),
      ).toBeInTheDocument();
    }
    expect(within(nav).getAllByRole("link")).toHaveLength(
      settingsNavigation.flatMap((group) => group.items).length,
    );
    expect(
      within(nav).getByRole("link", {
        name: new RegExp(i18n.t("settings:nav.items.users")),
      }),
    ).toHaveTextContent(i18n.t("settings:shell.unsavedBadge"));
    await userEvent.click(
      within(nav).getByRole("link", {
        name: i18n.t("settings:nav.items.retention"),
      }),
    );
    expect(screen.getByLabelText("location")).toHaveTextContent(
      "/settings/operations/retention",
    );
  });

  it("omits groups and sections the account cannot open", () => {
    mockAuthAs("viewer");
    render(
      <MemoryRouter>
        <SettingsIndex dirty={new Set()} />
      </MemoryRouter>,
    );
    expect(
      screen.queryByRole("link", { name: "Users" }),
    ).not.toBeInTheDocument();
  });
});

describe("SettingsShell workspace sections", () => {
  it("gives the Dependency Explorer the full width and a Sheet of sections", async () => {
    renderShell({ active: "dependency-graph" });
    expect(
      screen.getByRole("heading", { level: 1, name: "Dependency Explorer" }),
    ).toBeInTheDocument();
    // No permanent column and no mobile picker.
    expect(
      screen.queryByRole("navigation", { name: "Settings sections" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("combobox", { name: "Settings section" }),
    ).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Settings sections" }));
    const sheet = await screen.findByRole("dialog", {
      name: "Settings sections",
    });
    const nav = within(sheet).getByRole("navigation", {
      name: "Settings sections",
    });
    expect(
      within(nav).getByRole("link", { name: "Dependency Explorer" }),
    ).toHaveAttribute("aria-current", "page");
    await expandGroup(nav, "Operations");
    await user.click(within(nav).getByRole("link", { name: "Data retention" }));
    expect(screen.getByLabelText("location")).toHaveTextContent(
      "/settings/operations/retention",
    );
  });

  it("keeps the standard layout for ordinary sections", () => {
    renderShell({ active: "general" });
    expect(sections()).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Settings sections" }),
    ).not.toBeInTheDocument();
  });
});
