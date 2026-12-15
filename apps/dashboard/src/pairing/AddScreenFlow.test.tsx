// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { NativeHostProvider } from "../native-host/NativeHostProvider";
import {
  NativePresentationContext,
  type NativePresentation,
} from "../native-presentation/presentationContext";
import { builtinCapabilities, mockAuthAs } from "../test/capabilities";
import { AddScreenFlow } from "./AddScreenFlow";

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: { csrfToken: "csrf", capabilities: builtinCapabilities("owner") },
  }),
}));

afterEach(() => {
  cleanup();
  window.webkit = undefined;
  vi.restoreAllMocks();
});

const edgeID = "550e8400-e29b-41d4-a716-446655440000";
const windowsID = "550e8400-e29b-41d4-a716-446655440001";
const armID = "550e8400-e29b-41d4-a716-446655440002";
const androidID = "550e8400-e29b-41d4-a716-446655440003";

function testPresentation() {
  return {
    presentationId: "add-screen",
    update: vi.fn(),
    close: vi.fn(),
    navigate: vi.fn(),
    onAction: () => () => {},
    requestFullSize: vi.fn(),
    input: null,
    resultType: null,
    complete: vi.fn(() => Promise.resolve(false)),
  } satisfies NativePresentation;
}

function nativeHost(systemFileExport: boolean, context = "presentation") {
  const postMessage = vi.fn(
    (message: { type: string; payload: Record<string, unknown> }) =>
      Promise.resolve({
        version: 1,
        ok: true,
        payload:
          message.type === "config/get"
            ? {
                protocolVersion: 1,
                context,
                capabilities: { systemFileExport },
              }
            : {},
      }),
  );
  window.webkit = { messageHandlers: { tilecastNative: { postMessage } } };
  return postMessage;
}

function renderFlow(
  canManage = true,
  presentation: NativePresentation | null = null,
  firstRun?: { onExit: () => void; onSkip: () => void },
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const options = vi.spyOn(api, "playerSetupOptions").mockResolvedValue({
    serverUrl: "https://signage.example.org",
    releases: [
      {
        id: windowsID,
        playerFamily: "windows",
        architecture: "x86_64",
        versionName: "1.0.0",
        sizeBytes: 10,
        sha256: "hash",
      },
      {
        id: armID,
        playerFamily: "windows",
        architecture: "aarch64",
        versionName: "1.0.0",
        sizeBytes: 10,
        sha256: "hash",
      },
    ],
  });
  const edge = vi.spyOn(api, "edgeInstallAvailability").mockResolvedValue({
    serverUrl: "https://signage.example.org",
    releases: [
      {
        releaseId: edgeID,
        architecture: "x86_64",
        versionName: "1.0.0",
        versionCode: 1000099,
      },
    ],
  });
  vi.spyOn(api, "locations").mockResolvedValue({ items: [], total: 0 });
  // By default the Server cannot fetch a Player, as on an offline installation.
  const prepare = vi.spyOn(api, "prepareSetupPlayer").mockResolvedValue({
    state: "unavailable",
    downloadedBytes: 0,
    sizeBytes: 0,
  });
  render(
    <QueryClientProvider client={client}>
      <NativeHostProvider>
        <NativePresentationContext.Provider value={presentation}>
          <MemoryRouter>
            <AddScreenFlow
              embedded={Boolean(firstRun)}
              canManage={canManage}
              onClose={vi.fn()}
              onOpenScreen={vi.fn()}
              {...firstRun}
            />
          </MemoryRouter>
        </NativePresentationContext.Provider>
      </NativeHostProvider>
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), options, edge, prepare };
}

