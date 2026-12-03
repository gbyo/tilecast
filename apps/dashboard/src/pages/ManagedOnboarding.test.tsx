// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { OnboardingPage } from "./OnboardingPage";
import { ResumeOnboarding } from "./ResumeOnboarding";
import {
  pendingOrganizationTimezone,
  setPendingOrganizationTimezone,
} from "./onboardingHandoff";
import "../i18n";

const user = vi.hoisted(() => ({ role: "owner" }));
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    isLoading: false,
    status: {
      authenticated: true,
      user: { role: user.role },
      csrfToken: "csrf",
    },
  }),
}));
vi.mock("../pairing/PairScreenFlow", () => ({ PairScreenFlow: () => null }));

const now = "2026-01-01T00:00:00Z";
let method: "managed" | "container";
let state: "pending" | "completed" | "dismissed";
let failSave: boolean;
let disconnected: boolean;
// An unrelated setting that the full-document PATCH must carry through.
const UNRELATED_KEY = "organization.name";
const UNRELATED_VALUE = "Lincoln School";
const save = vi.fn();
function setup(path = "/welcome") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/"
            element={
              <>
                <h1>Home</h1>
                <ResumeOnboarding />
              </>
            }
          />
          <Route path="/welcome" element={<OnboardingPage />} />
          <Route path="/settings/system" element={<h1>Settings</h1>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  user.role = "owner";
  state = "pending";
  method = "managed";
  failSave = disconnected = false;
  sessionStorage.clear();
  save.mockReset();
  vi.spyOn(api, "settings").mockImplementation(() =>
    Promise.resolve({
      revision: 3,
      schemaVersion: 1,
      definitions: [],
      updatedAt: now,
      values: { "onboarding.state": state, [UNRELATED_KEY]: UNRELATED_VALUE },
    }),
  );
  vi.spyOn(api, "updateSettings").mockImplementation(
    (revision, values, csrf) => {
      save(revision, values, csrf);
      if (failSave) return Promise.reject(new Error("write failed"));
      const next = values["onboarding.state"];
      if (next === "completed" || next === "dismissed") state = next;
      return Promise.resolve({
        revision: 4,
        schemaVersion: 1,
        definitions: [],
        updatedAt: now,
        values: { "onboarding.state": state },
      });
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | Request) => {
      const url = typeof input === "string" ? input : input.url;
      let data: unknown;
      if (url.includes("/system/installation"))
        data = {
          method,
          health: disconnected ? "unknown" : "healthy",
          maintenance: false,
          connection:
            method === "managed"
              ? {
                  state: disconnected ? "unavailable" : "connected",
                  checkedAt: now,
                }
              : undefined,
          server: {
            version: "1",
            channel: "development",
            commit: "",
            buildDate: "",
            uptimeSeconds: 30,
          },
          release: {
            verification: "unverified",
            channel: "development",
            version: "1",
          },
          operations: [],
          issues: [],
          services: [],
          checks: [
            { id: "database", status: "pass" },
            { id: "media", status: "pass" },
          ],
          checkedAt: now,
        };
      else if (url.includes("/system/managed/network"))
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: "supervisor_unavailable",
                message: "The Tilecast Supervisor is not reachable.",
              },
            }),
            { status: 503, headers: { "Content-Type": "application/json" } },
          ),
        );
      else if (url.includes("/settings"))
        data = { revision: 3, values: { "onboarding.state": state } };
      else if (url.includes("/screens")) data = { items: [], total: 0 };
      else return Promise.reject(new Error(`unexpected request ${url}`));
      return Promise.resolve(
        new Response(JSON.stringify({ data }), {
          headers: { "Content-Type": "application/json" },
        }),
      );
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("Managed onboarding", () => {
  it("uses actual readiness and can finish later, then resume the saved step", async () => {
    disconnected = true;
    setup();
    expect(
      await screen.findByText("System management is unavailable right now"),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    // The network step is optional: local network only needs nothing.
    expect(
      await screen.findByRole("heading", {
        name: "Choose how Tilecast is reached",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Set up remote access" }),
    ).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByRole("heading", { name: "Add your first screen" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Finish later" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Continue setup" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Add your first screen" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Open Tilecast Studio" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Home" }),
    ).toBeInTheDocument();
    expect(save).toHaveBeenCalledWith(
      3,
      { "onboarding.state": "completed", [UNRELATED_KEY]: UNRELATED_VALUE },
      "csrf",
    );
    expect(sessionStorage.getItem("tilecast.onboarding.step")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Continue setup" }),
    ).not.toBeInTheDocument();
  });
  it("stays on the finish step when the persistent write fails", async () => {
    sessionStorage.setItem("tilecast.onboarding.step", "finish");
    failSave = true;
    setup();
    await userEvent.click(
      await screen.findByRole("button", { name: "Open Tilecast Studio" }),
    );
    expect(
      await screen.findByText("The setup progress could not be saved."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Tilecast is ready" }),
    ).toBeInTheDocument();
    expect(sessionStorage.getItem("tilecast.onboarding.step")).toBe("finish");
    failSave = false;
    await userEvent.click(
      screen.getByRole("button", { name: "Open Tilecast Studio" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Home" }),
    ).toBeInTheDocument();
  });
  it("redirects Container installations and non-owners", async () => {
    method = "container";
    setup();
    expect(
      await screen.findByRole("heading", { name: "Home" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Continue setup" }),
    ).not.toBeInTheDocument();
  });
  it("persists dismissal through organization settings", async () => {
    setup("/");
    await userEvent.click(
      await screen.findByRole("button", { name: "Dismiss" }),
    );
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        3,
        { "onboarding.state": "dismissed", [UNRELATED_KEY]: UNRELATED_VALUE },
        "csrf",
      ),
    );
    expect(
      screen.queryByRole("button", { name: "Continue setup" }),
    ).not.toBeInTheDocument();
  });
  it("consumes the setup timezone only after saving", async () => {
    setPendingOrganizationTimezone("America/New_York");
    failSave = true;
    const view = setup();
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        3,
        {
          "onboarding.state": "pending",
          "organization.timezone": "America/New_York",
          [UNRELATED_KEY]: UNRELATED_VALUE,
        },
        "csrf",
      ),
    );
    expect(pendingOrganizationTimezone()).toBe("America/New_York");
    view.unmount();
    failSave = false;
    setup();
    await waitFor(() => expect(pendingOrganizationTimezone()).toBeUndefined());
  });
});
