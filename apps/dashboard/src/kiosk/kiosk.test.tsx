// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { request } from "../api/client";
import { useStudioSession } from "../plugin-host/session";
import { renderPluginRoute } from "../plugin-host/testing";
import { builtinCapabilities } from "@/test/capabilities";
import type { KioskOverview, KioskView } from "./api";
import { KioskEnrollPage } from "./KioskEnrollPage";
import { KioskShell } from "./KioskShell";
import { KiosksPage } from "./KiosksPage";

vi.mock("@/auth/AuthProvider", () => ({
  useAuth: () => ({
    status: {
      authenticated: true,
      csrfToken: "csrf",
      user: { id: "owner", role: "owner" },
      capabilities: builtinCapabilities("owner"),
    },
  }),
}));

function CounterKeypad() {
  const session = useStudioSession();
  const value = useQuery({
    queryKey: ["counter-value"],
    queryFn: () => request<{ value: number }>("/counter/value"),
  });
  return (
    <p>
      {session.kiosk?.name}: {value.data?.value ?? "…"}
    </p>
  );
}

vi.mock("../plugin-host/discovery", () => ({
  studioPlugins: () => [
    {
      id: "sample_counter",
      manifest: { api: { basePaths: ["/counter"] } },
      definition: {
        id: "sample_counter",
        standaloneRoutes: [
          {
            path: "/sample-counter/keypad",
            gate: "none",
            topLevel: true,
            kiosk: true,
            children: [{ index: true, element: <CounterKeypad /> }],
          },
        ],
      },
    },
  ],
  studioPluginById: () => undefined,
}));

const overview: KioskOverview = {
  enrollUrl: "https://signs.example.org/kiosk/enroll",
  pages: [
    {
      pluginId: "sample_counter",
      pluginName: "Sample Counter",
      id: "keypad",
      title: "Counter keypad",
      route: "/sample-counter/keypad",
      capabilities: [
        {
          name: "advance",
          key: "plugin.sample_counter.advance",
          title: "Advance the counter",
          description: "Call the next number.",
        },
        {
          name: "reset",
          key: "plugin.sample_counter.reset",
          title: "Reset the counter",
          description: "Start again from one.",
          requires: ["advance"],
        },
      ],
    },
  ],
  kiosks: [
    {
      id: "k1",
      name: "Front desk",
      pluginId: "sample_counter",
      pluginName: "Sample Counter",
      pageId: "keypad",
      pageTitle: "Counter keypad",
      capabilities: ["advance"],
      createdAt: "2026-12-01T10:00:00Z",
      expiresAt: "2027-12-01T10:00:00Z",
      lastUsedAt: "2026-12-04T09:00:00Z",
      status: "active",
    },
  ],
};

const view: KioskView = {
  id: "k1",
  name: "Front desk",
  pluginId: "sample_counter",
  pageId: "keypad",
  route: "/sample-counter/keypad",
  capabilities: ["plugin.sample_counter.advance"],
  csrfToken: "kiosk-csrf",
  expiresAt: "2027-12-01T10:00:00Z",
};

type Sent = { method: string; path: string; body?: string; csrf?: string };

