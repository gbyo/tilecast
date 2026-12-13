// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { OnboardingPage } from "./OnboardingPage";
import { ResumeOnboarding } from "./ResumeOnboarding";
import {
  beginOnboarding,
  pendingOrganizationTimezone,
  setPendingOrganizationTimezone,
} from "./onboardingHandoff";
import "../i18n";

// Each test has its own Owner, so the new-Owner handoff of one test is
// never read by another.
const user = vi.hoisted(() => ({
  id: "owner-1",
  role: "owner",
  authenticated: true,
}));
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    isLoading: false,
    status: {
      authenticated: user.authenticated,
      user: { id: user.id, role: user.role },
      capabilities: ["screen.read", "screen.pair"],
      csrfToken: "csrf",
    },
  }),
}));

const now = "2026-01-01T00:00:00Z";
let method: "managed" | "container";
let state: "pending" | "active" | "completed" | "dismissed";
let failSave: boolean;
let disconnected: boolean;
// A setup PATCH must leave unrelated settings to the Server.
const UNRELATED_KEY = "organization.name";
const UNRELATED_VALUE = "Lincoln School";
const save = vi.fn();
function LoginProbe() {
  const location = useLocation();
  return <h1>Sign in {location.search}</h1>;
}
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
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  user.id = `owner-${crypto.randomUUID()}`;
  user.role = "owner";
  user.authenticated = true;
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
      if (
        next === "pending" ||
        next === "active" ||
        next === "completed" ||
        next === "dismissed"
      )
        state = next;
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
      else if (url.includes("/system/configuration"))
        data = {
          settings: [
            { key: "TILECAST_PUBLIC_URL", value: "http://localhost:8080" },
          ],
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
  it("uses actual readiness, resumes the saved step and finishes", async () => {
    disconnected = true;
    setup();
    expect(
      await screen.findByText("System management is unavailable right now"),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        3,
        { "onboarding.state": "active" },
        "csrf",
      ),
    );
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByText("The Tilecast Supervisor is not reachable."),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    expect(
      await screen.findByRole("heading", {
        name: "Choose how Tilecast is reached",
      }),
    ).toBeInTheDocument();
    // Without the Supervisor there is no network question to answer.
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByRole("heading", { name: "Add your first screen" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "Choose your player device" }),
    ).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Finish later" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Continue setup" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Add your first screen" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(
      await screen.findByRole("heading", { name: "Choose what to show" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Choose or add a screen first.")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(
      await screen.findByRole("heading", { name: "Check playback" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Finish setup" }));
    expect(
      await screen.findByRole("heading", { name: "Home" }),
    ).toBeInTheDocument();
    expect(save).toHaveBeenCalledWith(
      3,
      { "onboarding.state": "completed" },
      "csrf",
    );
    expect(sessionStorage.getItem("tilecast.onboarding.step")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Continue setup" }),
    ).not.toBeInTheDocument();
  });
  it("keeps the named step through sign-in", async () => {
    user.authenticated = false;
    setup("/welcome?step=network");
    expect(
      await screen.findByRole("heading", {
        name: `Sign in ?returnTo=${encodeURIComponent("/welcome?step=network")}`,
      }),
    ).toBeVisible();
  });

  it("opens a named step from a link", async () => {
    state = "active";
    setup("/welcome?step=content");
    expect(
      await screen.findByRole("heading", { name: "Choose what to show" }),
    ).toBeInTheDocument();
  });
  it("stays on the playback step when the persistent write fails", async () => {
    state = "active";
    sessionStorage.setItem("tilecast.onboarding.step", "playback");
    failSave = true;
    setup();
    await userEvent.click(
      await screen.findByRole("button", { name: "Finish setup" }),
    );
    expect(
      await screen.findByText("The setup progress could not be saved."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Check playback" }),
    ).toBeInTheDocument();
    expect(sessionStorage.getItem("tilecast.onboarding.step")).toBe("playback");
    expect(save).toHaveBeenCalledTimes(1);
    failSave = false;
    await userEvent.click(screen.getByRole("button", { name: "Finish setup" }));
    expect(
      await screen.findByRole("heading", { name: "Home" }),
    ).toBeInTheDocument();
  });
  it("redirects non-owners without fetching installation data", async () => {
    user.role = "admin";
    setup();
    await screen.findByRole("heading", { name: "Home" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not invite an existing Container installation, but opens when asked", async () => {
    method = "container";
    const view = setup("/");
    expect(
      await screen.findByRole("heading", { name: "Home" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(api.settings).toHaveBeenCalled());
    expect(
      screen.queryByRole("button", { name: "Continue setup" }),
    ).not.toBeInTheDocument();
    view.unmount();
    setup("/welcome");
    expect(
      await screen.findByRole("heading", {
        name: "Check that Tilecast is ready",
      }),
    ).toBeInTheDocument();
  });
  it("invites the Owner on another address once setup is active", async () => {
    method = "container";
    state = "active";
    setup("/");
    expect(
      await screen.findByRole("button", { name: "Continue setup" }),
    ).toBeVisible();
  });
  it("offers new Container Owners the shared steps without Supervisor operations", async () => {
    method = "container";
    beginOnboarding(user.id);
    setup("/");
    await userEvent.click(
      await screen.findByRole("button", { name: "Continue setup" }),
    );
    expect(await screen.findByText("Database")).toBeVisible();
    expect(screen.queryByText("Tilecast Supervisor")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByText(/This address works only on the server/),
    ).toBeVisible();
    expect(
      screen.queryByRole("radio", { name: /Also away from this site/ }),
    ).toBeNull();
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([url]) =>
          (url instanceof Request ? url.url : url.toString()).includes(
            "/managed/",
          ),
        ),
    ).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("radio", { name: /Windows/ })).toBeVisible();
  });

  it("persists dismissal through organization settings", async () => {
    setup("/");
    await userEvent.click(
      await screen.findByRole("button", { name: "Dismiss" }),
    );
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        3,
        { "onboarding.state": "dismissed" },
        "csrf",
      ),
    );
    expect(
      screen.queryByRole("button", { name: "Continue setup" }),
    ).not.toBeInTheDocument();
  });
  it("consumes the setup timezone only after saving", async () => {
    state = "active";
    setPendingOrganizationTimezone("America/New_York");
    failSave = true;
    const view = setup();
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        3,
        {
          "organization.timezone": "America/New_York",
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
