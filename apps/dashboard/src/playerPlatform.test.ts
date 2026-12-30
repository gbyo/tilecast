import { describe, expect, it } from "vitest";
import { i18n } from "./i18n";
import {
  isAndroidScreen,
  normalizePlayerFamily,
  normalizePlayerPlatform,
  screenFleetPlatform,
  screenMatchesFleetPlatform,
  screenPlatformFamily,
  screenPlayerLabel,
  screenUpdateTab,
} from "./playerPlatform";

describe("Browser Player platform boundary", () => {
  it("recognizes Browser screens without falling back to Android", () => {
    expect(screenPlatformFamily("browser")).toBe("browser");
    expect(isAndroidScreen("browser")).toBe(false);
  });

  it("excludes Browser screens from all native update tabs", () => {
    expect(screenUpdateTab({ platform: "browser" })).toBeUndefined();
    expect(
      screenUpdateTab({ platform: "browser", playerFamily: "android" }),
    ).toBeUndefined();
    expect(
      screenUpdateTab({ platform: "android", playerFamily: "browser" }),
    ).toBeUndefined();
    expect(screenUpdateTab({ platform: "fire-tv" })).toBe("android");
    expect(screenUpdateTab({ platform: "linux", playerFamily: "edge" })).toBe(
      "edge",
    );
  });

  it("does not admit Browser into native release contracts", () => {
    expect(normalizePlayerPlatform("browser")).toBeUndefined();
    expect(normalizePlayerFamily("browser")).toBeUndefined();
  });
});

describe("Player display labels", () => {
  const t = i18n.getFixedT("en", "screens");

  it.each([
    { platform: "macos" },
    { platform: "macos", playerFamily: "macos" },
    { platform: "macos", playerFamily: "android" },
  ])(
    "lists macOS in the fleet without Android controls or update eligibility (%j)",
    (screen) => {
      expect(screenPlatformFamily(screen.platform)).toBe("macos");
      expect(isAndroidScreen(screen.platform)).toBe(false);
      expect(screenPlayerLabel(screen, t)).toBe("macOS");
      expect(screenMatchesFleetPlatform("macos", screen)).toBe(true);
      expect(screenMatchesFleetPlatform("android", screen)).toBe(false);
      expect(screenUpdateTab(screen)).toBeUndefined();
    },
  );

  it("keeps an explicit future Linux family distinct from Edge and Legacy", () => {
    const future = { platform: "linux", playerFamily: "future-linux" };
    expect(screenPlayerLabel(future, t)).toBe("future-linux");
    expect(screenFleetPlatform(future)).toBe("other");
    expect(screenMatchesFleetPlatform("electron-linux", future)).toBe(false);
    expect(screenUpdateTab(future)).toBeUndefined();
  });

  it("keeps existing Linux and TV filters usable", () => {
    const edge = { platform: "linux", playerFamily: "edge" };
    const legacy = { platform: "linux" };
    expect(screenMatchesFleetPlatform("linux", edge)).toBe(true);
    expect(screenMatchesFleetPlatform("linux", legacy)).toBe(true);
    expect(screenMatchesFleetPlatform("electron-linux", legacy)).toBe(true);
    expect(screenMatchesFleetPlatform("edge", legacy)).toBe(false);
    expect(screenFleetPlatform({ platform: "fire-tv" })).toBe("fire-tv");
    expect(
      screenFleetPlatform({ platform: "google-tv", playerFamily: "android" }),
    ).toBe("google-tv");
  });

  it("distinguishes Tilecast Edge from the legacy Electron Linux Player", () => {
    expect(
      screenPlayerLabel({ platform: "linux", playerFamily: "edge" }, t),
    ).toBe("Tilecast Edge");
    expect(
      screenPlayerLabel(
        { platform: "linux", playerFamily: "electron-linux" },
        t,
      ),
    ).toBe("Linux Player (Legacy · retired)");
  });

  it("treats Linux Players without a reported family as legacy", () => {
    expect(screenPlayerLabel({ platform: "linux" }, t)).toBe(
      "Linux Player (Legacy · retired)",
    );
  });
});
