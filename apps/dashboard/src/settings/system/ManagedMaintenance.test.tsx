// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  InstallationStatus,
  ManagedAvailableRelease,
  ManagedOffsite,
  ManagedUpdatePlan,
  ManagedUpdates,
} from "../../api/domains/installation";
import { rememberWatchedJob, watchedJob } from "../../data/installation";
import { ManagedBackups } from "./ManagedBackups";
import { SystemUpdates } from "./SystemUpdates";
import { stageOf } from "./updateStages";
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
vi.mock("../../auth/capabilities", () => ({
  useCapabilities: () => ({ isOwner: auth.role === "owner", can: () => true }),
}));

const now = "2026-12-01T12:00:00Z";
const installed = {
  version: "0.28.0",
  channel: "stable" as const,
  verified: true,
  generation: 1,
};
const available: ManagedAvailableRelease = {
  version: "0.29.0",
  channel: "stable",
  releaseCommit: "a".repeat(40),
  serverCommit: "a".repeat(40),
  inheritedServer: false,
  assessment: {
    version: "0.29.0",
    channel: "stable",
    newer: true,
    installable: true,
    requiresSupervisor: false,
    blockers: [],
    warnings: [],
    changes: ["server"],
  },
};
let method: "managed" | "container";
let connected: boolean;
let view: ManagedUpdates;
let plan: ManagedUpdatePlan;
let offsite: ManagedOffsite;
let requests: {
  path: string;
  verb: string;
  body: unknown;
  csrf: string | null;
}[];

function installation(): InstallationStatus {
  return {
    method,
    health: "healthy",
    maintenance: false,
    server: {
      version: installed.version,
      channel: "stable",
      commit: "",
      buildDate: "",
      uptimeSeconds: 10,
    },
    release: {
      verification: method === "managed" ? "verified" : "not_applicable",
      channel: "stable",
      version: installed.version,
    },
    ...(method === "managed" && connected
      ? { connection: { state: "connected" as const, checkedAt: now } }
      : {}),
    operations: [],
    issues: [],
    services: [],
    checks: [],
    checkedAt: now,
  };
}

