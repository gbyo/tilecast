// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarNavigation } from "./SidebarNavigation.fixture";
import { mockAuthAs } from "../../test/capabilities";
import { SidebarTrigger } from "../ui/sidebar";

const viewport = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/hooks/use-mobile", () => ({
  useIsMobile: () => viewport.mobile,
}));

beforeEach(() => {
  viewport.mobile = false;
  mockAuthAs("owner");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type GrantedCapability =
  "manage" | "submit" | "view_own" | "view_all" | "review" | "approve";

/**
 * The sidebar reaches the Forms plugin through its real HTTP path: the
 * plugin's own visibility query calls GET /api/v1/forms, and the generic
 * shell only renders the contribution. Stubbing fetch keeps the plugin's
 * visibility logic (not a mock of it) under test.
 */
function stubFormsFetch(items: { grantedCapabilities: GrantedCapability[] }[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ data: { items } }),
      }),
    ),
  );
}

function CurrentPath() {
  return <output data-testid="current-path">{useLocation().pathname}</output>;
}

function renderNav(
  pathname = "/",
  collapseMode: "offcanvas" | "icon" = "offcanvas",
) {
  stubFormsFetch([]);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[pathname]}>
        <SidebarNavigation collapseMode={collapseMode}>
          <SidebarTrigger />
          <CurrentPath />
        </SidebarNavigation>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("sidebar navigation and focus", () => {
  it("switches the sidebar wordmark to the standalone mark and back", async () => {
    const user = userEvent.setup();
    const { container } = renderNav("/", "icon");
    const home = container.querySelector('[data-slot="sidebar-header"] a');
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    expect(home).toHaveAccessibleName();
    expect(home?.querySelector("svg")).toHaveAttribute(
      "viewBox",
      "0 0 1157.43 245.25",
    );

    await user.click(trigger);
    const mark = home?.querySelector("svg");
    expect(mark).toHaveAttribute("viewBox", "0 0 257.49 245.25");
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(mark?.querySelectorAll("path")).toHaveLength(3);
    expect(home).toHaveAccessibleName();

    await user.click(trigger);
    expect(home?.querySelector("svg")).toHaveAttribute(
      "viewBox",
      "0 0 1157.43 245.25",
    );
  });

  it("closes the mobile sheet after navigating to a destination", async () => {
    viewport.mobile = true;
    const user = userEvent.setup();
    renderNav();
    await user.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    const sheet = await screen.findByRole("dialog");
    await user.click(screen.getByRole("link", { name: "Fleet" }));
    await waitFor(() =>
      expect(screen.getByTestId("current-path")).toHaveTextContent("/screens"),
    );
    await waitFor(() => expect(sheet).not.toHaveAttribute("data-open"));
  });

  it("removes a collapsed offcanvas sidebar from focus navigation", async () => {
    const user = userEvent.setup();
    renderNav();
    const link = screen.getByRole("link", { name: "Fleet" });
    const container = link.closest('[data-slot="sidebar-container"]');
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    link.focus();
    expect(link).toHaveFocus();
    await user.keyboard("{Control>}b{/Control}");
    expect(container).toHaveAttribute("inert");
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    expect(container).not.toHaveAttribute("inert");
  });
});

describe("static sidebar groups", () => {
  it("keeps every destination visible and category labels noninteractive", () => {
    renderNav();

    for (const destination of [
      "Overview",
      "Fleet",
      "Display Groups",
      "Media",
      "Widgets",
      "Data Sources",
      "Playlists",
      "Layouts",
      "Campaigns",
      "Schedules",
      "Plugins",
      "Activity",
      "Settings",
    ]) {
      expect(screen.getByRole("link", { name: destination })).toBeVisible();
    }
    for (const group of ["Screens", "Content", "Presentations", "Operations"]) {
      expect(screen.getByText(group)).toBeVisible();
      expect(screen.queryByRole("link", { name: group })).toBeNull();
      expect(screen.queryByRole("button", { name: group })).toBeNull();
    }
    expect(
      screen.queryByRole("button", { name: /Toggle .* submenu/ }),
    ).toBeNull();
    expect(document.querySelector('[data-slot="sidebar-menu-sub"]')).toBeNull();
  });

  it("keeps Archive out of the sidebar and does not mark Fleet active there", () => {
    renderNav("/screens/archive");

    expect(screen.queryByRole("link", { name: "Archive" })).toBeNull();
    expect(screen.getByRole("link", { name: "Fleet" })).not.toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("keeps Fleet active for a screen detail deep link", () => {
    renderNav("/screens/player-1");

    expect(screen.getByRole("link", { name: "Fleet" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("pushes secondary links to the bottom of SidebarContent and leaves only NavUser in the footer", () => {
    const { container } = renderNav();
    const content = container.querySelector('[data-slot="sidebar-content"]');
    const footer = container.querySelector('[data-slot="sidebar-footer"]');
    const secondaryGroup = content?.querySelector(".mt-auto");

    expect(content).not.toBeNull();
    expect(secondaryGroup).not.toBeNull();
    expect(secondaryGroup).toContainElement(
      screen.getByRole("link", { name: "Activity" }),
    );
    expect(secondaryGroup).toContainElement(
      screen.getByRole("link", { name: "Settings" }),
    );
    expect(footer).toContainElement(
      screen.getByRole("button", { expanded: false, name: /User/ }),
    );
    expect(footer?.querySelectorAll("a[href]")).toHaveLength(0);
    expect(footer?.className).not.toContain("border-t");
  });

  it("keeps the account avatar and its border circular", () => {
    renderNav();
    const account = screen.getByRole("button", {
      expanded: false,
      name: /User/,
    });
    expect(account.querySelector('[data-slot="avatar"]')).toHaveClass(
      "rounded-full",
      "after:rounded-full",
    );
    expect(account.querySelector('[data-slot="avatar-fallback"]')).toHaveClass(
      "rounded-full",
    );
  });
});

describe("plugin-contributed Approvals entry", () => {
  const summary = (capabilities: GrantedCapability[]) => ({
    id: "form-1",
    name: "Announcements",
    description: "",
    grantedCapabilities: capabilities,
    submissionCounts: {
      draft: 0,
      submitted: 0,
      changesRequested: 0,
      total: 0,
    },
  });

  function renderWithForms(
    forms: { grantedCapabilities: GrantedCapability[] }[],
  ) {
    stubFormsFetch(forms);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/"]}>
          <SidebarNavigation />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it("shows Approvals only when a form grants review", async () => {
    renderWithForms([summary(["review"])]);

    expect(
      await screen.findByRole("link", { name: "Approvals" }),
    ).toHaveAttribute("href", "/approvals");
  });

  it("hides Approvals when nothing grants review, and fails closed on error", async () => {
    const { unmount } = renderWithForms([summary(["submit"])]);
    // A submitter sees no inbox; the entry is the Forms plugin's own
    // visibility decision, not shell logic.
    await screen.findByRole("link", { name: "Settings" });
    expect(screen.queryByRole("link", { name: "Approvals" })).toBeNull();
    unmount();
    cleanup();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Promise.resolve({
          ok: false,
          status: 500,
          json: () => Promise.resolve({}),
        }),
      ),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/"]}>
          <SidebarNavigation />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByRole("link", { name: "Settings" });
    expect(screen.queryByRole("link", { name: "Approvals" })).toBeNull();
  });
});
