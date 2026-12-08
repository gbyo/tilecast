/**
 * Migrations of a version 6 package manifest: what a package takes over from
 * an earlier version of itself. This file mirrors `go/package/migrations.go`;
 * the fixtures in `testdata/manifests/` run through both.
 */
import { z } from "zod";
import { MAX_FEED_PROVIDER_ID_LENGTH } from "./feeds.ts";

/** The released service that created a package's managed presentation. */
export const MANAGED_PRESENTATION_SERVICE = "managed-presentations.manage";

export function migrationsSchema(rangePattern: RegExp) {
  return z
    .strictObject({
      managedPresentation: z
        .strictObject({
          dataSource: z
            .string()
            .min(1)
            .max(MAX_FEED_PROVIDER_ID_LENGTH)
            .describe(
              "The Data Source provider of the legacy managed Data Source, an identity of this package.",
            ),
          feed: z.string().describe("The declared feed that takes the data."),
          fromVersions: z
            .string()
            .max(128)
            .regex(rangePattern, "must be a version range such as <2.0.0")
            .optional()
            .describe(
              "The installed package versions the migration applies to. Omit for every earlier version.",
            ),
        })
        .describe(
          "Hand the data of the legacy managed presentation to a feed. The legacy Widget and Playlist keep their IDs and stay read-only.",
        ),
    })
    .describe(
      "Content this version takes over from an earlier version (version 6).",
    );
}

type MigrationManifest = {
  apiVersion: number;
  packageId: string;
  capabilities?: { services?: readonly { id: string }[] };
  feeds?: readonly { id: string }[];
  migrations?: {
    managedPresentation?: { dataSource: string; feed: string };
  };
};

/** Problems of the migrations of one manifest, beyond the JSON shape. */
export function migrationProblems(
  manifest: MigrationManifest,
): { path: (string | number)[]; message: string }[] {
  const migrations = manifest.migrations;
  if (migrations === undefined) return [];
  if (manifest.apiVersion < 6) {
    return [
      { path: ["migrations"], message: "migrations require apiVersion 6" },
    ];
  }
  const migration = migrations.managedPresentation;
  if (migration === undefined) {
    return [
      {
        path: ["migrations"],
        message: "migrations must declare managedPresentation",
      },
    ];
  }
  const problems: { path: (string | number)[]; message: string }[] = [];
  const path = ["migrations", "managedPresentation"];
  if (
    migration.dataSource === manifest.packageId ||
    !migration.dataSource.startsWith(`${manifest.packageId}.`)
  ) {
    problems.push({
      path: [...path, "dataSource"],
      message: "must be a Data Source identity of this package",
    });
  }
  if (!(manifest.feeds ?? []).some((feed) => feed.id === migration.feed)) {
    problems.push({
      path: [...path, "feed"],
      message: `"${migration.feed}" is not a declared feed`,
    });
  }
  if (
    (manifest.capabilities?.services ?? []).some(
      (grant) => grant.id === MANAGED_PRESENTATION_SERVICE,
    )
  ) {
    problems.push({
      path: ["capabilities", "services"],
      message: `a package that migrates its managed presentation cannot request ${MANAGED_PRESENTATION_SERVICE}`,
    });
  }
  return problems;
}