function stub(answer: (method: string, path: string) => Response) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const path =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const method = init?.method ?? "GET";
      sent.push({
        method,
        path,
        body: init?.body as string | undefined,
        csrf: (init?.headers as Record<string, string> | undefined)?.[
          "X-CSRF-Token"
        ],
      });
      return Promise.resolve(answer(method, path));
    }),
  );
  return sent;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(status < 400 ? { data } : data), { status });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("kiosks page", () => {
  it("lists kiosks with their status in words", async () => {
    stub(() => json(overview));
    renderPluginRoute(<KiosksPage />, { path: "/plugins/kiosks" });
    expect(await screen.findByText("Front desk")).toBeVisible();
    expect(screen.getByText("Active")).toBeVisible();
    expect(screen.getByText(/Sample Counter · Counter keypad/)).toBeVisible();
  });

  it("creates a kiosk with the capabilities a capability needs and shows its code once", async () => {
    const sent = stub((method) =>
      method === "POST"
        ? json(
            {
              kiosk: { ...overview.kiosks[0], name: "Lobby" },
              code: "ABCDEFGH",
              expiresAt: "2026-12-04T10:10:00Z",
            },
            201,
          )
        : json(overview),
    );
    const user = userEvent.setup();
    renderPluginRoute(<KiosksPage />, { path: "/plugins/kiosks" });
    await user.click(await screen.findByRole("button", { name: "Add kiosk" }));
    await user.type(screen.getByLabelText("Name"), "Lobby");
    // Unchecking advance also unchecks reset, which needs it.
    await user.click(
      screen.getByRole("checkbox", { name: "Advance the counter" }),
    );
    expect(
      screen.getByRole("checkbox", { name: "Reset the counter" }),
    ).not.toBeChecked();
    // Checking reset brings advance back.
    await user.click(
      screen.getByRole("checkbox", { name: "Reset the counter" }),
    );
    expect(
      screen.getByRole("checkbox", { name: "Advance the counter" }),
    ).toBeChecked();
    await user.click(
      screen.getByRole("button", { name: "Create and show code" }),
    );
    const status = await screen.findByRole("status");
    expect(within(status).getByText("ABCD-EFGH")).toBeVisible();
    expect(
      within(status).getByRole("textbox", { name: "Enrollment address" }),
    ).toHaveValue("https://signs.example.org/kiosk/enroll");
    const create = sent.find((request) => request.method === "POST");
    expect(create?.path).toBe("/api/v1/kiosks");
    expect(create?.csrf).toBe("csrf");
    expect(JSON.parse(create!.body!)).toEqual({
      name: "Lobby",
      pluginId: "sample_counter",
      pageId: "keypad",
      capabilities: ["reset", "advance"],
      expiresInDays: 365,
    });
  });

  it("revokes a kiosk only after confirmation", async () => {
    const sent = stub((method) =>
      method === "DELETE"
        ? json({ ...overview.kiosks[0], status: "revoked" })
        : json(overview),
    );
    const user = userEvent.setup();
    renderPluginRoute(<KiosksPage />, { path: "/plugins/kiosks" });
    await user.click(await screen.findByRole("button", { name: "Revoke" }));
    expect(sent.some((request) => request.method === "DELETE")).toBe(false);
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Revoke" }));
    await waitFor(() =>
      expect(sent).toContainEqual(
        expect.objectContaining({
          method: "DELETE",
          path: "/api/v1/kiosks/k1",
        }),
      ),
    );
  });
});

describe("kiosk device", () => {
  it("enrolls with a code and opens the kiosk page", async () => {
    const sent = stub((method, path) =>
      path === "/api/v1/kiosk/session"
        ? json({ error: { code: "kiosk_not_enrolled", message: "No." } }, 401)
        : method === "POST"
          ? json(view)
          : json({ value: 7 }),
    );
    const user = userEvent.setup();
    renderPluginRoute(<KioskEnrollPage />, {
      path: "/kiosk/enroll",
      patterns: ["/kiosk/enroll"],
    });
    await user.type(
      await screen.findByLabelText("Enrollment code"),
      "abcd-efgh",
    );
    await user.click(screen.getByRole("button", { name: "Set up kiosk" }));
    await waitFor(() =>
      expect(sent).toContainEqual(
        expect.objectContaining({
          method: "POST",
          path: "/api/v1/kiosk/enroll",
          body: JSON.stringify({ code: "abcd-efgh" }),
        }),
      ),
    );
  });

  it("shows the plugin page with a kiosk session and sends its requests to the kiosk routes", async () => {
    const sent = stub((_method, path) =>
      path === "/api/v1/kiosk/session" ? json(view) : json({ value: 7 }),
    );
    renderPluginRoute(<KioskShell />, {
      path: "/kiosk",
      patterns: ["/kiosk/*"],
    });
    expect(await screen.findByText("Front desk: 7")).toBeVisible();
    expect(sent.map((request) => request.path)).toContain(
      "/api/v1/kiosk/counter/value",
    );
    expect(sent.map((request) => request.path)).not.toContain(
      "/api/v1/counter/value",
    );
  });

  it("stays on enrollment after a previously successful session is revoked", async () => {
    let revoked = false;
    stub((_method, path) =>
      path === "/api/v1/kiosk/session"
        ? revoked
          ? json({ error: { code: "kiosk_not_enrolled", message: "No." } }, 401)
          : json(view)
        : json({ value: 7 }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [
        { path: "/kiosk/enroll", element: <KioskEnrollPage /> },
        { path: "/kiosk/*", element: <KioskShell /> },
      ],
      { initialEntries: ["/kiosk"] },
    );
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Front desk: 7")).toBeVisible();
    revoked = true;
    await client.invalidateQueries({ queryKey: ["kiosk-session"] });
    expect(await screen.findByLabelText("Enrollment code")).toBeVisible();
    expect(router.state.location.pathname).toBe("/kiosk/enroll");
  });

  it("goes back to enrollment when the kiosk is no longer enrolled", async () => {
    stub(() =>
      json({ error: { code: "kiosk_not_enrolled", message: "No." } }, 401),
    );
    const router = createMemoryRouter(
      [
        { path: "/kiosk/enroll", element: <p>Enrollment</p> },
        { path: "/kiosk/*", element: <KioskShell /> },
      ],
      { initialEntries: ["/kiosk"] },
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Enrollment")).toBeVisible();
  });
});
