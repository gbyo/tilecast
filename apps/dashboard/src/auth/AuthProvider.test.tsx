// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { memo } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { AuthStatus } from "../api/types";
import { AuthProvider, useAuth } from "./AuthProvider";

describe("AuthProvider context", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("does not notify consumers for an unrelated parent render", async () => {
    const signedOut: AuthStatus = {
      setupRequired: false,
      authenticated: false,
    };
    vi.spyOn(api, "authStatus").mockResolvedValue(signedOut);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const seen = vi.fn<(value: ReturnType<typeof useAuth>) => void>();
    const Consumer = memo(function Consumer() {
      seen(useAuth());
      return null;
    });
    const view = (label: string) => (
      <QueryClientProvider client={client}>
        <div aria-label={label}>
          <AuthProvider>
            <Consumer />
          </AuthProvider>
        </div>
      </QueryClientProvider>
    );
    const { rerender } = render(view("first"));
    await waitFor(() =>
      expect(seen).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: signedOut, isLoading: false }),
      ),
    );
    const initial = seen.mock.lastCall![0];
    const count = seen.mock.calls.length;

    rerender(view("second"));

    expect(seen).toHaveBeenCalledTimes(count);
    await act(async () => {
      client.setQueryData<AuthStatus>(["auth", "status"], {
        ...signedOut,
        authenticated: true,
        csrfToken: "new-csrf",
      });
    });
    await waitFor(() =>
      expect(seen).toHaveBeenLastCalledWith(
        expect.objectContaining({
          status: expect.objectContaining({
            authenticated: true,
            csrfToken: "new-csrf",
          }),
        }),
      ),
    );
    expect(seen.mock.lastCall![0]).not.toBe(initial);
  });
});
