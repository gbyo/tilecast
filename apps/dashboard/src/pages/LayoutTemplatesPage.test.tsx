// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { LayoutSummary } from "../api/types";
import { layoutTemplates } from "../layout-templates";
import { createFromTemplate } from "../layout-templates/create";
import { builtinCapabilities } from "../test/capabilities";
import { toast } from "../components/ui/toast";
import { LayoutTemplatesPage } from "./LayoutTemplatesPage";

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: {
      csrfToken: "csrf",
      user: { role: "contributor" },
      capabilities: builtinCapabilities("contributor"),
    },
  }),
}));
vi.mock("../api/client", () => ({
  api: {
    layoutTemplates: vi.fn(),
    duplicateLayout: vi.fn(),
    updateLayout: vi.fn(),
    deleteLayout: vi.fn(),
  },
}));
vi.mock("../api/fonts", () => ({
  listFonts: vi.fn(() => Promise.resolve([])),
}));
vi.mock("../components/ui/toast", () => ({ toast: { add: vi.fn() } }));
vi.mock("../layout-templates/create", () => ({ createFromTemplate: vi.fn() }));

const saved: LayoutSummary = {
  id: "template-1",
  name: "Staff room",
  description: "",
  orientation: "landscape",
  canvasWidth: 1920,
  canvasHeight: 1080,
  isTemplate: true,
  draftRevision: 1,
  hasUnpublishedChanges: true,
  createdAt: "2026-12-01T12:00:00Z",
  updatedAt: "2026-12-01T12:00:00Z",
};

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(any-hover: hover) and (any-pointer: fine)",
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.mocked(api.layoutTemplates).mockResolvedValue({
    items: [saved],
    total: 1,
    page: 1,
    pageSize: 100,
  });
  vi.mocked(createFromTemplate).mockResolvedValue({
    layout: { id: "new-layout" } as never,
    missingFonts: [],
    missingPhotos: 0,
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function renderPage(path = "/layouts/templates") {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/layouts/templates" element={<LayoutTemplatesPage />} />
          <Route path="/layouts/:id" element={<p>Editor opened</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const use = (name: string) =>
  screen.findByRole("button", { name: `Use the template ${name}` });

describe("the template library", () => {
  it("lists saved templates before the built-in ones", async () => {
    renderPage();
    await use("Staff room");
    expect(
      screen.getAllByRole("region").map((region) => region.ariaLabel),
    ).toEqual([
      "Your templates",
      "Welcome",
      "Menus and prices",
      "Events",
      "Notices",
      "People and thanks",
      "Promotions and jobs",
      "Hours and information",
    ]);
    expect(screen.getAllByRole("article")).toHaveLength(
      layoutTemplates.length + 1,
    );
  });

  it("finds a design by the text that it shows", async () => {
    renderPage("/layouts/templates?search=cheeseburger");
    expect((await screen.findAllByRole("article")).length).toBeLessThan(
      layoutTemplates.length,
    );
  });

  it("shows only designs that have the chosen orientation", async () => {
    renderPage("/layouts/templates?orientation=portrait");
    expect(await screen.findAllByRole("article")).toHaveLength(
      layoutTemplates.filter((design) => design.portrait).length,
    );
  });

  it("creates a Layout and opens it", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await use("Local berries"));
    const dialog = await screen.findByRole("dialog", { name: "Local berries" });
    expect(
      await within(dialog).findByText(
        "Adds these Google Fonts to your font library: Figtree and Playfair Display.",
      ),
    ).toBeInTheDocument();
    const name = within(dialog).getByRole("textbox", { name: "Layout name" });
    await user.clear(name);
    await user.type(name, "Market stand");
    await user.click(
      within(dialog).getByRole("button", { name: "Create layout" }),
    );
    expect(await screen.findByText("Editor opened")).toBeInTheDocument();
    expect(createFromTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Market stand",
        orientation: "landscape",
        canUpload: true,
      }),
    );
  });

  it("keeps the Layout ID when the person tries again", async () => {
    const user = userEvent.setup();
    vi.mocked(createFromTemplate).mockRejectedValueOnce(new Error("offline"));
    renderPage();
    await user.click(await use("Local berries"));
    const create = await screen.findByRole("button", { name: "Create layout" });
    await user.click(create);
    expect(
      await screen.findByText("The Layout could not be created."),
    ).toBeInTheDocument();
    await user.click(create);
    await screen.findByText("Editor opened");
    const [first, second] = vi.mocked(createFromTemplate).mock.calls;
    expect(second![0].layoutId).toBe(first![0].layoutId);
  });

  it("says which fonts are missing when the catalog has no answer", async () => {
    const user = userEvent.setup();
    vi.mocked(createFromTemplate).mockResolvedValue({
      layout: { id: "new-layout" } as never,
      missingFonts: ["Figtree"],
      missingPhotos: 0,
    });
    renderPage();
    await user.click(await use("Local berries"));
    await user.click(
      await screen.findByRole("button", { name: "Create layout" }),
    );
    await screen.findByText("Editor opened");
    expect(vi.mocked(toast.add)).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        description:
          "This font is not in your font library, so the text uses Inter: Figtree.",
      }),
    );
  });

  it("copies a saved template to a normal Layout", async () => {
    const user = userEvent.setup();
    vi.mocked(api.duplicateLayout).mockResolvedValue({
      id: "new-layout",
    } as never);
    renderPage();
    await user.click(await use("Staff room"));
    await user.click(
      await screen.findByRole("button", { name: "Create layout" }),
    );
    expect(await screen.findByText("Editor opened")).toBeInTheDocument();
    expect(api.duplicateLayout).toHaveBeenCalledWith("template-1", "csrf", {
      name: "Staff room",
      template: false,
    });
  });
});
