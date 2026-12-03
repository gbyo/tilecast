// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type {
  InstallationStatus,
  ManagedJob,
} from "../../api/domains/installation";
import { installationKeys, rememberWatchedJob } from "../../data/installation";
import { SystemOverview } from "./SystemOverview";
import { SystemEmail } from "./SystemEmail";
import { WatchedJob } from "./MaintenanceJob";
import { SystemDiagnostics } from "./SystemDiagnostics";
import { TuningControls } from "./TuningControls";
import "../../i18n";

const auth = vi.hoisted(() => ({ role: "owner" }));
vi.mock("../../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: {
      authenticated: true,
      user: { role: auth.role },
      csrfToken: "csrf",
    },
  }),
}));
vi.mock("../SettingsOperations", () => ({ SystemPanel: () => null }));
vi.mock("../../mosaic/MosaicPanel", () => ({ MosaicPanel: () => null }));

const now = "2026-01-01T00:00:00Z";
const connected: InstallationStatus = {
  method: "managed",
  health: "healthy",
  maintenance: false,
  server: {
    version: "1.0.0",
    channel: "development",
    commit: "",
    buildDate: "",
    uptimeSeconds: 50,
  },
  release: {
    verification: "unverified",
    channel: "development",
    version: "1.0.0",
  },
  connection: { state: "connected", checkedAt: now },
  operations: [
    "email-settings",
    "tuning-settings",
    "jobs",
    "repair",
    "restart",
    "diagnostics",
    "logs",
  ],
  issues: [],
  services: [],
  checks: [
    { id: "database", status: "pass" },
    { id: "media", status: "pass" },
  ],
  checkedAt: now,
};
const email = {
  revision: 7,
  email: {
    host: "smtp.example.org",
    port: 587,
    username: "mailer",
    tls: "starttls" as const,
    passwordSet: true,
    allowInsecure: false,
    allowPlaintextAuth: false,
  },
};
const tuning = {
  revision: 7,
  settings: {
    mediaWorkers: 2,
    maxUploadBytes: 10 * 1024 ** 3,
    mediaReservedBytes: 1024 ** 3,
    updateRetentionDays: 90,
    videoMaxWidth: 1920,
    videoMaxHeight: 1080,
    videoMaxFrameRate: 60,
    logLevel: "info",
    fontCatalog: "enabled",
    maxSchedules: 1000,
    maxScheduleTargets: 250,
    prefetchDays: 14,
  },
};
const running: ManagedJob = {
  id: "job-1",
  kind: "email-settings",
  status: "running",
  phase: "apply",
  progress: 20,
  requester: "studio",
  createdAt: now,
};
const response = (data: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(status < 400 ? { data } : data), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
let installation: InstallationStatus;
let emailView: unknown;
let notifications: unknown;
let job: ManagedJob;
let emailError: boolean;
let testError: boolean;
let jobError: number | undefined;
let installationError: boolean;
let tuningView: typeof tuning;
let tuningError: boolean;
let requests: {
  path: string;
  method: string;
  body?: unknown;
  csrf?: string | null;
}[];
function setup(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}
beforeEach(() => {
  auth.role = "owner";
  installation = connected;
  tuningView = tuning;
  tuningError = false;
  emailView = email;
  notifications = { emailConfigured: true };
  job = running;
  emailError = testError = installationError = false;
  jobError = undefined;
  requests = [];
  sessionStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      const path = new URL(url, "http://localhost").pathname;
      const method =
        init?.method ?? (typeof input === "string" ? "GET" : input.method);
      const headers = new Headers(
        init?.headers ??
          (typeof input === "string" ? undefined : input.headers),
      );
      if (init?.body != null && typeof init.body !== "string")
        return Promise.reject(new Error("expected a JSON request body"));
      const body =
        typeof init?.body === "string" && init.body.length > 0
          ? (JSON.parse(init.body) as unknown)
          : undefined;
      requests.push({ path, method, body, csrf: headers.get("X-CSRF-Token") });
      if (path.endsWith("/system/installation"))
        return installationError
          ? response({ error: { code: "forbidden", message: "Denied" } }, 403)
          : response(installation);
      if (path.endsWith("/system/storage"))
        return response({
          filesystems: [],
          categories: [],
          measuredAt: now,
          reservedBytes: 0,
          low: false,
        });
      if (path.endsWith("/system/configuration"))
        return response({
          method: installation.method,
          settings: [
            {
              key: "TILECAST_SMTP_HOST",
              section: "email",
              owner: "external",
              secret: false,
              configured: true,
              matchesDefault: false,
              restartRequired: true,
              value: "external.example.org",
            },
            {
              key: "TILECAST_MEDIA_WORKERS",
              section: "performance",
              owner: "external",
              secret: false,
              configured: true,
              matchesDefault: false,
              restartRequired: true,
              value: "2",
            },
          ],
        });
      if (path.endsWith("/notifications/status"))
        return response(notifications);
      if (path.endsWith("/notifications/test"))
        return testError
          ? response(
              { error: { code: "smtp_error", message: "Mail rejected" } },
              400,
            )
          : response({ sentTo: "owner@example.org" });
      if (path.endsWith("/managed/email"))
        return emailError
          ? response({ error: { code: "forbidden", message: "Denied" } }, 403)
          : response(method === "PUT" ? job : emailView);
      if (path.endsWith("/managed/tuning"))
        return tuningError
          ? response(
              { error: { code: "unavailable", message: "Unavailable" } },
              503,
            )
          : response(method === "PUT" ? job : tuningView);
      if (path.endsWith("/managed/jobs")) return response({ items: [] });
      if (path.includes("/managed/jobs/"))
        return jobError
          ? response(
              {
                error: {
                  code: jobError === 404 ? "not_found" : "unavailable",
                  message: "Job unavailable",
                },
              },
              jobError,
            )
          : response(job);
      if (path.endsWith("/managed/restart") || path.endsWith("/managed/repair"))
        return response(job);
      return Promise.reject(new Error(`unexpected request ${method} ${path}`));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("System installation", () => {
  it("reports Container without claiming a lost Supervisor", async () => {
    installation = {
      ...connected,
      method: "container",
      connection: undefined,
      operations: [],
      release: { ...connected.release, verification: "not_applicable" },
    };
    setup(<SystemOverview />);
    expect(await screen.findByText("Tilecast Container")).toBeInTheDocument();
    expect(
      screen.queryByText("System management is unavailable right now"),
    ).not.toBeInTheDocument();
  });
  it.each([
    ["unavailable", "System management is unavailable right now"],
    ["incompatible", "The Supervisor needs an update"],
  ] as const)("keeps Managed identity when %s", async (state, title) => {
    installation = {
      ...connected,
      health: "unknown",
      connection: { state, checkedAt: now },
      operations: [],
    };
    setup(<SystemOverview />);
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByText("Tilecast Managed")).toBeInTheDocument();
    expect(screen.queryByText("Tilecast Container")).not.toBeInTheDocument();
  });
  it("shows request errors instead of permanent loading", async () => {
    installationError = true;
    setup(<SystemOverview />);
    expect(
      await screen.findByText("System information is not available"),
    ).toBeInTheDocument();
  });
});

describe("System tuning", () => {
  it("applies media and scheduling edits together", async () => {
    job = { ...running, kind: "tuning-settings" };
    setup(<TuningControls section="performance" />);
    const workers = await screen.findByLabelText("Media workers");
    const schedules = screen.getByLabelText("Maximum schedules");
    await userEvent.clear(workers);
    await userEvent.type(workers, "4");
    await userEvent.clear(schedules);
    await userEvent.type(schedules, "1500");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply and restart" }),
    );
    await waitFor(() =>
      expect(requests.find((r) => r.method === "PUT")?.body).toEqual({
        revision: 7,
        settings: { ...tuning.settings, mediaWorkers: 4, maxSchedules: 1500 },
      }),
    );
  });

  it("keeps drafts during a disconnect and a failed refresh", async () => {
    const { client } = setup(<TuningControls section="performance" />);
    const workers = await screen.findByLabelText("Media workers");
    await userEvent.clear(workers);
    await userEvent.type(workers, "4");
    installation = {
      ...connected,
      connection: { ...connected.connection!, state: "unavailable" },
      operations: [],
    };
    await act(async () => {
      await client.invalidateQueries({ queryKey: installationKeys.status });
    });
    await waitFor(() => expect(workers).toBeDisabled());
    expect(workers).toHaveValue(4);
    installation = connected;
    tuningError = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: installationKeys.status });
    });
    await act(async () => {
      await client.invalidateQueries({ queryKey: installationKeys.tuning });
    });
    await waitFor(() => expect(workers).toBeDisabled());
    expect(workers).toHaveValue(4);
    tuningError = false;
    await act(async () => {
      await client.invalidateQueries({ queryKey: installationKeys.tuning });
    });
    await waitFor(() => expect(workers).toBeEnabled());
    expect(workers).toHaveValue(4);
  });

  it("requires explicit conflict resolution and rebases only edited fields", async () => {
    job = { ...running, kind: "tuning-settings" };
    const { client } = setup(<TuningControls section="performance" />);
    const workers = await screen.findByLabelText("Media workers");
    await userEvent.clear(workers);
    await userEvent.type(workers, "4");
    tuningView = {
      revision: 8,
      settings: {
        ...tuning.settings,
        maxSchedules: 2000,
        maxUploadBytes: 5 * 1024 ** 3,
      },
    };
    await act(async () => {
      await client.invalidateQueries({ queryKey: installationKeys.tuning });
    });
    expect(workers).toHaveValue(4);
    await screen.findByRole("button", { name: "Keep my edits" });
    expect(
      screen.getByRole("button", { name: "Apply and restart" }),
    ).toBeDisabled();
    await userEvent.click(
      screen.getByRole("button", { name: "Keep my edits" }),
    );
    expect(workers).toHaveValue(4);
    expect(screen.getByLabelText("Maximum schedules")).toHaveValue(2000);
    await userEvent.click(
      screen.getByRole("button", { name: "Apply and restart" }),
    );
    await waitFor(() =>
      expect(requests.find((r) => r.method === "PUT")?.body).toEqual({
        revision: 8,
        settings: { ...tuningView.settings, mediaWorkers: 4 },
      }),
    );
  });

  it("retains an unchanged legacy worker count when editing scheduling", async () => {
    tuningView = {
      ...tuning,
      settings: { ...tuning.settings, mediaWorkers: 64 },
    };
    job = { ...running, kind: "tuning-settings" };
    setup(<TuningControls section="performance" />);
    const schedules = await screen.findByLabelText("Maximum schedules");
    expect(screen.getByLabelText("Media workers")).toHaveValue(64);
    await userEvent.clear(schedules);
    await userEvent.type(schedules, "1500");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply and restart" }),
    );
    await waitFor(() =>
      expect(requests.find((r) => r.method === "PUT")?.body).toEqual({
        revision: 7,
        settings: { ...tuningView.settings, maxSchedules: 1500 },
      }),
    );
  });
  it("validates limits and submits only the new worker count alongside the revisioned settings", async () => {
    job = { ...running, kind: "tuning-settings" };
    setup(<TuningControls section="performance" />);
    const workers = await screen.findByLabelText("Media workers");
    expect(workers).toHaveValue(2);
    await userEvent.clear(workers);
    await userEvent.type(workers, "33");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply and restart" }),
    );
    expect(
      await screen.findByText(
        "Enter a value from 1 to 32 within the supported precision.",
      ),
    ).toBeInTheDocument();
    expect(requests.some((r) => r.method === "PUT")).toBe(false);
    await userEvent.clear(workers);
    await userEvent.type(workers, "4");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply and restart" }),
    );
    await waitFor(() =>
      expect(requests.find((r) => r.method === "PUT")).toMatchObject({
        csrf: "csrf",
        body: {
          revision: 7,
          settings: { ...tuning.settings, mediaWorkers: 4 },
        },
      }),
    );
    expect(await screen.findByText("In progress")).toBeInTheDocument();
  });

  it("displays storage in MiB, preserves exact byte units and discards a draft", async () => {
    job = { ...running, kind: "tuning-settings" };
    setup(<TuningControls section="storage" />);
    const upload = await screen.findByLabelText("Maximum upload size (MiB)");
    expect(upload).toHaveValue(10240);
    await userEvent.clear(upload);
    await userEvent.type(upload, "5120");
    await userEvent.click(
      screen.getByRole("button", { name: "Discard changes" }),
    );
    expect(upload).toHaveValue(10240);
    await userEvent.clear(upload);
    await userEvent.type(upload, "20480");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply and restart" }),
    );
    await waitFor(() =>
      expect(requests.find((r) => r.method === "PUT")?.body).toEqual({
        revision: 7,
        settings: { ...tuning.settings, maxUploadBytes: 20 * 1024 ** 3 },
      }),
    );
  });

  it("validates and applies the playback compatibility profile", async () => {
    job = { ...running, kind: "tuning-settings" };
    setup(<TuningControls section="performance" />);
    const width = await screen.findByLabelText("Maximum video width (px)");
    const height = screen.getByLabelText("Maximum video height (px)");
    const frameRate = screen.getByLabelText("Maximum video frame rate (fps)");
    expect(width).toHaveValue(1920);
    expect(height).toHaveValue(1080);
    expect(frameRate).toHaveValue(60);
    await userEvent.clear(width);
    await userEvent.type(width, "15");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply and restart" }),
    );
    expect(
      await screen.findByText(
        "Enter a value from 16 to 16384 within the supported precision.",
      ),
    ).toBeInTheDocument();
    expect(requests.some((r) => r.method === "PUT")).toBe(false);
    await userEvent.clear(width);
    await userEvent.type(width, "1280");
    await userEvent.clear(height);
    await userEvent.type(height, "720");
    await userEvent.clear(frameRate);
    await userEvent.type(frameRate, "30");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply and restart" }),
    );
    await waitFor(() =>
      expect(requests.find((r) => r.method === "PUT")?.body).toEqual({
        revision: 7,
        settings: {
          ...tuning.settings,
          videoMaxWidth: 1280,
          videoMaxHeight: 720,
          videoMaxFrameRate: 30,
        },
      }),
    );
  });

  it("changes logging and font catalog access without changing other settings", async () => {
    job = { ...running, kind: "tuning-settings" };
    setup(<TuningControls section="general" />);
    const level = await screen.findByLabelText("Log level");
    const catalog = screen.getByLabelText("Online font catalog");
    expect(level).toHaveValue("info");
    expect(catalog).toHaveValue("enabled");
    await userEvent.selectOptions(level, "debug");
    await userEvent.selectOptions(catalog, "disabled");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply and restart" }),
    );
    await waitFor(() =>
      expect(requests.find((r) => r.method === "PUT")?.body).toEqual({
        revision: 7,
        settings: {
          ...tuning.settings,
          logLevel: "debug",
          fontCatalog: "disabled",
        },
      }),
    );
  });

  it("validates schedule capacity and applies the deployment prefetch ceiling", async () => {
    job = { ...running, kind: "tuning-settings" };
    setup(<TuningControls section="scheduling" />);
    const schedules = await screen.findByLabelText("Maximum schedules");
    const days = screen.getByLabelText("Deployment prefetch ceiling (days)");
    await userEvent.clear(schedules);
    await userEvent.type(schedules, "10001");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply and restart" }),
    );
    expect(
      await screen.findByText(
        "Enter a value from 1 to 10000 within the supported precision.",
      ),
    ).toBeInTheDocument();
    expect(requests.some((r) => r.method === "PUT")).toBe(false);
    await userEvent.clear(schedules);
    await userEvent.type(schedules, "1500");
    await userEvent.clear(days);
    await userEvent.type(days, "10");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply and restart" }),
    );
    await waitFor(() =>
      expect(requests.find((r) => r.method === "PUT")?.body).toEqual({
        revision: 7,
        settings: { ...tuning.settings, maxSchedules: 1500, prefetchDays: 10 },
      }),
    );
  });

  it("does not offer changes to a non-owner", async () => {
    auth.role = "admin";
    setup(<TuningControls section="performance" />);
    expect(await screen.findByLabelText("Media workers")).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Apply and restart" }),
    ).not.toBeInTheDocument();
  });

  it.each(["container", "managed"] as const)(
    "keeps configuration read-only without the operation (%s)",
    async (method) => {
      installation = {
        ...connected,
        method,
        operations: [],
        connection: method === "managed" ? connected.connection : undefined,
      };
      setup(<TuningControls section="performance" />);
      expect(
        await screen.findByText("Media processing workers"),
      ).toBeInTheDocument();
      expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
      expect(requests.some((r) => r.path.endsWith("/managed/tuning"))).toBe(
        false,
      );
    },
  );
});

