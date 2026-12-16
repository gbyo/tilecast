// @vitest-environment jsdom

import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chooseSetupScreen, useOnboardingState } from "./onboardingState";

const mocks = vi.hoisted(() => ({
  api: { settings: vi.fn(), updateSettings: vi.fn() },
}));

vi.mock("../api/client", () => ({ api: mocks.api }));
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ status: { csrfToken: "csrf" } }),
}));

const echo = (revision: number, values: Record<string, unknown>) =>
  Promise.resolve(document(revision + 1, values));

const LOBBY = "11111111-1111-4111-8111-111111111111";
const HALL = "22222222-2222-4222-8222-222222222222";

function document(revision: number, values: Record<string, unknown>) {
  return {
    schemaVersion: 1,
    revision,
    values,
    definitions: [],
    updatedAt: "2026-12-13T00:00:00Z",
  };
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("choosing the setup screen", () => {
  beforeEach(() => {
    mocks.api.settings.mockReset();
    mocks.api.updateSettings.mockReset();
  });

  it("keeps a confirmation another session recorded for the same screen", async () => {
    // This browser still shows Lobby; another session chose and confirmed Hall.
    mocks.api.settings
      .mockResolvedValueOnce(
        document(1, {
          "onboarding.screen_id": LOBBY,
          "onboarding.first_playback": "none",
        }),
      )
      .mockResolvedValue(
        document(2, {
          "onboarding.screen_id": HALL,
          "onboarding.first_playback": "confirmed",
        }),
      );
    mocks.api.updateSettings.mockImplementation(echo);
    const { result } = renderHook(() => useOnboardingState(), { wrapper });
    await waitFor(() => expect(result.current.screenId).toBe(LOBBY));

    await act(() => result.current.save(chooseSetupScreen(HALL)));

    expect(mocks.api.updateSettings).toHaveBeenCalledWith(
      2,
      { "onboarding.screen_id": HALL },
      "csrf",
    );
  });

  it("recomputes the change from the settings read after a conflict", async () => {
    const { ApiError } = await import("../api/errors");
    mocks.api.settings
      .mockResolvedValueOnce(document(1, { "onboarding.screen_id": LOBBY }))
      .mockResolvedValueOnce(document(1, { "onboarding.screen_id": LOBBY }))
      .mockResolvedValue(
        document(2, {
          "onboarding.screen_id": HALL,
          "onboarding.first_playback": "confirmed",
        }),
      );
    mocks.api.updateSettings
      .mockRejectedValueOnce(
        new ApiError("Conflict", 409, "settings_revision_conflict"),
      )
      .mockImplementation(echo);
    const { result } = renderHook(() => useOnboardingState(), { wrapper });
    await waitFor(() => expect(result.current.screenId).toBe(LOBBY));

    await act(() => result.current.save(chooseSetupScreen(HALL)));

    expect(mocks.api.updateSettings).toHaveBeenNthCalledWith(
      1,
      1,
      {
        "onboarding.screen_id": HALL,
        "onboarding.first_playback": "none",
      },
      "csrf",
    );
    expect(mocks.api.updateSettings).toHaveBeenLastCalledWith(
      2,
      { "onboarding.screen_id": HALL },
      "csrf",
    );
  });
});
