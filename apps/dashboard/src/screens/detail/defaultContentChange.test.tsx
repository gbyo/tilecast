// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { PlaylistAssignment } from "../../api/types";
import "../../i18n";
import { useDefaultContentChange } from "./defaultContentChange";

const SCREEN = "11111111-1111-4111-8111-111111111111";
const PLAYLIST = "33333333-3333-4333-8333-333333333333";

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const grouped = {
  screenId: SCREEN,
  groups: [{ id: "group-1", name: "Lobby displays" }],
} as unknown as PlaylistAssignment;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("default content scope", () => {
  it("asks for the group scope before the first default of a grouped screen", async () => {
    vi.spyOn(api, "screenGroup").mockResolvedValue({
      membershipCount: 3,
    } as never);
    const assign = vi
      .spyOn(api, "assignPlaylist")
      .mockResolvedValue({ ...grouped, playlistId: PLAYLIST });
    const hook = renderHook(
      () =>
        useDefaultContentChange({
          screenId: SCREEN,
          assignment: grouped,
          csrfToken: "csrf",
        }),
      { wrapper },
    );
    act(() =>
      hook.result.current.request({
        kind: "assignPlaylist",
        playlistId: PLAYLIST,
      }),
    );
    expect(hook.result.current.group?.name).toBe("Lobby displays");
    expect(hook.result.current.pending).not.toBeNull();
    expect(assign).not.toHaveBeenCalled();
    act(() =>
      hook.result.current.commit.mutate({
        kind: "assignPlaylist",
        playlistId: PLAYLIST,
      }),
    );
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
  });

  it("commits nothing before the assignment and its scope are known", () => {
    const assign = vi.spyOn(api, "assignPlaylist");
    const hook = renderHook(
      () => useDefaultContentChange({ screenId: SCREEN, csrfToken: "csrf" }),
      { wrapper },
    );
    act(() =>
      hook.result.current.request({
        kind: "assignPlaylist",
        playlistId: PLAYLIST,
      }),
    );
    expect(assign).not.toHaveBeenCalled();
    expect(hook.result.current.pending).toBeNull();
  });
});
