// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecoveryWizard } from "./RecoveryWizard";
import "../i18n";

const token = `tc_recovery_${"a".repeat(64)}`;
const now = new Date().toISOString();
const recoveryPublicKey =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAInewclientkey tilecast-recovery";

const response = (data: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(status < 400 ? { data } : data), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );

const url = (input: string | Request) =>
  typeof input === "string" ? input : input.url;

const archive = {
  id: "archive-1",
  fileName: "tilecast-backup-2026-11-30.tar",
  kind: "manual",
  status: "complete",
  sizeBytes: 1048576,
  tilecastVersion: "0.28.0",
  schemaVersion: 101,
  installationId: "6b1f9a52-9d1e-4a57-a0e5-1d7d6c2b2a10",
  verification: "verified",
  createdAt: now,
};

const installation = {
  installationId: "0a0b0c0d-1e2f-4a3b-9c4d-5e6f7a8b9c0d",
  serverInstallationId: "7d1f0c2e-3a4b-4c5d-8e6f-112233445566",
  host: "signage-old",
  recordedAt: now,
  serverVersion: "0.28.0",
  publicUrl: "https://signage.example.test",
  archive: "tilecast-backup-20261130T120000Z.tar",
  archiveSnapshot: "a".repeat(64),
  archiveTime: now,
  reenterCredentials: [],
};

type Call = {
  url: string;
  method: string;
  header: string | null;
  body?: unknown;
};

function renderWizard(onExit = vi.fn(), jobStatus = "running") {
  const calls: Call[] = [];
  let publicKey: string | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : undefined;
      const headers = new Headers(request?.headers ?? init?.headers);
      const method = request?.method ?? init?.method ?? "GET";
      const target = url(input);
      const read = request
        ? request.clone().text()
        : Promise.resolve((init?.body as string | undefined) ?? "");
      return read.then((text) => {
        calls.push({
          url: target,
          method,
          header: headers.get("X-Tilecast-Recovery"),
          body: text ? (JSON.parse(text) as unknown) : undefined,
        });
        if (target.endsWith("/setup/recovery/offsite/host-key")) {
          publicKey = recoveryPublicKey;
          return response({
            authorizedKey: "ssh-ed25519 AAAAserverkey",
            fingerprint: "SHA256:server-fingerprint",
            type: "ssh-ed25519",
          });
        }
        if (target.endsWith("/setup/recovery/offsite") && method === "PUT")
          return response(
            {
              id: "connect-1",
              kind: "backup-destination",
              status: "running",
              phase: "connecting",
              progress: 40,
              requester: "studio",
              createdAt: now,
            },
            202,
          );
        if (target.endsWith("/setup/recovery/installations"))
          return response([installation]);
        if (target.endsWith("/setup/recovery/offsite"))
          return response({
            configured: false,
            resticAvailable: true,
            approvedRoots: [],
            publicKey,
          });
        if (target.endsWith("/setup/recovery/archives"))
          return response([
            archive,
            { ...archive, id: "partial", status: "failed" },
          ]);
        if (target.endsWith("/setup/recovery/restore"))
          return response(
            {
              id: "job-1",
              kind: "installation-restore",
              status: "running",
              phase: "restoring",
              progress: 10,
              requester: "studio",
              createdAt: now,
            },
            202,
          );
        if (target.includes("/setup/recovery/jobs/"))
          return response({
            id: "job-1",
            kind: "installation-restore",
            status: jobStatus,
            phase: "restoring",
            progress: 40,
            requester: "studio",
            createdAt: now,
            ...(jobStatus === "failed"
              ? { error: { code: "restore_failed", message: "Restore failed" } }
              : {}),
          });
        if (target.endsWith("/setup/recovery/session"))
          return response(null, 204);
        return response(
          { error: { code: "not_found", message: "Not found" } },
          404,
        );
      });
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <RecoveryWizard session={{ token, expiresAt: now }} onExit={onExit} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { calls, onExit };
}

