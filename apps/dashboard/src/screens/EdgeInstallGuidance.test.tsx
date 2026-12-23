// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { EdgeInstallGuidance } from "./EdgeInstallGuidance";

const access = vi.hoisted(() => ({ releaseManagement: false }));
vi.mock("../auth/capabilities", () => ({
  useCapabilities: () => ({ can: () => access.releaseManagement }),
}));
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ status: { csrfToken: "csrf" } }),
}));

const release = {
  releaseId: "5568c529-d9dd-4c82-9bf3-aafe8217bd2a",
  architecture: "x86_64" as const,
  versionName: "0.27.0",
  versionCode: 2700099,
};
const armRelease = { ...release, architecture: "aarch64" as const };
const legacyPlayer = {
  id: "legacy-screen",
  platform: "linux",
  playerFamily: "electron-linux" as const,
  deviceManufacturer: "Intel",
  deviceModel: "NUC",
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  access.releaseManagement = false;
});

function mount(
  player?: React.ComponentProps<typeof EdgeInstallGuidance>["screen"],
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <EdgeInstallGuidance screen={player} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

it("loads and copies an install command from the Server's public origin when expanded", async () => {
  const lookup = vi.spyOn(api, "edgeInstallAvailability").mockResolvedValue({
    serverUrl: "https://player-network.example",
    releases: [release],
  });
  const user = userEvent.setup();
  const copy = vi.spyOn(navigator.clipboard, "writeText");
  mount();
  expect(lookup).not.toHaveBeenCalled();
  await user.click(
    screen.getByRole("button", { name: "Install a Linux Player" }),
  );
  expect(
    await screen.findByText("Cached Stable releases: x86_64 · 0.27.0"),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Copy command" }));
  expect(copy).toHaveBeenCalledWith(
    "curl --disable --globoff --proto '=https' -fsS 'https://player-network.example/install-edge.sh' | sudo bash",
  );
});

it("keeps a long HTTPS migration command exact when displayed and copied", async () => {
  const serverUrl = `https://${"a".repeat(63)}.signage.example.org:8443`;
  vi.spyOn(api, "edgeInstallAvailability").mockResolvedValue({
    serverUrl,
    releases: [release],
  });
  const user = userEvent.setup();
  mount({ ...legacyPlayer, playerArchitecture: "x86_64" });
  await user.click(
    screen.getByRole("button", { name: "Upgrade to Tilecast Edge" }),
  );
  const command = `curl --disable --globoff --proto '=https' -fsS '${serverUrl}/install-edge.sh' | sudo bash -s -- --migrate`;
  expect(await screen.findByText(command)).toHaveTextContent(command);
  await user.click(screen.getByRole("button", { name: "Copy command" }));
  expect(await navigator.clipboard.readText()).toBe(command);
});

it("offers cache management only to the role with release access", async () => {
  vi.spyOn(api, "edgeInstallAvailability").mockResolvedValue({
    serverUrl: "https://player-network.example",
    releases: [],
  });
  const user = userEvent.setup();
  mount();
  await user.click(
    screen.getByRole("button", { name: "Install a Linux Player" }),
  );
  expect(await screen.findByText(/Ask an administrator/)).toBeVisible();
  expect(screen.queryByRole("link", { name: /release library/ })).toBeNull();
  cleanup();
  access.releaseManagement = true;
  // Nothing could be fetched, for example on an offline installation.
  const prepare = vi.spyOn(api, "prepareSetupPlayer").mockResolvedValue({
    state: "unavailable",
    downloadedBytes: 0,
    sizeBytes: 0,
  });
  mount();
  await user.click(
    screen.getByRole("button", { name: "Install a Linux Player" }),
  );
  expect(
    await screen.findByRole("link", { name: /release library/ }),
  ).toHaveAttribute(
    "href",
    "/settings/player/updates?platform=edge&view=releases",
  );
  // The machine's CPU is unknown, so both Edge builds are requested.
  expect(prepare.mock.calls.map(([device]) => device)).toEqual([
    { playerFamily: "edge", architecture: "x86_64" },
    { playerFamily: "edge", architecture: "aarch64" },
  ]);
});

it("fetches Edge for a new installation and then shows the command", async () => {
  access.releaseManagement = true;
  const lookup = vi
    .spyOn(api, "edgeInstallAvailability")
    .mockResolvedValueOnce({
      serverUrl: "https://player-network.example",
      releases: [],
    })
    .mockResolvedValue({
      serverUrl: "https://player-network.example",
      releases: [release, armRelease],
    });
  const downloading = {
    state: "preparing" as const,
    downloadedBytes: 1024 * 1024,
    sizeBytes: 4 * 1024 * 1024,
  };
  vi.spyOn(api, "prepareSetupPlayer").mockResolvedValue(downloading);
  const progress = vi
    .spyOn(api, "setupPreparation")
    .mockResolvedValueOnce(downloading)
    .mockResolvedValueOnce(downloading)
    .mockResolvedValue({ state: "ready", downloadedBytes: 0, sizeBytes: 0 });
  const user = userEvent.setup();
  mount();
  await user.click(
    screen.getByRole("button", { name: "Install a Linux Player" }),
  );
  expect(await screen.findByText(/2 MiB of 8 MiB/)).toBeVisible();
  expect(screen.queryByRole("link", { name: /release library/ })).toBeNull();
  expect(
    await screen.findByText(/install-edge\.sh/, {}, { timeout: 5000 }),
  ).toBeVisible();
  expect(progress).toHaveBeenCalled();
  expect(lookup.mock.calls.length).toBeGreaterThan(1);
});

it("retries a failed lookup and requires a trusted script for private IPv4 HTTP migration", async () => {
  vi.spyOn(api, "edgeInstallAvailability")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({
      serverUrl: "http://192.168.1.10:8080",
      releases: [release],
    });
  const user = userEvent.setup();
  mount({
    ...legacyPlayer,
    playerArchitecture: "x86_64",
  });
  await user.click(
    screen.getByRole("button", { name: "Upgrade to Tilecast Edge" }),
  );
  expect(
    await screen.findByText("Could not check Edge releases."),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(
    await screen.findByText(/Do not run a script downloaded over HTTP/),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
  expect(screen.queryByText(/sudo bash/)).toBeNull();
  expect(screen.getByText(/reconnect during settlement/)).toBeVisible();
  expect(screen.getByText(/Hardware compatibility is unknown/)).toBeVisible();
});

it.each([
  "http://[fd00::10]:8080",
  "http://[::1]:8080",
  "http://203.0.113.10",
  "http://172.32.0.1",
  "http://example.org",
])(
  "does not offer an installer for unsupported HTTP origin %s",
  async (serverUrl) => {
    vi.spyOn(api, "edgeInstallAvailability").mockResolvedValue({
      serverUrl,
      releases: [release],
    });
    const user = userEvent.setup();
    mount();
    await user.click(
      screen.getByRole("button", { name: "Install a Linux Player" }),
    );
    expect(
      await screen.findByText(/This Server URL is not supported/),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
    expect(screen.queryByText(/sudo bash/)).toBeNull();
  },
);

it.each([
  "http://10.0.0.10",
  "http://172.16.0.10",
  "http://172.31.0.10",
  "http://169.254.1.10",
  "http://127.0.0.1",
  "http://localhost",
  "http://tilecast.local",
  "http://tilecast.localhost",
])(
  "offers trusted-transfer guidance without a root command for %s",
  async (serverUrl) => {
    vi.spyOn(api, "edgeInstallAvailability").mockResolvedValue({
      serverUrl,
      releases: [release],
    });
    const user = userEvent.setup();
    mount();
    await user.click(
      screen.getByRole("button", { name: "Install a Linux Player" }),
    );
    expect(
      await screen.findByText(/Do not run a script downloaded over HTTP/),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
    expect(screen.queryByText(/sudo bash/)).toBeNull();
  },
);

it.each(["electron-linux" as const, undefined])(
  "requires host confirmation for migration with unreported architecture (%s)",
  async (playerFamily) => {
    vi.spyOn(api, "edgeInstallAvailability").mockResolvedValue({
      serverUrl: "https://player-network.example",
      releases: [armRelease],
    });
    const user = userEvent.setup();
    mount({ ...legacyPlayer, playerFamily });
    await user.click(
      screen.getByRole("button", { name: "Upgrade to Tilecast Edge" }),
    );
    expect(
      await screen.findByText("Cached Stable releases: aarch64 · 0.27.0"),
    ).toBeVisible();
    expect(
      screen.getByText(/Availability depends on this computer/),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();

    const architecture = screen.getByRole("combobox", {
      name: "Select host architecture",
    });
    await user.selectOptions(architecture, "x86_64");
    expect(
      screen.getByText(/There is no cached Stable Edge release/),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();

    await user.selectOptions(architecture, "aarch64");
    expect(screen.getByRole("button", { name: "Copy command" })).toBeVisible();
    expect(screen.getByText(/sudo bash -s -- --migrate/)).toBeVisible();
  },
);

it("does not let a cached ARM release enable migration for a reported x86 host", async () => {
  vi.spyOn(api, "edgeInstallAvailability").mockResolvedValue({
    serverUrl: "https://player-network.example",
    releases: [armRelease],
  });
  const user = userEvent.setup();
  mount({ ...legacyPlayer, playerArchitecture: "x86_64" });
  await user.click(
    screen.getByRole("button", { name: "Upgrade to Tilecast Edge" }),
  );
  expect(
    await screen.findByText(/There is no cached Stable Edge release/),
  ).toBeVisible();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
});

it("fetches the missing Edge build when the other one is cached", async () => {
  access.releaseManagement = true;
  vi.spyOn(api, "edgeInstallAvailability").mockResolvedValue({
    serverUrl: "https://player-network.example",
    releases: [release],
  });
  const prepare = vi.spyOn(api, "prepareSetupPlayer").mockResolvedValue({
    state: "failed",
    downloadedBytes: 0,
    sizeBytes: 0,
  });
  const user = userEvent.setup();
  mount();
  await user.click(
    screen.getByRole("button", { name: "Install a Linux Player" }),
  );
  expect(
    await screen.findByText("Cached Stable releases: x86_64 · 0.27.0"),
  ).toBeVisible();
  // A failed ARM download stays retryable next to the cached x86 build.
  expect(await screen.findByRole("button", { name: "Retry" })).toBeVisible();
  expect(prepare.mock.calls.map(([device]) => device)).toEqual([
    { playerFamily: "edge", architecture: "aarch64" },
  ]);
});

it("keeps the fresh install wildcard for ARM-only caches over HTTPS", async () => {
  vi.spyOn(api, "edgeInstallAvailability").mockResolvedValue({
    serverUrl: "https://[fd00::10]:8443",
    releases: [armRelease],
  });
  const user = userEvent.setup();
  mount();
  await user.click(
    screen.getByRole("button", { name: "Install a Linux Player" }),
  );
  expect(
    await screen.findByText("Cached Stable releases: aarch64 · 0.27.0"),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Copy command" })).toBeVisible();
  expect(
    screen.getByText(/https:\/\/\[fd00::10\]:8443\/install-edge.sh/),
  ).toBeVisible();
  expect(screen.queryByRole("combobox")).toBeNull();
});
