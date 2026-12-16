import { describe, expect, it } from "vitest";
import { probeH264, type Acceleration } from "./encoder";
import { LIVE_PROFILES, type LiveProfile } from "./tcls";

async function probe(
  works: (profile: LiveProfile, acceleration: Acceleration) => boolean,
) {
  const asked: string[] = [];
  const chosen = await probeH264(
    LIVE_PROFILES,
    async (profile, acceleration) => {
      asked.push(`${profile.maxWidth}x${profile.maxHeight}:${acceleration}`);
      return works(profile, acceleration);
    },
  );
  return { chosen: Object.fromEntries(chosen), asked };
}

describe("probeH264", () => {
  it("never offers 720p30, and offers 720p15 only from hardware", async () => {
    const all = await probe(() => true);
    expect(all.chosen).toEqual({
      "h264-720p15": "prefer-hardware",
      "h264-540p15": "prefer-hardware",
      "h264-540p10": "prefer-hardware",
    });
    const software = await probe(
      (_, acceleration) => acceleration === "prefer-software",
    );
    expect(software.chosen).toEqual({
      "h264-540p15": "prefer-software",
      "h264-540p10": "prefer-software",
    });
  });

  it("probes each size and acceleration once", async () => {
    const { asked } = await probe(
      (_, acceleration) => acceleration === "prefer-software",
    );
    expect(asked).toEqual([
      "1280x720:prefer-hardware",
      "960x540:prefer-hardware",
      "960x540:prefer-software",
    ]);
  });

  it("offers nothing when no encoder qualifies", async () => {
    expect((await probe(() => false)).chosen).toEqual({});
  });
});
