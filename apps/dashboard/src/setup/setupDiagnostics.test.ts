import { describe, expect, it } from "vitest";
import { redact, setupDiagnosticsSummary } from "./setupDiagnostics";

describe("setup diagnostics summary", () => {
  it("removes credentials, launch secrets and query strings", () => {
    const text = redact(
      "GET https://signage.example.org/player/launch?token=abc#k=1 failed; Authorization: Bearer tc_device_pub.secret; Pairing p0ll-s3cret; code=4F7KQ2",
    );
    expect(text).toContain(
      "https://signage.example.org/player/launch?[redacted]",
    );
    expect(text).not.toMatch(/abc|tc_device_|secret|p0ll|4F7KQ2/);
  });

  it("lists observations without addresses or account details", () => {
    const summary = setupDiagnosticsSummary({
      screen: {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Front desk",
        status: "online",
        platform: "edge",
        playerVersion: "0.27.0",
        screenWidth: 1920,
        screenHeight: 1080,
        lastKnownIp: "192.0.2.10",
      } as never,
      stages: [
        { id: "synchronized", state: "problem", reason: "activation_failed" },
      ],
      assignment: {
        manifestVersion: 4,
        lastSynchronizationError:
          "activation_trial_failed:renderer_crash url=https://cdn.example/x?sig=1",
      } as never,
      now: new Date("2026-12-12T10:00:00Z"),
    });
    expect(summary).toContain(
      "stage.synchronized: problem (activation_failed)",
    );
    expect(summary).toContain("server.manifestVersion: 4");
    expect(summary).toContain("https://cdn.example/x?[redacted]");
    expect(summary).not.toContain("192.0.2.10");
    expect(summary).not.toContain("Front desk");
    expect(summary).not.toContain("sig=1");
  });
});