function respond(data: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(status < 400 ? { data } : data), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

beforeEach(() => {
  auth.role = "owner";
  method = "managed";
  connected = true;
  view = {
    installed,
    configured: true,
    policy: { channel: "stable", automaticChecks: true },
    check: { checkedAt: now, succeeded: true, channel: "stable", available },
    history: [],
    supervisor: {
      version: "0.28.0",
      protocol: 1,
      pending: false,
      development: false,
    },
  };
  plan = {
    installed,
    target: available,
    installable: true,
    checks: [{ id: "storage", status: "pass" }],
    recoveryEstimateBytes: 1024,
    restarts: ["server"],
  };
  offsite = {
    configured: true,
    description: "/backup/tilecast",
    retention: { keepDaily: 7, keepWeekly: 4, keepMonthly: 12 },
    automaticCopies: true,
    passwordSet: true,
    credentialsSet: false,
    approvedRoots: ["/backup"],
    resticAvailable: true,
    sameDisk: true,
    status: {},
  };
  requests = [];
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      const path = new URL(url, "http://localhost").pathname;
      const verb = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" && init.body
          ? (JSON.parse(init.body) as unknown)
          : undefined;
      requests.push({
        path,
        verb,
        body,
        csrf: new Headers(init?.headers).get("X-CSRF-Token"),
      });
      if (path.endsWith("/system/installation")) return respond(installation());
      if (path.endsWith("/managed/updates")) return respond(view);
      if (path.endsWith("/updates/plan")) return respond(plan);
      if (path.endsWith("/updates/check")) return respond(view.check);
      if (path.endsWith("/backups/offsite")) return respond(offsite);
      if (path.endsWith("/backups/recovery-points")) return respond([]);
      if (path.endsWith("/offsite/snapshots"))
        return respond([
          {
            id: "a".repeat(64),
            shortId: "aaaaaaaa",
            time: now,
            archive: "archive.tar.gz",
            protected: true,
          },
        ]);
      if (
        path.endsWith("/updates/install") ||
        path.endsWith("/offsite/check") ||
        path.endsWith("/stage") ||
        path.includes("/managed/jobs/")
      )
        return respond({
          id: "job-1",
          kind: "server-update",
          status: "running",
          phase: "creating-backup",
          progress: 20,
          requester: "studio",
          createdAt: now,
        });
      return respond(
        { error: { code: "not_found", message: "Not found" } },
        404,
      );
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(backups = false, archive?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        {backups ? (
          <ManagedBackups latestArchiveId={archive} />
        ) : (
          <SystemUpdates />
        )}
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Managed updates", () => {
  it("keeps Container and disconnected installations out of host operations", async () => {
    method = "container";
    const rendered = setup();
    expect(
      await screen.findByText(
        /Update this installation the way you installed it/,
      ),
    ).toBeInTheDocument();
    expect(requests.some(({ path }) => path.includes("/managed/updates"))).toBe(
      false,
    );
    rendered.unmount();
    method = "managed";
    connected = false;
    setup();
    expect(
      await screen.findByText(/Server updates need the Tilecast Supervisor/),
    ).toBeInTheDocument();
    expect(requests.some(({ path }) => path.includes("/managed/updates"))).toBe(
      false,
    );
  });

  it("shows release information but no installation or policy controls to non-Owners", async () => {
    auth.role = "administrator";
    setup();
    expect(
      await screen.findByText("Tilecast 0.29.0 is available"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review update" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Check for updates" }),
    ).toBeNull();
    expect(screen.getByLabelText("Hold at version (optional)")).toBeDisabled();
  });

  it("does not install when the preflight fails", async () => {
    plan = {
      ...plan,
      installable: false,
      checks: [
        { id: "storage", status: "fail", detail: "Not enough free space" },
      ],
    };
    const user = userEvent.setup();
    setup();
    await user.click(
      await screen.findByRole("button", { name: "Review update" }),
    );
    expect(
      await screen.findByText("Not enough free space"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Install update" }),
    ).toBeDisabled();
    expect(screen.queryByLabelText("Your current password")).toBeNull();
    expect(requests.some(({ path }) => path.endsWith("/updates/install"))).toBe(
      false,
    );
  });

  it("requires a password after preflight and sends only the selected version and password", async () => {
    const user = userEvent.setup();
    setup();
    await user.click(
      await screen.findByRole("button", { name: "Review update" }),
    );
    const password = await screen.findByLabelText("Your current password");
    const install = screen.getByRole("button", { name: "Install update" });
    expect(install).toBeDisabled();
    await user.type(password, "test-owner-password");
    await user.click(install);
    await waitFor(() =>
      expect(
        requests.find(({ path }) => path.endsWith("/updates/install")),
      ).toMatchObject({
        verb: "POST",
        body: { version: "0.29.0", password: "test-owner-password" },
        csrf: "csrf",
      }),
    );
    await waitFor(() => expect(watchedJob("server-update")).toBe("job-1"));
    for (const storage of [sessionStorage, localStorage]) {
      for (let index = 0; index < storage.length; index++) {
        expect(storage.getItem(storage.key(index) ?? "")).not.toContain(
          "test-owner-password",
        );
      }
    }
  });

  it("keeps job IDs separate and maps rollback to a recovery stage", () => {
    rememberWatchedJob("server", "server-update");
    rememberWatchedJob("supervisor", "supervisor-update");
    rememberWatchedJob("copy", "offsite");
    expect(watchedJob("server-update")).toBe("server");
    expect(watchedJob("supervisor-update")).toBe("supervisor");
    expect(watchedJob("offsite")).toBe("copy");
    rememberWatchedJob(undefined, "server-update");
    expect(watchedJob("server-update")).toBeUndefined();
    expect(watchedJob("supervisor-update")).toBe("supervisor");
    expect(stageOf({ phase: "rollback" })).toBe("restoring-previous-version");
    expect(stageOf({ phase: "apply" })).toBe("installing-update");
  });
});

describe("Managed backups", () => {
  it("does not query the host on a Container installation", async () => {
    method = "container";
    setup(true);
    expect(
      await screen.findByText(
        /Off-site copies and update recovery points need Tilecast Managed/,
      ),
    ).toBeInTheDocument();
    expect(requests.some(({ path }) => path.includes("/managed/backups"))).toBe(
      false,
    );
  });

  it("warns about a repository on the same disk and requests a full check", async () => {
    const user = userEvent.setup();
    setup(true);
    expect(
      await screen.findByText(/This repository is on the same disk/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Copy the latest backup now" }),
    ).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Verify all data" }));
    await waitFor(() =>
      expect(
        requests.find(({ path }) => path.endsWith("/offsite/check")),
      ).toMatchObject({ verb: "POST", body: { full: true }, csrf: "csrf" }),
    );
  });

  it("requires confirmation to stage a snapshot without restoring the database", async () => {
    const user = userEvent.setup();
    setup(true);
    await user.click(
      await screen.findByRole("button", { name: "Show off-site copies" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Download to backup list" }),
    );
    expect(
      screen.getByText(/It does not restore anything/),
    ).toBeInTheDocument();
    expect(requests.some(({ path }) => path.endsWith("/stage"))).toBe(false);
    await user.click(screen.getByRole("button", { name: /^Download$/ }));
    await waitFor(() =>
      expect(
        requests.find(({ path }) => path.endsWith("/stage")),
      ).toMatchObject({
        path: `/api/v1/system/managed/backups/offsite/snapshots/${"a".repeat(64)}/stage`,
        verb: "POST",
        body: {},
        csrf: "csrf",
      }),
    );
    expect(requests.some(({ path }) => path.includes("/restore"))).toBe(false);
  });
});
