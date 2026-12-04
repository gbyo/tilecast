import { describe, it, expect } from "vitest";
import { screen } from "../components/overview/fixtures";
import { deriveGuidance, legacyScreen } from "./model";
import type { BackupList, ContentHealthReport } from "../api/types";

const base = {
  screens: [],
  attention: [],
  insecure: false,
  canManage: true,
  canAssign: true,
  canUpdate: true,
  canActivity: true,
  now: Date.parse("2026-12-04T00:00:00Z"),
};
describe("Studio guidance", () => {
  it("does not classify Edge, unknown families, or a newly enrolled Linux player as Legacy", () => {
    expect(
      legacyScreen(screen({ platform: "linux", playerFamily: "edge" })),
    ).toBe(false);
    expect(
      legacyScreen(screen({ platform: "linux", playerFamily: "future" })),
    ).toBe(false);
    expect(
      legacyScreen(screen({ platform: "linux", lastContactAt: undefined })),
    ).toBe(false);
    expect(legacyScreen(screen({ platform: "linux" }))).toBe(true);
    expect(legacyScreen(screen({ platform: "linux", enabled: false }))).toBe(
      false,
    );
  });
  it("uses the device migration flow for one screen and the filtered fleet for multiple", () => {
    const a = screen({ id: "a", platform: "linux" });
    const b = screen({
      id: "b",
      platform: "linux",
      playerFamily: "electron-linux",
    });
    expect(deriveGuidance({ ...base, screens: [a] })[0]).toMatchObject({
      id: "legacy",
      count: 1,
      path: "/screens/a?panel=diagnostics&section=device",
    });
    expect(deriveGuidance({ ...base, screens: [b, a] })[0]).toMatchObject({
      id: "legacy",
      count: 2,
      subject: "a,b",
      path: "/screens?platform=electron-linux",
    });
  });
  it("only recommends available updates for accessible enabled screens", () => {
    const screens = [screen({ id: "a" }), screen({ id: "b", enabled: false })];
    const updates = [
      { screenId: "a", releaseId: "r1", status: "available" as const },
      { screenId: "b", status: "available" as const },
      { screenId: "hidden", status: "available" as const },
    ];
    expect(deriveGuidance({ ...base, screens, updates })).toEqual([
      {
        id: "updates",
        path: "/settings/player/updates",
        count: 1,
        subject: "a:r1",
      },
    ]);
    expect(
      deriveGuidance({ ...base, screens, updates, canUpdate: false }),
    ).toEqual([]);
  });
  it("uses real backup and assignment data and never treats unknown data as a fault", () => {
    const backups: BackupList = { backups: [], recentJobs: [], schedule: {} };
    const contentHealth: ContentHealthReport = {
      staleSources: [],
      expiringAssets: [],
      emptyPlaylists: [],
      unassignedScreens: [{ id: "a", name: "Lobby" }],
      thresholds: { staleSourceHours: 12, expiringMediaDays: 7 },
      generatedAt: "2026-12-04",
    };
    expect(deriveGuidance({ ...base, screens: [screen({ id: "a" })] })).toEqual(
      [],
    );
    expect(
      deriveGuidance({
        ...base,
        screens: [screen({ id: "a" })],
        backups,
        contentHealth,
      }).map((x) => x.id),
    ).toEqual(["backups", "unassigned"]);
    expect(
      deriveGuidance({
        ...base,
        screens: [screen({ id: "a" })],
        contentHealth,
        canAssign: false,
      }),
    ).toEqual([]);
  });
  it("offers grouping only for multiple matching assigned screens when no groups exist", () => {
    const screens = [
      screen({ id: "a", nowPlayingName: "News" }),
      screen({ id: "b", nowPlayingName: "News" }),
    ];
    expect(
      deriveGuidance({ ...base, screens, groupCount: 0 })[0],
    ).toMatchObject({ id: "groups", count: 2 });
    expect(deriveGuidance({ ...base, screens, groupCount: 1 })).toEqual([]);
  });
});
