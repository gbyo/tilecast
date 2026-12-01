// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LivePreviewPanel } from "./LivePreviewPanel";
import type { PlayerHealth } from "../api/types";

const { screenMock, metadataMock, renewMock } = vi.hoisted(() => ({
  screenMock: vi.fn(),
  metadataMock: vi.fn(),
  renewMock: vi.fn(),
}));

vi.mock("../api/client", () => ({
  api: {
    screen: screenMock,
    screenPreview: metadataMock,
    renewScreenPreview: renewMock,
    screenPreviewImageUrl: (screenId: string, version: string) =>
      `/api/v1/screens/${screenId}/preview/image?v=${encodeURIComponent(version)}`,
  },
}));

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ status: { csrfToken: "csrf" } }),
}));

vi.mock("./LiveStreamDialog", () => ({
  LiveStreamDialog: () => null,
}));

const preview = {
  screenId: "screen-1",
  status: "available" as const,
  imageAvailable: true,
  capturedAt: "2026-09-06T03:50:00.000Z",
  updatedAt: "lease-1",
  playerVersion: "0.17.0",
  width: 640,
  height: 360,
  fileSize: 1024,
};

function renderPanel(onOpenHistory?: () => void, health?: PlayerHealth) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <LivePreviewPanel
        screenId="screen-1"
        onOpenHistory={onOpenHistory}
        health={health}
      />
    </QueryClientProvider>,
  );
  return { client, ...view };
}

beforeEach(() => {
  screenMock.mockResolvedValue({
    id: "screen-1",
    name: "Lobby",
    status: "online",
    playerVersion: "0.17.0",
  });
  metadataMock.mockResolvedValue(preview);
  renewMock.mockResolvedValue({
    active: true,
    captureIntervalSeconds: 20,
    captureNow: false,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("LivePreviewPanel", () => {
  it("proactively nudges an overdue preview without requiring a page reload", async () => {
    renderPanel();
    await screen.findByAltText("Current Tilecast output for Lobby");
    await waitFor(() => {
      expect(renewMock).toHaveBeenCalledWith("screen-1", false, "csrf");
    });
    expect(renewMock).toHaveBeenCalledWith("screen-1", true, "csrf");
  });

  it("opens snapshot history from the preview actions when provided", async () => {
    const onOpenHistory = vi.fn();
    renderPanel(onOpenHistory);

    fireEvent.click(
      await screen.findByRole("button", { name: "Snapshot history" }),
    );
    expect(onOpenHistory).toHaveBeenCalledTimes(1);
  });

  it("explains why an online player cannot capture a DRM display", async () => {
    metadataMock.mockResolvedValue({
      ...preview,
      status: "capture_error",
      imageAvailable: false,
      captureFailureStatus: "drm_display_unavailable",
    });
    renderPanel();
    expect(
      await screen.findByText(
        /check whether a desktop display manager is running/i,
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByText("DRM display unavailable")).toHaveLength(2);
    expect(
      screen.queryByAltText("Current Tilecast output for Lobby"),
    ).not.toBeInTheDocument();
  });

  it("shows current player health before a diagnostic preview capture arrives", async () => {
    metadataMock.mockResolvedValue({
      ...preview,
      status: "unavailable",
      imageAvailable: false,
    });
    renderPanel(undefined, {
      state: "renderer_unavailable",
      cause: "renderer_startup_failed",
    });
    expect(
      await screen.findByText("Check the renderer service logs on the player."),
    ).toBeInTheDocument();
  });

  it("keeps protected previews protected even if a renderer failure was reported", async () => {
    metadataMock.mockResolvedValue({
      ...preview,
      status: "unavailable",
      imageAvailable: false,
      captureFailureStatus: "sensitive_admin",
    });
    renderPanel(undefined, {
      state: "renderer_unavailable",
      cause: "renderer_startup_failed",
    });
    expect(
      await screen.findByText(
        "Preview is paused while a protected player screen is open.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Renderer failed to start"),
    ).not.toBeInTheDocument();
  });

  it("shows an image error and recovers only for a newer capture", async () => {
    const { client } = renderPanel();

    const image = await screen.findByAltText(
      "Current Tilecast output for Lobby",
    );
    fireEvent.error(image);
    expect(screen.getByText("Image unavailable")).toBeInTheDocument();

    client.setQueryData(["screen-preview", "screen-1"], {
      ...preview,
      updatedAt: "lease-2",
    });
    expect(screen.getByText("Image unavailable")).toBeInTheDocument();

    client.setQueryData(["screen-preview", "screen-1"], {
      ...preview,
      capturedAt: "2026-09-06T03:50:10.000Z",
      updatedAt: "lease-3",
    });

    const replacement = await screen.findByAltText(
      "Current Tilecast output for Lobby",
    );
    await waitFor(() => {
      expect(replacement.getAttribute("src")).toContain(
        encodeURIComponent("2026-09-06T03:50:10.000Z"),
      );
    });
    expect(screen.queryByText("Image unavailable")).not.toBeInTheDocument();
  });

  it("shows portrait still previews at their captured aspect ratio", async () => {
    const { client } = renderPanel();
    const image = await screen.findByAltText(
      "Current Tilecast output for Lobby",
    );
    client.setQueryData(["screen-preview", "screen-1"], {
      ...preview,
      width: 360,
      height: 640,
    });
    await waitFor(() =>
      expect(image.parentElement?.style.aspectRatio).toBe("360 / 640"),
    );
  });
});
