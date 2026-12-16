// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../api/client";
import type {
  BackupArchive,
  BackupList,
  BackupRestorePlan,
} from "../api/types";
import { NativeHostProvider } from "../native-host/NativeHostProvider";
import { BackupPanel } from "./BackupPanel";

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: { csrfToken: "csrf", user: { id: "u1", role: "owner" } },
  }),
}));

afterEach(() => {
  cleanup();
  window.webkit = undefined;
  vi.restoreAllMocks();
});

const archive = {
  id: "bk-1",
  fileName: "lobby-2026-10-01.tcbackup",
  kind: "manual",
  status: "complete",
  sizeBytes: 2048,
  archiveSha256: "aabb",
  tilecastVersion: "1.0.0",
  schemaVersion: 1,
  installationId: "inst-1",
  organizationName: "Tilecast",
  components: [],
  verification: "verified",
  createdAt: "2026-10-01T00:00:00Z",
} as BackupArchive;

const list = {
  backups: [archive],
  currentJob: null,
  recentJobs: [],
  lastSuccessful: archive,
  schedule: { enabled: false },
} as unknown as BackupList;

describe("BackupPanel downloads", () => {
  it.each([
    ["ordinary.tar", "ordinary.tar"],
    [".snapshot.tar", "tilecast-backup-bk-1.tar"],
    ["a".repeat(197) + ".tar", "tilecast-backup-bk-1.tar"],
    ["é".repeat(98) + ".tar", "é".repeat(98) + ".tar"],
    ["é".repeat(99) + ".tar", "tilecast-backup-bk-1.tar"],
    ["snapshot\\copy.tar", "tilecast-backup-bk-1.tar"],
    ["snapshot\u007f.tar", "tilecast-backup-bk-1.tar"],
  ])("exports %s natively as %s", async (fileName, expectedName) => {
    vi.spyOn(api, "backups").mockResolvedValue({
      ...list,
      backups: [{ ...archive, fileName, kind: "imported" }],
    });
    const postMessage = vi.fn(
      (message: { type: string; payload: Record<string, unknown> }) =>
        Promise.resolve({
          version: 1,
          ok: true,
          payload:
            message.type === "config/get"
              ? {
                  protocolVersion: 1,
                  context: "main",
                  capabilities: { systemFileExport: true },
                }
              : {},
        }),
    );
    window.webkit = { messageHandlers: { tilecastNative: { postMessage } } };
    // Each request needs its own body: the panel also reads the
    // installation status, which must not consume the download.
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((input) =>
      Promise.resolve(
        (input instanceof Request ? input.url : input.toString()).endsWith(
          "/download",
        )
          ? new Response(new Uint8Array([1, 2]), {
              headers: { "Content-Disposition": "attachment" },
            })
          : Response.json(
              { error: { code: "not_found", message: "Not found" } },
              { status: 404 },
            ),
      ),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <NativeHostProvider>
          <BackupPanel owner />
        </NativeHostProvider>
      </QueryClientProvider>,
    );

    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Download" }));
    const exportCommands = () =>
      postMessage.mock.calls
        .map(([message]) => message)
        .filter((message) => message.type === "system/file-export")
        .map((message) => message.payload);
    await waitFor(() =>
      expect(exportCommands().map((command) => command.operation)).toEqual([
        "start",
        "append",
        "finish",
      ]),
    );
    expect(exportCommands()[0]?.filename).toBe(expectedName);
    expect(fetch).toHaveBeenCalledWith(
      new URL(`/api/v1/system/backups/${archive.id}/download`, location.href),
      expect.objectContaining({ redirect: "error" }),
    );
  });

  it("keeps the browser's original attachment link", async () => {
    vi.spyOn(api, "backups").mockResolvedValue({
      ...list,
      backups: [{ ...archive, fileName: ".snapshot.tar", kind: "imported" }],
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <BackupPanel owner />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByRole("link", { name: "Download" }),
    ).toHaveAttribute("href", `/api/v1/system/backups/${archive.id}/download`);
    expect(screen.getByText(".snapshot.tar")).toBeInTheDocument();
  });
});

describe("BackupPanel deletion", () => {
  it("treats declining the last-backup confirmation as a cancellation", async () => {
    vi.spyOn(api, "backups").mockResolvedValue(list);
    const remove = vi
      .spyOn(api, "deleteBackup")
      .mockRejectedValueOnce(
        new ApiError(
          "This is the last complete backup",
          409,
          "last_backup_protected",
        ),
      );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <BackupPanel owner />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", {
        name: `Actions for ${archive.fileName}`,
      }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    // First confirmation: delete the file. Second: the protected last backup.
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    expect(
      await screen.findByText(
        "This is the last complete backup. Delete it anyway?",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(
        screen.queryByText(
          "This is the last complete backup. Delete it anyway?",
        ),
      ).toBeNull(),
    );
    // The refusal was a choice, not a failed delete: no error is shown and the
    // archive was requested only once, without force.
    expect(screen.queryByText("This is the last complete backup")).toBeNull();
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith("bk-1", false, "csrf");
  });
});

describe("BackupPanel restore", () => {
  const plan = (secrets?: BackupRestorePlan["pluginSecrets"]) =>
    ({
      archive,
      organizationName: "Tilecast",
      installationId: "inst-1",
      tilecastVersion: "1.0.0",
      schemaVersion: 1,
      createdAt: "2026-10-01T00:00:00Z",
      sizeBytes: 2048,
      components: [],
      identityMismatch: false,
      currentInstallationId: "inst-1",
      ...(secrets ? { pluginSecrets: secrets } : {}),
    }) as BackupRestorePlan;

  async function startRestore() {
    vi.spyOn(api, "backups").mockResolvedValue(list);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <BackupPanel owner />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: /^Actions for / }),
    );
    await user.click(await screen.findByRole("menuitem", { name: /^Restore/ }));
    return user;
  }

  it("names each plugin setting that would need a new value, and sends the confirmation", async () => {
    vi.spyOn(api, "backupRestorePlan").mockResolvedValue(
      plan({
        requiredKekIds: ["kek-1"],
        missingKekIds: ["kek-1"],
        unreadable: [
          {
            pluginId: "room_sign",
            ownerType: "organization",
            settingKey: "apiToken",
            kekId: "kek-1",
            count: 95,
          },
          {
            pluginId: "room_sign",
            ownerType: "screen",
            settingKey: "accessKey",
            kekId: "kek-1",
            count: 5,
          },
        ],
      }),
    );
    const restore = vi
      .spyOn(api, "restoreBackup")
      .mockResolvedValue({} as never);
    const user = await startRestore();
    expect(await screen.findByText(/room_sign: apiToken/)).toBeInTheDocument();
    expect(
      screen.getByText(
        /100 plugin secret\(s\).*need keys this server does not have/,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() =>
      expect(restore).toHaveBeenCalledWith("bk-1", false, "csrf", true),
    );
  });

  it("says nothing about secrets when the server holds every key, and does not confirm them", async () => {
    vi.spyOn(api, "backupRestorePlan").mockResolvedValue(
      plan({ requiredKekIds: ["kek-1"], missingKekIds: [], unreadable: [] }),
    );
    const restore = vi
      .spyOn(api, "restoreBackup")
      .mockResolvedValue({} as never);
    const user = await startRestore();
    await screen.findByText(/will become temporarily unavailable/);
    expect(
      screen.queryByText(/need keys this server does not have/),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() =>
      expect(restore).toHaveBeenCalledWith("bk-1", false, "csrf", false),
    );
  });
});
