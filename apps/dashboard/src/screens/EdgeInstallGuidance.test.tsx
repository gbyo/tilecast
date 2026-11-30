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

const release = {
  releaseId: "5568c529-d9dd-4c82-9bf3-aafe8217bd2a",
  architecture: "x86_64" as const,
  versionName: "0.27.0",
  versionCode: 2700099,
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
    "curl --proto '=https' -fsS 'https://player-network.example/install-edge.sh' | sudo bash",
  );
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
});

it("retries a failed lookup and explains HTTP migration and settlement", async () => {
  vi.spyOn(api, "edgeInstallAvailability")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({
      serverUrl: "http://192.168.1.10:8080",
      releases: [release],
    });
  const user = userEvent.setup();
  mount({
    platform: "linux",
    playerFamily: "electron-linux",
    playerArchitecture: "x86_64",
    deviceManufacturer: "Intel",
    deviceModel: "NUC",
  });
  await user.click(
    screen.getByRole("button", { name: "Upgrade to Tilecast Edge" }),
  );
  expect(
    await screen.findByText("Could not check Edge releases."),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(
    await screen.findByText(
      "sudo bash ./install-edge.sh --server 'http://192.168.1.10:8080' --migrate",
    ),
  ).toBeVisible();
  expect(screen.getByText(/reconnect during settlement/)).toBeVisible();
  expect(screen.getByText(/Hardware compatibility is unknown/)).toBeVisible();
});
