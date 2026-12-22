// The Server's Overview projection recommends the same things for native
// clients. This corpus holds both implementations to the same answers.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { BackupList, ContentHealthReport } from "../api/types";
import type { AttentionItem } from "../components/overview/attention";
import { screen } from "../components/overview/fixtures";
import { deriveGuidance } from "./model";

type GuidanceCase = {
  name: string;
  now: string;
  screens: {
    id: string;
    enabled: boolean;
    hasActiveCredential: boolean;
    playerFamily: string | null;
    platform: string;
    contacted: boolean;
    nowPlayingName: string | null;
    nowPlayingType: string | null;
    syncGroupId: string | null;
  }[];
  updates:
    { screenId: string; releaseId: string | null; status: string }[] | null;
  backups: {
    running: boolean;
    lastSuccessful: { id: string; createdAt: string } | null;
    nextRunAt: string | null;
  } | null;
  unassignedScreenIds: string[] | null;
  attention: { screenId: string; reasons: AttentionItem["reasons"] }[];
  insecure: boolean;
  canManage: boolean;
  canAssign: boolean;
  canUpdate: boolean;
  canActivity: boolean;
  groupCount: number | null;
  expected: {
    id: string;
    studioPath: string;
    count?: number;
    subject: string;
  }[];
};

const { cases } = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../../../packages/api-schema/operations/guidance.json",
    ),
    "utf8",
  ),
) as { cases: GuidanceCase[] };

describe("guidance corpus", () => {
  it("has cases", () => expect(cases.length).toBeGreaterThan(0));
  it.each(cases.map((testCase) => [testCase.name, testCase] as const))(
    "%s",
    (_, testCase) => {
      const screens = testCase.screens.map((item) =>
        screen({
          id: item.id,
          enabled: item.enabled,
          hasActiveCredential: item.hasActiveCredential,
          playerFamily: item.playerFamily ?? undefined,
          platform: item.platform,
          lastContactAt: item.contacted ? "2026-12-16T11:59:00Z" : undefined,
          nowPlayingName: item.nowPlayingName ?? undefined,
          nowPlayingType: (item.nowPlayingType ?? undefined) as never,
          syncGroupId: item.syncGroupId ?? undefined,
        }),
      );
      const backups = testCase.backups
        ? ({
            currentJob: testCase.backups.running ? { id: "job" } : undefined,
            lastSuccessful: testCase.backups.lastSuccessful ?? undefined,
            schedule: { nextRunAt: testCase.backups.nextRunAt ?? undefined },
          } as unknown as BackupList)
        : undefined;
      const contentHealth = testCase.unassignedScreenIds
        ? ({
            unassignedScreens: testCase.unassignedScreenIds.map((id) => ({
              id,
            })),
          } as unknown as ContentHealthReport)
        : undefined;
      const items = deriveGuidance({
        screens,
        updates: testCase.updates?.map((update) => ({
          ...update,
          releaseId: update.releaseId ?? undefined,
        })) as never,
        backups,
        contentHealth,
        attention: testCase.attention.map((item) => ({
          screen: screens.find((candidate) => candidate.id === item.screenId)!,
          reasons: item.reasons,
        })),
        insecure: testCase.insecure,
        canManage: testCase.canManage,
        canAssign: testCase.canAssign,
        canUpdate: testCase.canUpdate,
        canActivity: testCase.canActivity,
        groupCount: testCase.groupCount ?? undefined,
        now: Date.parse(testCase.now),
      });
      expect(
        items.map(({ id, path, count, subject }) => ({
          id,
          studioPath: path,
          ...(count ? { count } : {}),
          subject,
        })),
      ).toEqual(testCase.expected);
    },
  );
});
