// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { builtinCapabilities } from "../test/capabilities";
import { AddScreenFlow } from "./AddScreenFlow";

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: { csrfToken: "csrf", capabilities: builtinCapabilities("owner") },
  }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const edgeID = "550e8400-e29b-41d4-a716-446655440000";
const windowsID = "550e8400-e29b-41d4-a716-446655440001";
const armID = "550e8400-e29b-41d4-a716-446655440002";

function renderFlow(canManage = true) {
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
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AddScreenFlow
          canManage={canManage}
          onClose={vi.fn()}
          onOpenScreen={vi.fn()}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), options, edge };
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
      await screen.findByText("https://signage.example.org"),
    ).toBeInTheDocument();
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
  it("uses the signed Edge bootstrap and hides desktop/Legacy until explicitly expanded", async () => {
    const { user, options, edge } = renderFlow();
    await user.click(screen.getByRole("radio", { name: /Tilecast Edge/ }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      await screen.findByText("Dedicated display only"),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/install-edge\.sh.*sudo bash/),
    ).toBeVisible();
    expect(edge).toHaveBeenCalledTimes(1);
    expect(options).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("link", { name: "Download" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Continue with Linux Legacy" }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", {
        name: "Desktop or Legacy Linux (advanced)",
      }),
    );
    expect(
      await screen.findByRole("link", { name: "Continue with Linux Legacy" }),
    ).toHaveAttribute("href", "https://tilecast.org/players/install-linux/");
    expect(
      screen.getByText(/Desktop-session support in Edge is not available/),
    ).toBeVisible();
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
