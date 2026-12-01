// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { authStatusFor } from "../test/capabilities";
import { ScreenFleetTable } from "../components/ScreenFleetTable";
import type { WireScreenPreview as ScreenPreviewMetadata } from "../api/domains/screens";
import { i18n } from "../i18n";
import { toast } from "../components/ui/toast";
import type { PowerAssistResults, Screen } from "../api/types";
import { canManageScreens } from "../data/screens";
import {
  autostartSummary,
  autostartWarning,
  formatPlayerCapabilities,
  formatReportedStatus,
  reportsAutostart,
  reliabilityCapabilityWarning,
  resolveScreenDetail,
  ScreenGridCard,
  ScreenListContent,
  StatusLabel,
  zeroTouchReadiness,
} from "./ScreensPage";

const t = i18n.getFixedT("en", "screens");

describe("reliability status display", () => {
  it("formats reported status values without rendering response objects", () => {
    expect(formatReportedStatus("needs_attention", t)).toBe("needs attention");
    expect(formatReportedStatus(" ", t)).toBe("Not reported");
    expect(formatReportedStatus(undefined, t)).toBe("Not reported");
    expect(formatReportedStatus({ id: "player-1", name: "Lobby" }, t)).toBe(
      "Not reported",
    );
  });

  it("summarizes reported player capabilities in sorted order", () => {
    expect(
      formatPlayerCapabilities(
        {
          "display.volume": { version: 1, provider: "ddc_ci" },
          "display.power": { version: 1, provider: "hdmi_cec" },
        },
        t,
      ),
    ).toBe("display.power@1 (hdmi_cec), display.volume@1 (ddc_ci)");
    expect(formatPlayerCapabilities(undefined, t)).toBe("Not reported");
    expect(formatPlayerCapabilities({}, t)).toBe("Not reported");
    expect(
      formatPlayerCapabilities(
        { "display.power": { version: 1 } } as unknown as Record<
          string,
          { version: number; provider: string }
        >,
        t,
      ),
    ).toBe("Not reported");
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("screen management", () => {
  it("restricts pairing and credential management by role", () => {
    expect(canManageScreens(authStatusFor("owner"))).toBe(true);
    expect(canManageScreens(authStatusFor("administrator"))).toBe(true);
    expect(canManageScreens(authStatusFor("editor"))).toBe(false);
    expect(canManageScreens(authStatusFor("viewer"))).toBe(false);
  });

  it("shows a useful empty state and pairing action to administrators", () => {
    render(
      <MemoryRouter>
        <ScreenListContent screens={[]} loading={false} canManage />
      </MemoryRouter>,
    );
    expect(
      screen.getByRole("heading", { name: "No screens paired" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Pair screen" })).toHaveAttribute(
      "href",
      "/screens/pair",
    );
  });

  it("explains restrictions in the viewer empty state", () => {
    render(
      <MemoryRouter>
        <ScreenListContent screens={[]} loading={false} canManage={false} />
      </MemoryRouter>,
    );
    expect(
      screen.queryByRole("link", { name: "Pair your first screen" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("An Owner or Administrator can approve new screens."),
    ).toBeInTheDocument();
  });

  it("renders status with text rather than color alone", () => {
    render(<StatusLabel status="revoked" />);
    expect(screen.getByText("Pairing revoked")).toBeInTheDocument();
  });

  it("renders an unknown status instead of crashing on incomplete data", () => {
    render(<StatusLabel status={null as unknown as Screen["status"]} />);
    expect(screen.getByText("Unknown")).toBeInTheDocument();
  });

  it("keeps long fleet statuses inside a sized table column", () => {
    const item = {
      id: "screen-recent",
      name: "Library TV with a long screen name",
      description: "",
      location: "Edgewood Middle School",
      platform: "linux",
      playerVersion: "0.17.0",
      screenWidth: 1920,
      screenHeight: 1080,
      enabled: true,
      pairedAt: new Date().toISOString(),
      lastContactAt: new Date().toISOString(),
      status: "recent",
      hasActiveCredential: true,
    } as Screen;

    render(
      <MemoryRouter>
        <ScreenFleetTable
          screens={[item]}
          canManage={false}
          selectedIds={new Set()}
          csrfToken=""
          showLocation={false}
          onSelectionChange={vi.fn()}
        />
      </MemoryRouter>,
    );

    const table = screen.getByRole("table");
    expect(table).toHaveClass("table-fixed", "min-w-[59rem]");
    expect(
      screen.queryByRole("columnheader", { name: "Location" }),
    ).not.toBeInTheDocument();

    const status = screen.getByText("Recently online");
    expect(status.closest("td")).toHaveClass("w-[10rem]");
  });

  it("uses the dashboard record when detail data is incomplete", () => {
    const listed = {
      id: "screen-1",
      name: "Lobby",
      status: "online",
    } as Screen;
    const detail = {
      ...listed,
      name: "Lobby display",
      status: null as unknown as Screen["status"],
    };

    expect(resolveScreenDetail(detail, listed)).toMatchObject({
      name: "Lobby display",
      status: "online",
    });
    expect(resolveScreenDetail(undefined, listed)).toBe(listed);
  });

  it("renders live device status and accessible screen links", () => {
    // The table view is the desktop layout; narrow screens always get cards.
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(min-width: 1024px)",
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const item: Screen = {
      id: "screen-1",
      name: "Lobby",
      description: "",
      location: "Main entrance",
      platform: "android-tv",
      deviceManufacturer: "Google",
      deviceModel: "ADT-3",
      androidVersion: "14",
      playerVersion: "0.2.0",
      screenWidth: 1920,
      screenHeight: 1080,
      density: 2,
      locale: "en-US",
      timezone: "UTC",
      enabled: true,
      pairedAt: new Date().toISOString(),
      lastContactAt: new Date().toISOString(),
      status: "online",
      hasActiveCredential: true,
    };
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter>
          <ScreenListContent screens={[item]} loading={false} canManage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const table = within(screen.getByRole("table"));
    const link = table.getByRole("link", { name: /Lobby/ });
    expect(link).toHaveAttribute("href", "/screens/screen-1");
    // Only the screen name is a link. Device metadata sits outside the anchor so
    // location, platform, and resolution are not presented as separate targets.
    expect(link).toHaveTextContent("Lobby");
    expect(link).not.toHaveTextContent("android-tv");
    expect(link).not.toHaveTextContent("1920×1080");
    const row = screen.getByRole("row", { name: /Lobby/ });
    expect(within(row).getByText("Online")).toBeInTheDocument();
    expect(within(row).getByText(/1920×1080/)).toBeInTheDocument();
  });

  it("archives a screen from the fleet action menu with explicit confirmation", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(min-width: 1024px)",
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const revoke = vi.spyOn(api, "revokeScreen").mockResolvedValue();
    const item = {
      id: "screen-1",
      name: "Lobby",
      description: "",
      location: "Main entrance",
      platform: "android-tv",
      deviceManufacturer: "Google",
      deviceModel: "ADT-3",
      playerVersion: "0.2.0",
      screenWidth: 1920,
      screenHeight: 1080,
      enabled: true,
      pairedAt: new Date().toISOString(),
      lastContactAt: new Date().toISOString(),
      status: "online",
      hasActiveCredential: true,
    } as Screen;

    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter>
          <ScreenListContent
            screens={[item]}
            loading={false}
            canManage
            csrfToken="csrf"
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const interaction = userEvent.setup();
    await interaction.click(
      screen.getByRole("button", { name: "Actions for Lobby" }),
    );
    await interaction.click(
      await screen.findByRole("menuitem", { name: "Archive screen…" }),
    );

    expect(
      screen.getByRole("alertdialog", { name: "Archive Lobby?" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "This removes the screen from the active fleet, revokes its player pairing, and preserves its history. The player must be paired again to return.",
      ),
    ).toBeInTheDocument();

    await interaction.click(
      screen.getByRole("button", { name: "Archive screen" }),
    );
    await waitFor(() =>
      expect(revoke).toHaveBeenCalledWith(
        "screen-1",
        "Archived in Tilecast Studio",
        "csrf",
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
  });

  it("states group health as plain text and flags attention only when there is some", () => {
    const base = {
      description: "",
      location: "Main entrance",
      locationId: "loc-1",
      platform: "android-tv",
      enabled: true,
      hasActiveCredential: true,
    };
    const healthy = {
      ...base,
      id: "screen-1",
      name: "Lobby",
      status: "online",
    };
    const lost = { ...base, id: "screen-2", name: "Hall", status: "offline" };
    const renderList = (items: Screen[]) =>
      render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <MemoryRouter>
            <ScreenListContent screens={items} loading={false} canManage />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    const { unmount } = renderList([healthy as Screen]);
    const calm = screen.getByText("1 screen").closest("p");
    expect(calm).toHaveTextContent(/^1 screen\s*·\s*1 online$/);
    expect(calm).not.toHaveTextContent("attention");
    // Normal metadata is text, not a pill.
    expect(calm?.querySelector('[data-slot="badge"]')).toBeNull();
    unmount();

    renderList([healthy as Screen, lost as Screen]);
    expect(screen.getByText("2 screens").closest("p")).toHaveTextContent(
      /^2 screens\s*·\s*1 online\s*·\s*1 needs attention$/,
    );
  });

  it("requests a fresh preview for a visible grid card and shows its age", async () => {
    const capturedAt = new Date(Date.now() - 65_000).toISOString();
    const item = {
      id: "screen-1",
      name: "Lobby",
      location: "Main entrance",
      screenWidth: 1920,
      screenHeight: 1080,
      status: "online",
      lastContactAt: new Date().toISOString(),
    } as Screen;
    const renew = vi.spyOn(api, "renewScreenPreview").mockResolvedValue({
      active: true,
      captureIntervalSeconds: 20,
      captureNow: true,
    });
    vi.spyOn(api, "screenPreview").mockResolvedValue({
      screenId: item.id,
      status: "available",
      capturedAt,
      imageAvailable: true,
      updatedAt: capturedAt,
    });
    class ImmediateIntersectionObserver {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.callback(
          [{ isIntersecting: true, target } as IntersectionObserverEntry],
          this,
        );
      }
      readonly scrollMargin = "";
      disconnect() {}
      unobserve() {}
      takeRecords() {
        return [];
      }
      readonly root = null;
      readonly rootMargin = "0px";
      readonly thresholds = [0];
    }
    vi.stubGlobal("IntersectionObserver", ImmediateIntersectionObserver);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ScreenGridCard
            screen={item}
            csrfToken="csrf-token"
            selected={false}
            canManage={false}
            showLocation
            onSelect={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(renew).toHaveBeenCalledWith(item.id, true, "csrf-token"),
    );
    expect(
      await screen.findByLabelText("Snapshot captured 1m ago"),
    ).toBeInTheDocument();
    expect(
      screen.getByAltText("Latest preview from Lobby"),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Lobby" })).toHaveAttribute(
      "href",
      "/screens/screen-1",
    );
    expect(screen.getByRole("link", { name: "Open Lobby" })).toHaveAttribute(
      "href",
      "/screens/screen-1",
    );
    const interaction = userEvent.setup();
    await interaction.click(
      screen.getByRole("button", { name: "Actions for Lobby" }),
    );
    expect(
      await screen.findByRole("menuitem", { name: "Open screen" }),
    ).toBeTruthy();
  });

  describe("preview freshness rail", () => {
    const seconds = (value: number) =>
      new Date(Date.now() - value * 1_000).toISOString();

    async function renderCard(
      status: Screen["status"],
      preview: Partial<ScreenPreviewMetadata>,
    ) {
      const item = {
        id: "screen-rail",
        name: "Atrium",
        screenWidth: 1920,
        screenHeight: 1080,
        status,
        lastContactAt: new Date().toISOString(),
      } as Screen;
      vi.spyOn(api, "renewScreenPreview").mockResolvedValue({
        active: true,
        captureIntervalSeconds: 20,
        captureNow: true,
      });
      vi.spyOn(api, "screenPreview").mockResolvedValue({
        screenId: item.id,
        status: "available",
        imageAvailable: true,
        ...preview,
      } as ScreenPreviewMetadata);
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          constructor(
            private readonly callback: IntersectionObserverCallback,
          ) {}
          observe(target: Element) {
            this.callback(
              [{ isIntersecting: true, target } as IntersectionObserverEntry],
              this as unknown as IntersectionObserver,
            );
          }
          disconnect() {}
          unobserve() {}
          takeRecords() {
            return [];
          }
        },
      );
      const { container } = render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <MemoryRouter>
            <ScreenGridCard
              screen={item}
              csrfToken="csrf-token"
              selected={false}
              canManage={false}
              showLocation
              onSelect={vi.fn()}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await waitFor(() =>
        expect(api.screenPreview).toHaveBeenCalledWith(item.id),
      );
      // The rail renders from the first frame; wait for the metadata to settle.
      await waitFor(() =>
        expect(
          screen.queryByLabelText("Loading preview"),
        ).not.toBeInTheDocument(),
      );
      const rail = container.querySelector(".screen-preview-rail");
      expect(rail).toHaveAttribute("aria-hidden", "true");
      return rail as HTMLElement;
    }

    it.each([
      ["fresh", 20, "online", "none"],
      ["aging", 80, "online", "aging"],
      ["late aging", 115, "online", "aging"],
      ["old", 150, "online", "overdue"],
    ] as const)(
      "marks a %s capture as %s",
      async (_name, age, status, expected) => {
        const capturedAt = seconds(age);
        const rail = await renderCard(status, {
          capturedAt,
          updatedAt: capturedAt,
        });
        expect(rail).toHaveAttribute("data-state", expected);
        expect(screen.getByLabelText(/^Snapshot captured/)).toBeInTheDocument();
        expect(rail).not.toHaveAttribute("role");
      },
    );

    it("goes straight to the failure state for an explicit capture error", async () => {
      const capturedAt = seconds(10);
      const rail = await renderCard("online", {
        status: "capture_error",
        capturedAt,
        updatedAt: capturedAt,
      });
      expect(rail).toHaveAttribute("data-state", "error");
      expect(screen.getByText("Capture error")).toBeInTheDocument();
      expect(
        screen.getByAltText("Latest preview from Atrium"),
      ).toBeInTheDocument();
    });

    it("names a capture error that has no image", async () => {
      const rail = await renderCard("online", {
        status: "capture_error",
        imageAvailable: false,
      });
      expect(rail).toHaveAttribute("data-state", "error");
      expect(screen.getByText("Capture error")).toBeInTheDocument();
      expect(screen.queryByText("Preview unavailable")).not.toBeInTheDocument();
    });

    it("names the DRM startup failure while the player remains online", async () => {
      const rail = await renderCard("online", {
        status: "capture_error",
        imageAvailable: false,
        captureFailureStatus: "drm_display_unavailable",
      });
      expect(rail).toHaveAttribute("data-state", "error");
      expect(screen.getByText("DRM display unavailable")).toBeInTheDocument();
      expect(screen.queryByText("Capture error")).not.toBeInTheDocument();
    });

    it("does not treat an unavailable preview as a failure", async () => {
      const rail = await renderCard("online", {
        status: "unavailable",
        imageAvailable: false,
        captureFailureStatus: "sensitive_screen",
      });
      expect(rail).toHaveAttribute("data-state", "none");
      expect(screen.getByText("Preview unavailable")).toBeInTheDocument();
      expect(screen.queryByText("Capture error")).not.toBeInTheDocument();
    });

    it.each(["offline", "disabled", "revoked"] as const)(
      "stays still for a %s player even when its last capture is old",
      async (status) => {
        const capturedAt = seconds(600);
        const rail = await renderCard(status, {
          capturedAt,
          updatedAt: capturedAt,
        });
        expect(rail).toHaveAttribute("data-state", "none");
      },
    );
  });

  it("moves screens to a location without resending their map positions", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(min-width: 1024px)",
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const updateScreen = vi
      .spyOn(api, "updateScreen")
      .mockResolvedValue({} as Screen);
    const item = {
      id: "screen-1",
      name: "Lobby",
      description: "",
      location: "Main entrance",
      mapPositionOverride: { latitude: 34.157, longitude: -82.027 },
      platform: "android-tv",
      status: "online",
      enabled: true,
      hasActiveCredential: true,
    } as Screen;
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter>
          <ScreenListContent screens={[item]} loading={false} canManage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const interaction = userEvent.setup();
    await interaction.click(
      screen.getByRole("checkbox", { name: "Select Lobby" }),
    );
    await interaction.click(
      screen.getByRole("button", { name: "Move to location" }),
    );
    await waitFor(() => expect(updateScreen).toHaveBeenCalledTimes(1));
    // A position another editor saved after this list loaded must survive.
    expect(updateScreen.mock.calls[0]?.[1]).not.toHaveProperty(
      "mapPositionOverride",
    );
  });

  it("reports a partial location move, refreshes, and keeps failures selected", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(min-width: 1024px)",
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const updateScreen = vi
      .spyOn(api, "updateScreen")
      .mockImplementation((id) =>
        id === "screen-2"
          ? Promise.reject(new Error("boom"))
          : Promise.resolve({} as Screen),
      );
    const notice = vi.spyOn(toast, "add").mockReturnValue("toast-id");
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const items = [
      { id: "screen-1", name: "Lobby" },
      { id: "screen-2", name: "Hallway" },
    ].map(
      (item) =>
        ({
          ...item,
          description: "",
          platform: "android-tv",
          status: "online",
          enabled: true,
          hasActiveCredential: true,
        }) as Screen,
    );
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter>
          <ScreenListContent
            screens={items}
            loading={false}
            canManage
            onRefresh={onRefresh}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const interaction = userEvent.setup();
    await interaction.click(
      screen.getByRole("checkbox", { name: "Select Lobby" }),
    );
    await interaction.click(
      screen.getByRole("checkbox", { name: "Select Hallway" }),
    );
    await interaction.click(
      screen.getByRole("button", { name: "Move to location" }),
    );
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    expect(updateScreen).toHaveBeenCalledTimes(2);
    expect(notice).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        title:
          "Moved 1 of 2 screens. The others could not be moved and are still selected so you can try again.",
      }),
    );
    expect(
      screen.getByRole("checkbox", { name: "Select Lobby" }),
    ).not.toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Select Hallway" }),
    ).toBeChecked();
  });

  it("keeps card selection separate from navigation links", async () => {
    const item = {
      id: "screen-2",
      name: "Hallway",
      screenWidth: 1920,
      screenHeight: 1080,
      status: "online",
      lastContactAt: new Date().toISOString(),
    } as Screen;
    const onSelect = vi.fn();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    class SilentIntersectionObserver {
      observe() {}
      disconnect() {}
      unobserve() {}
      takeRecords() {
        return [];
      }
      readonly root = null;
      readonly rootMargin = "0px";
      readonly thresholds = [0];
    }
    vi.stubGlobal("IntersectionObserver", SilentIntersectionObserver);

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ScreenGridCard
            screen={item}
            csrfToken=""
            selected={false}
            canManage
            showLocation
            onSelect={onSelect}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const checkbox = screen.getByRole("checkbox", { name: "Select Hallway" });
    expect(checkbox.closest("a")).toBeNull();
    const interaction = userEvent.setup();
    checkbox.focus();
    await interaction.keyboard(" ");
    expect(onSelect).toHaveBeenCalledWith(true);
  });

  it("does not confuse requested Managed Kiosk with effective capability", () => {
    expect(
      reliabilityCapabilityWarning(
        {
          configuredMode: "managed_kiosk",
          effectiveMode: "standard",
          powerAssist: {
            deviceSleep: "untested",
            tvStandby: "untested",
            deviceWake: "untested",
            tvWake: "untested",
            inputSelection: "untested",
            tilecastStartup: "untested",
          },
        },
        t,
      ),
    ).toContain("not confirmed");
  });

  it("reports zero-touch readiness only after every safeguard is verified", () => {
    const powerAssist: PowerAssistResults = {
      deviceSleep: "untested",
      tvStandby: "untested",
      deviceWake: "untested",
      tvWake: "untested",
      inputSelection: "untested",
      tilecastStartup: "untested",
    };
    expect(
      zeroTouchReadiness(
        {
          commissioningState: "complete",
          accessibilityServiceState: "enabled",
          bootLaunchVerified: true,
          immersiveModeActive: true,
          keepScreenOn: true,
          cachedFallbackAvailable: true,
          updateReadiness: "ready",
          safeMode: false,
          powerAssist,
        },
        t,
      ),
    ).toBe("Ready");
    expect(
      zeroTouchReadiness(
        {
          commissioningState: "complete",
          accessibilityServiceState: "disabled",
          powerAssist,
        },
        t,
      ),
    ).toBe("Partially ready");
    expect(
      zeroTouchReadiness(
        {
          commissioningState: "complete",
          accessibilityServiceState: "unsupported",
          bootLaunchVerified: true,
          immersiveModeActive: true,
          keepScreenOn: true,
          cachedFallbackAvailable: false,
          updateReadiness: "ready",
          safeMode: false,
          powerAssist,
        },
        t,
      ),
    ).toBe("Partially ready");
    expect(
      zeroTouchReadiness(
        {
          commissioningState: "complete",
          accessibilityServiceState: "enabled",
          bootLaunchVerified: true,
          immersiveModeActive: true,
          keepScreenOn: true,
          cachedFallbackAvailable: false,
          updateReadiness: "ready",
          safeMode: false,
          powerAssist,
        },
        t,
      ),
    ).toBe("Ready");
  });

  it("separates an installed autostart unit from one verified at boot", () => {
    const powerAssist: PowerAssistResults = {
      deviceSleep: "untested",
      tvStandby: "untested",
      deviceWake: "untested",
      tvWake: "untested",
      inputSelection: "untested",
      tilecastStartup: "untested",
    };
    expect(
      autostartSummary(
        {
          autostartState: "installed",
          autostartTarget: "graphical-session.target",
          bootLaunchVerified: false,
          powerAssist,
        },
        t,
      ),
    ).toBe("Installed · graphical-session.target · not yet seen at boot");
    expect(
      autostartSummary(
        {
          autostartState: "installed",
          autostartTarget: "graphical-session.target",
          bootLaunchVerified: true,
          powerAssist,
        },
        t,
      ),
    ).toContain("verified at boot");
    expect(
      autostartSummary({ autostartState: "not_installed", powerAssist }, t),
    ).toBe("Not installed");
    expect(
      autostartSummary(
        {
          autostartState: "unsupported",
          autostartError: "player is not running as a managed AppImage",
          powerAssist,
        },
        t,
      ),
    ).toContain("managed AppImage");
    // A device whose probe failed is not the same as a device that reports
    // nothing, and the difference is what the operator has to act on.
    expect(
      autostartSummary(
        {
          autostartState: "unknown",
          autostartError: "EACCES /home/kiosk/.config",
          powerAssist,
        },
        t,
      ),
    ).toBe("Could not determine · EACCES /home/kiosk/.config");
    expect(autostartSummary({ powerAssist }, t)).toBe("Not reported");
  });

  it("hides Linux autostart controls for players that do not report it", () => {
    const powerAssist: PowerAssistResults = {
      deviceSleep: "untested",
      tvStandby: "untested",
      deviceWake: "untested",
      tvWake: "untested",
      inputSelection: "untested",
      tilecastStartup: "untested",
    };
    // Android, and Linux players predating autostart support.
    expect(
      reportsAutostart({ commissioningState: "complete", powerAssist }),
    ).toBe(false);
    expect(
      reportsAutostart({ autostartState: "not_installed", powerAssist }),
    ).toBe(true);
  });

  it("warns about the gaps the player cannot close by itself", () => {
    const powerAssist: PowerAssistResults = {
      deviceSleep: "untested",
      tvStandby: "untested",
      deviceWake: "untested",
      tvWake: "untested",
      inputSelection: "untested",
      tilecastStartup: "untested",
    };
    expect(
      autostartWarning({ autostartState: "not_installed", powerAssist }, t),
    ).toContain("will not return on its own");
    // default.target without lingering does not survive logout, and enabling
    // lingering needs root — so it has to be said, not silently tolerated.
    expect(
      autostartWarning(
        {
          autostartState: "installed",
          autostartTarget: "default.target",
          autostartLingerEnabled: false,
          powerAssist,
        },
        t,
      ),
    ).toContain("enable-linger");
    expect(
      autostartWarning({ autostartState: "needs_attention", powerAssist }, t),
    ).toContain("not report it as enabled");
    // A failed probe carries its own reason, and must not read as healthy.
    expect(
      autostartWarning(
        {
          autostartState: "unknown",
          autostartError: "EACCES /home/kiosk/.config",
          powerAssist,
        },
        t,
      ),
    ).toContain("EACCES /home/kiosk/.config");
    expect(
      autostartWarning(
        {
          autostartState: "installed",
          autostartTarget: "graphical-session.target",
          autostartLingerEnabled: false,
          powerAssist,
        },
        t,
      ),
    ).toBeUndefined();
    // Android screens never see an autostart warning.
    expect(
      autostartWarning({ commissioningState: "complete", powerAssist }, t),
    ).toBe(undefined);
  });
});