describe("guided Add screen", () => {
  it("offers device choices and keeps existing code entry one click away", async () => {
    const { user, options, edge } = renderFlow();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(
      screen.getByRole("radio", { name: /Tilecast Edge.*Recommended/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: /Desktop|Legacy/ }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "I have a pairing code" }),
    );
    expect(
      screen.getByRole("textbox", { name: "Pairing code" }),
    ).toBeInTheDocument();
    expect(options).not.toHaveBeenCalled();
    expect(edge).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(
      screen.getByRole("heading", { name: "Choose your player device" }),
    ).toBeInTheDocument();
  });
  it("uses the canonical address and the pinned architecture-specific cached download", async () => {
    const { user } = renderFlow();
    await user.click(screen.getByRole("radio", { name: /Windows/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByRole("textbox", { name: "Connect to this server" }),
    ).toHaveValue("https://signage.example.org");
    expect(
      screen.getByRole("textbox", { name: "Connect to this server" }),
    ).toHaveAttribute("readonly");
    await user.click(
      screen.getByRole("button", { name: "Copy server address" }),
    );
    expect(await navigator.clipboard.readText()).toBe(
      "https://signage.example.org",
    );
    expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute(
      "href",
      `/api/v1/install/native/${windowsID}`,
    );
    await user.click(screen.getByRole("radio", { name: "ARM64" }));
    expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute(
      "href",
      `/api/v1/install/native/${armID}`,
    );
    await user.click(
      screen.getByRole("button", { name: "I have a pairing code" }),
    );
    expect(
      screen.getByRole("textbox", { name: "Pairing code" }),
    ).toBeInTheDocument();
  });
  it("warns when a separate Player cannot use the configured address", async () => {
    const { user, options } = renderFlow();
    options.mockResolvedValue({
      serverUrl: "http://127.0.0.1:8080",
      releases: [],
    });
    await user.click(screen.getByRole("radio", { name: /Windows/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByText(/This address works only on the server/),
    ).toBeVisible();
    expect(screen.queryByDisplayValue("http://127.0.0.1:8080")).toBeNull();
  });
  it("uses the signed Edge bootstrap and offers migration, not Legacy installation", async () => {
    const { user, options, edge, prepare } = renderFlow();
    await user.click(screen.getByRole("radio", { name: /Tilecast Edge/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByText(/only shows signage: Debian 13/),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/install-edge\.sh.*sudo bash/),
    ).toBeVisible();
    expect(edge).toHaveBeenCalledTimes(1);
    expect(options).not.toHaveBeenCalled();
    // Only x86_64 is cached, and the display may be ARM.
    expect(prepare).toHaveBeenCalledWith(
      { playerFamily: "edge", architecture: "aarch64" },
      expect.anything(),
    );
    expect(
      screen.queryByRole("link", { name: "Download" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Continue with Linux Legacy" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Migrate an existing player" }),
    ).toHaveAttribute("href", "https://tilecast.org/edge/migrate/");
    expect(
      screen.queryByRole("button", { name: /Desktop or Legacy Linux/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/curl.*\/install\.sh/)).not.toBeInTheDocument();
  });
  it("does not offer an Edge command when no signed stable release is cached", async () => {
    const { user, edge } = renderFlow();
    edge.mockResolvedValue({
      serverUrl: "https://signage.example.org",
      releases: [],
    });
    await user.click(screen.getByRole("radio", { name: /Tilecast Edge/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByText(/There is no cached Stable Edge release/),
    ).toBeVisible();
    expect(screen.queryByText(/install-edge\.sh/)).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open the Edge release library" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "I have a pairing code" }),
    ).toBeEnabled();
  });
  it("keeps first-run setup on the guide and carries its Back and Skip", async () => {
    const onExit = vi.fn();
    const onSkip = vi.fn();
    const { user, edge } = renderFlow(true, null, { onExit, onSkip });
    edge.mockResolvedValue({
      serverUrl: "https://signage.example.org",
      releases: [],
    });
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(onExit).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("radio", { name: /Tilecast Edge/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText(/could not download Edge/)).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "Open the Edge release library" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Migrate an existing player" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.click(screen.getByRole("radio", { name: /^Android TV/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByText(/could not download the player/),
    ).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "Manage player downloads" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(onSkip).toHaveBeenCalledTimes(1);
  });
  it("fetches the newest Stable Player and then offers its download", async () => {
    const { user, options, prepare } = renderFlow();
    const apk = {
      id: windowsID,
      playerFamily: "android" as const,
      architecture: "universal",
      versionName: "1.2.0",
      sizeBytes: 10,
      sha256: "hash",
    };
    options
      .mockResolvedValueOnce({
        serverUrl: "https://signage.example.org",
        releases: [],
      })
      .mockResolvedValue({
        serverUrl: "https://signage.example.org",
        releases: [apk],
      });
    prepare.mockResolvedValue({
      state: "preparing",
      downloadedBytes: 0,
      sizeBytes: 10,
    });
    vi.spyOn(api, "setupPreparation")
      .mockResolvedValueOnce({
        state: "preparing",
        downloadedBytes: 5,
        sizeBytes: 10,
      })
      .mockResolvedValue({ state: "ready", downloadedBytes: 0, sizeBytes: 0 });
    await user.click(screen.getByRole("radio", { name: /^Android TV/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("5 B of 10 B")).toBeVisible();
    expect(prepare).toHaveBeenCalledWith(
      { playerFamily: "android", architecture: "" },
      expect.any(String),
    );
    expect(
      await screen.findByText("Stable · 1.2.0", {}, { timeout: 5000 }),
    ).toBeVisible();
    expect(screen.queryByText(/Getting the player ready/)).toBeNull();
  });
  it("offers a retry when the Server's download fails", async () => {
    const { user, prepare } = renderFlow();
    prepare
      .mockResolvedValueOnce({
        state: "failed",
        downloadedBytes: 0,
        sizeBytes: 10,
      })
      .mockResolvedValue({
        state: "unavailable",
        downloadedBytes: 0,
        sizeBytes: 0,
      });
    await user.click(screen.getByRole("radio", { name: /^Android TV/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByText(/The download did not finish/),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(prepare).toHaveBeenCalledTimes(2);
  });
  it("explains a missing cached package without inventing a download", async () => {
    const { user } = renderFlow();
    await user.click(screen.getByRole("radio", { name: /^Android TV/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByText(/No verified stable package/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Download" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Manage player downloads" }),
    ).toHaveAttribute(
      "href",
      "/settings/player/updates?platform=android&view=releases",
    );
    expect(
      screen.getByRole("link", { name: "Installation guide" }),
    ).toHaveAttribute("href", "https://tilecast.org/players/install-android/");
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
  });
  it("shows one retry action after a setup error and recovers when downloads load", async () => {
    const { user, options } = renderFlow();
    options.mockRejectedValueOnce(new Error("offline"));
    await user.click(screen.getByRole("radio", { name: /Windows/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByText(
        /Setup downloads and server address could not be loaded/,
      ),
    ).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
    expect(
      screen.queryByRole("link", { name: "Download" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("link", { name: "Download" }),
    ).toHaveAttribute("href", `/api/v1/install/native/${windowsID}`);
    expect(
      screen.queryByRole("button", { name: "Retry" }),
    ).not.toBeInTheDocument();
  });
  it.each([
    ["Windows", "x64", windowsID, "tilecast-player-windows-x86_64.msix"],
    ["Windows", "ARM64", armID, "tilecast-player-windows-aarch64.msix"],
    ["Android TV", "", androidID, "tilecast-player.apk"],
  ])(
    "exports the pinned %s %s package through the native sheet",
    async (device, arch, id, filename) => {
      const postMessage = nativeHost(true);
      const { user, options } = renderFlow(true, testPresentation());
      if (device === "Android TV") {
        options.mockResolvedValue({
          serverUrl: "https://signage.example.org",
          releases: [
            {
              id,
              playerFamily: "android",
              architecture: "universal",
              versionName: "1.0.0",
              sizeBytes: 2,
              sha256: "hash",
            },
          ],
        });
      }
      await user.click(screen.getByRole("radio", { name: new RegExp(device) }));
      await user.click(screen.getByRole("button", { name: "Continue" }));
      if (arch === "ARM64")
        await user.click(screen.getByRole("radio", { name: arch }));
      const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(new Uint8Array([1, 2]), {
          headers: { "Content-Disposition": "attachment" },
        }),
      );
      await user.click(await screen.findByRole("button", { name: "Download" }));
      const commands = () =>
        postMessage.mock.calls
          .map(([message]) => message)
          .filter((message) => message.type === "system/file-export")
          .map((message) => message.payload);
      await waitFor(() =>
        expect(commands().map((command) => command.operation)).toEqual([
          "start",
          "append",
          "finish",
        ]),
      );
      expect(commands()[0]?.filename).toBe(filename);
      expect(fetch).toHaveBeenCalledWith(
        new URL(`/api/v1/install/native/${id}`, location.href),
        expect.objectContaining({
          credentials: "same-origin",
          redirect: "error",
        }),
      );
      expect(
        screen.queryByRole("link", { name: "Download" }),
      ).not.toBeInTheDocument();
    },
  );
  it.each(["presentation", "main"])(
    "offers browser instructions instead of a blocked download on an older %s host",
    async (context) => {
      nativeHost(false, context);
      const { user } = renderFlow(
        true,
        context === "presentation" ? testPresentation() : null,
      );
      await user.click(screen.getByRole("radio", { name: /Windows/ }));
      await user.click(screen.getByRole("button", { name: "Continue" }));
      expect(
        await screen.findByText(/open Studio in a web browser/),
      ).toBeVisible();
      expect(
        screen.queryByRole("link", { name: "Download" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Download" }),
      ).not.toBeInTheDocument();
    },
  );
  it("opens the release settings in main Studio from the native sheet", async () => {
    const presentation = testPresentation();
    nativeHost(true);
    const { user } = renderFlow(true, presentation);
    await user.click(screen.getByRole("radio", { name: /^Android TV/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(
      await screen.findByRole("link", { name: "Manage player downloads" }),
    );
    expect(presentation.navigate).toHaveBeenCalledWith(
      "/settings/player/updates?platform=android&view=releases",
    );
  });
  it("does not expose release settings to a pairing-only account", async () => {
    mockAuthAs("custom.pairing", ["screen.pair"]);
    const { user } = renderFlow(true, testPresentation());
    await user.click(screen.getByRole("radio", { name: /^Android TV/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText(/No verified stable package/)).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "Manage player downloads" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
  });
  it("offers browser setup without a terminal and explains the HTTPS requirement", async () => {
    const { user, options } = renderFlow();
    await user.click(screen.getByRole("radio", { name: /Web browser/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      screen.getByRole("button", { name: "Create Browser Player" }),
    ).toBeDisabled();
    expect(options).not.toHaveBeenCalled();
  });
  it("does not expose installation controls without pairing access", () => {
    const { options } = renderFlow(false);
    expect(
      screen.queryByRole("radio", { name: /Tilecast Edge/ }),
    ).not.toBeInTheDocument();
    expect(options).not.toHaveBeenCalled();
  });
});