describe("System email", () => {
  it("validates host and submits a revision and keep action, without exposing a password", async () => {
    setup(<SystemEmail />);
    const host = await screen.findByLabelText("Mail server");
    expect(screen.getByLabelText("Password")).toHaveValue("");
    await userEvent.clear(host);
    await userEvent.type(host, "https://wrong.example");
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(
      await screen.findByText(
        "Enter a host name or an IP address, without a port or scheme.",
      ),
    ).toBeInTheDocument();
    expect(requests.some((r) => r.method === "PUT")).toBe(false);
    await userEvent.clear(host);
    await userEvent.type(host, "new.example.org");
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(requests.find((r) => r.method === "PUT")).toMatchObject({
        csrf: "csrf",
        body: {
          revision: 7,
          enabled: true,
          host: "new.example.org",
          passwordAction: "keep",
        },
      }),
    );
    expect(requests.find((r) => r.method === "PUT")?.body).not.toHaveProperty(
      "password",
    );
    expect(await screen.findByText("In progress")).toBeInTheDocument();
  });
  it("clears credentials when disabling even with invalid unsaved fields", async () => {
    setup(<SystemEmail />);
    const port = await screen.findByLabelText("Port");
    await userEvent.clear(port);
    await userEvent.type(port, "bad");
    await userEvent.click(screen.getByRole("switch", { name: "Send email" }));
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(requests.find((r) => r.method === "PUT")?.body).toEqual({
        revision: 7,
        enabled: false,
        passwordAction: "clear",
      }),
    );
  });
  it("disables controls for a non-owner", async () => {
    auth.role = "admin";
    setup(<SystemEmail />);
    expect(await screen.findByLabelText("Mail server")).toBeDisabled();
    expect(screen.getByText("Only an Owner can do this.")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Apply" }),
    ).not.toBeInTheDocument();
  });
  it.each(["container", "managed"] as const)(
    "shows externally owned configuration without fetching the edit endpoint (%s)",
    async (method) => {
      installation = {
        ...connected,
        method,
        connection:
          method === "managed"
            ? { state: "unavailable", checkedAt: now }
            : undefined,
        operations: [],
      };
      setup(<SystemEmail />);
      expect(
        await screen.findByText("external.example.org"),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          "This setting is managed by your installation configuration.",
        ),
      ).toBeInTheDocument();
      expect(requests.some((r) => r.path.endsWith("/managed/email"))).toBe(
        false,
      );
      expect(
        screen.queryByRole("button", { name: "Apply" }),
      ).not.toBeInTheDocument();
    },
  );
  it("reports test delivery and subsequent failure", async () => {
    setup(<SystemEmail />);
    const send = await screen.findByRole("button", {
      name: "Send a test email",
    });
    await userEvent.click(send);
    expect(
      await screen.findByText("A test email was sent to owner@example.org."),
    ).toBeInTheDocument();
    testError = true;
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);
    await waitFor(() =>
      expect(
        requests.filter((r) => r.path.endsWith("/notifications/test")),
      ).toHaveLength(2),
    );
    expect(
      screen.queryByText("A test email was sent to owner@example.org."),
    ).not.toBeInTheDocument();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
  it("does not offer a test when email is not configured", async () => {
    notifications = { emailConfigured: false };
    setup(<SystemEmail />);
    await screen.findByText("Not set");
    expect(
      screen.queryByRole("button", { name: "Send a test email" }),
    ).not.toBeInTheDocument();
  });
  it("shows an email configuration error", async () => {
    emailError = true;
    setup(<SystemEmail />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Apply" }),
    ).not.toBeInTheDocument();
  });
});

describe("maintenance", () => {
  it("recovers the recorded job after reload and tracks its final state", async () => {
    rememberWatchedJob(job.id);
    const { client } = setup(<SystemDiagnostics />);
    expect(await screen.findByText("In progress")).toBeInTheDocument();
    job = { ...running, status: "succeeded", progress: 100, finishedAt: now };
    await client.invalidateQueries({
      queryKey: ["installation", "jobs", running.id],
    });
    expect(await screen.findByText("Done")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(sessionStorage.getItem("tilecast.system.watchedJob")).toBeNull();
  });
  it("reports a missing job instead of spinning indefinitely", async () => {
    jobError = 404;
    setup(<WatchedJob id="missing" />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
});