describe("first-run restore wizard", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("restores a complete local archive only after RESTORE is typed", async () => {
    const user = userEvent.setup();
    const { calls } = renderWizard();

    await user.click(
      screen.getByRole("button", { name: /A backup archive on this computer/ }),
    );
    expect(
      await screen.findByText("tilecast-backup-2026-11-30.tar"),
    ).toBeInTheDocument();
    // An archive that is not complete is never offered.
    expect(screen.getAllByRole("radio")).toHaveLength(1);

    await user.click(screen.getByRole("radio"));
    await user.type(screen.getByLabelText(/Presentation Network key/), "abc");
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(
      await screen.findByText("The key is 64 hexadecimal characters."),
    ).toBeInTheDocument();

    await user.clear(screen.getByLabelText(/Presentation Network key/));
    await user.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Replace this installation?");

    await user.type(
      screen.getByLabelText("Type RESTORE to confirm"),
      "restore",
    );
    await user.click(screen.getByRole("button", { name: "Restore" }));
    expect(
      await screen.findByText("Type RESTORE in capital letters."),
    ).toBeInTheDocument();
    expect(calls.some((call) => call.url.endsWith("/restore"))).toBe(false);

    await user.clear(screen.getByLabelText("Type RESTORE to confirm"));
    await user.type(
      screen.getByLabelText("Type RESTORE to confirm"),
      "RESTORE",
    );
    await user.click(screen.getByRole("button", { name: "Restore" }));

    await screen.findByText("Restoring");
    const restore = calls.find((call) => call.url.endsWith("/restore"));
    expect(restore).toMatchObject({
      method: "POST",
      header: token,
      body: { source: "local", archiveId: "archive-1", confirm: "RESTORE" },
    });
    // Every recovery request carries the session token in its header, never
    // in the URL.
    for (const call of calls) {
      expect(call.header).toBe(token);
      expect(call.url).not.toContain(token);
    }
  });

  it("lists the installations of a repository once the connection job succeeds", async () => {
    const user = userEvent.setup();
    const { calls } = renderWizard(vi.fn(), "succeeded");
    await user.click(
      screen.getByRole("button", { name: /An off-site backup repository/ }),
    );
    await user.type(
      await screen.findByLabelText("Endpoint"),
      "https://s3.example.test",
    );
    await user.type(screen.getByLabelText("Bucket"), "tilecast");
    await user.type(screen.getByLabelText("Access key ID"), "AKIAEXAMPLE");
    await user.type(
      screen.getByLabelText("Secret access key"),
      "secret-access-key",
    );
    await user.type(
      screen.getByLabelText("Repository password"),
      "repository-password",
    );
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await user.click(
      await screen.findByRole("radio", {
        name: "https://signage.example.test",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(
      await screen.findByRole("button", { name: /Restore/ }),
    ).toBeInTheDocument();
    const put = calls.find(
      (call) =>
        call.method === "PUT" && call.url.endsWith("/setup/recovery/offsite"),
    );
    expect(put?.header).toBe(token);
    expect(put?.body).toMatchObject({
      destination: { type: "s3", s3: { bucket: "tilecast" } },
      password: "repository-password",
    });
  });

  it("shows a newly generated SFTP client key after the server fingerprint scan", async () => {
    const user = userEvent.setup();
    const { calls } = renderWizard();
    await user.click(
      screen.getByRole("button", { name: /An off-site backup repository/ }),
    );
    await user.selectOptions(
      await screen.findByLabelText("Where to store copies"),
      "sftp",
    );
    const host = screen.getByLabelText("Host name or address");
    await user.type(host, "backup.example.test");
    await user.type(screen.getByLabelText("User name"), "backup");
    await user.type(screen.getByLabelText("Folder on the server"), "/repo");
    await user.type(
      screen.getByLabelText("Repository password"),
      "repository-password",
    );
    expect(screen.queryByText(recoveryPublicKey)).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Get the server fingerprint" }),
    );
    expect(await screen.findByText(recoveryPublicKey)).toBeInTheDocument();
    expect(screen.getByText("SHA256:server-fingerprint")).toBeInTheDocument();
    expect(host).toHaveValue("backup.example.test");
    expect(screen.getByLabelText("Repository password")).toHaveValue(
      "repository-password",
    );
    expect(
      calls.filter((call) => call.url.endsWith("/setup/recovery/offsite")),
    ).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
    await user.click(
      screen.getByRole("checkbox", { name: /I compared this fingerprint/ }),
    );
    expect(screen.getByRole("button", { name: "Connect" })).toBeEnabled();
  });

  it("ends the session when the operator sets up a new installation instead", async () => {
    const user = userEvent.setup();
    const { calls, onExit } = renderWizard();

    await user.click(
      screen.getByRole("button", { name: "Set up a new installation instead" }),
    );
    expect(onExit).toHaveBeenCalled();
    await waitFor(() =>
      expect(
        calls.find(
          (call) => call.method === "DELETE" && call.url.endsWith("/session"),
        ),
      ).toMatchObject({ header: token }),
    );
  });

  async function startRestore(user: ReturnType<typeof userEvent.setup>) {
    await user.click(
      screen.getByRole("button", { name: /A backup archive on this computer/ }),
    );
    await user.click(await screen.findByRole("radio"));
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.type(
      await screen.findByLabelText("Type RESTORE to confirm"),
      "RESTORE",
    );
    await user.click(screen.getByRole("button", { name: "Restore" }));
  }

  it.each(["failed", "interrupted"])(
    "returns to confirmation after a %s job without losing the session",
    async (status) => {
      const user = userEvent.setup();
      const { onExit } = renderWizard(vi.fn(), status);
      await startRestore(user);
      await user.click(await screen.findByRole("button", { name: "Back" }));
      expect(
        await screen.findByText("Replace this installation?"),
      ).toBeInTheDocument();
      expect(onExit).not.toHaveBeenCalled();
    },
  );

  it("offers retry and exit if the final auth status check fails", async () => {
    const user = userEvent.setup();
    const { onExit } = renderWizard(vi.fn(), "succeeded");
    await startRestore(user);
    expect(await screen.findByRole("button", { name: "Retry" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onExit).toHaveBeenCalled();
  });
});
