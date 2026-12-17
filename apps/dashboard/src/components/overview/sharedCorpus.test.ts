// The Server's fleet and Overview projections run the same rules for native
// clients. These corpora hold both implementations to the same answers.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { Schedule } from "../../api/types";
import { summarizeFleet } from "./attention";
import { schedule, screen } from "./fixtures";
import { deriveRecap, type RecapIncidents, type RecapPlayback } from "./recap";
import { upcomingChanges } from "./upcoming";

function corpus<T>(name: string): { cases: T[] } {
  return JSON.parse(
    readFileSync(
      resolve(__dirname, "../../../../../packages/api-schema/operations", name),
      "utf8",
    ),
  ) as { cases: T[] };
}

type RecapCase = {
  name: string;
  input: {
    total: number;
    online: number;
    attentionCount: number;
    incidents: RecapIncidents;
    playback: { healthy: number; impaired: number; measured: number } | null;
  };
  expected: {
    kind: string;
    online: number;
    total: number;
    attention: { kind: "none" | "exact" | "atLeast"; count: number };
  } | null;
};

describe("overview recap corpus", () => {
  const { cases } = corpus<RecapCase>("overview-recap.json");
  it("has cases", () => expect(cases.length).toBeGreaterThan(0));
  it.each(cases.map((testCase) => [testCase.name, testCase] as const))(
    "%s",
    (_, { input, expected }) => {
      const summary = summarizeFleet(
        Array.from({ length: input.total }, (_, index) =>
          screen({
            id: `s${index}`,
            status: index < input.online ? "online" : "offline",
          }),
        ),
      );
      const playback: RecapPlayback = input.playback
        ? { state: "ready", ...input.playback }
        : { state: "unavailable" };
      const recap = deriveRecap({
        summary,
        attentionCount: input.attentionCount,
        incidents: input.incidents,
        playback,
      });
      if (!expected) {
        expect(recap).toBeNull();
        return;
      }
      expect(recap?.kind).toBe(expected.kind);
      if (!recap) return;
      switch (recap.kind) {
        case "singleScreen":
          expect(recap.online).toBe(expected.online === 1);
          expect(recap.needsAttention).toBe(expected.attention.kind !== "none");
          break;
        case "singleScreenHealthyPlayback":
        case "singleScreenNoHealthyPlayback":
          break;
        case "allOnlineHealthyPlayback":
        case "allOnlineNoHealthyPlayback":
          expect(recap.total).toBe(expected.total);
          break;
        default:
          expect(recap.online).toBe(expected.online);
          expect(recap.total).toBe(expected.total);
          expect(recap.attention).toEqual(
            expected.attention.kind === "none"
              ? { kind: "none" }
              : expected.attention,
          );
      }
    },
  );
});

type UpcomingCase = {
  name: string;
  now: string;
  defaultTimezone: string;
  limit: number;
  schedules: (Partial<Schedule> & { id: string })[];
  expected: { scheduleId: string; at: string; kind: "starts" | "ends" }[];
};

describe("upcoming changes corpus", () => {
  const { cases } = corpus<UpcomingCase>("upcoming-changes.json");
  it("has cases", () => expect(cases.length).toBeGreaterThan(0));
  it.each(cases.map((testCase) => [testCase.name, testCase] as const))(
    "%s",
    (_, testCase) => {
      const schedules = testCase.schedules.map((input) =>
        schedule(
          Object.fromEntries(
            Object.entries(input).map(([key, value]) => [
              key,
              value ?? undefined,
            ]),
          ) as Partial<Schedule>,
        ),
      );
      const changes = upcomingChanges(
        schedules,
        new Date(testCase.now),
        testCase.defaultTimezone,
        testCase.limit,
      );
      expect(
        changes.map((change) => ({
          scheduleId: change.schedule.id,
          at: change.at.toISOString().replace(".000Z", "Z"),
          kind: change.kind,
        })),
      ).toEqual(testCase.expected);
    },
  );
});
