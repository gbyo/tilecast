/**
 * Feeds of a version 6 package manifest: the datasets a package publishes
 * with `feeds.publish@1`. This file mirrors `go/package/feeds.go`; the
 * fixtures in `testdata/manifests/` run through both.
 */
import { configFieldsSchema } from "@tilecast/config-schema";
import { z } from "zod";

/** The service grant a package publishes its feeds through. */
export const FEED_SERVICE = "feeds.publish";

export const MAX_FEEDS = 8;
export const MAX_FEED_FIELDS = 16;
export const MIN_FEED_REFRESH_SECONDS = 60;
export const MAX_FEED_REFRESH_SECONDS = 604800;
export const MAX_FEED_VALUE_LENGTH = 4096;
export const MAX_FEED_VERSION = 999;
/** Bounds "<package id>.<feed id>", the Data Source provider identity. */
export const MAX_FEED_PROVIDER_ID_LENGTH = 80;
/** The longest time one publication of an installed package stays valid. */
export const MAX_FEED_VALIDITY_HOURS = 72;

/** The controls a feed field may use: typed scalars only. */
export const FEED_CONTROLS = [
  "text",
  "multiline_text",
  "select",
  "number",
  "integer",
  "boolean",
  "date",
  "datetime",
  "url",
] as const;

export const feedIdPattern = /^[a-z][a-z0-9_]{0,39}$/;
const feedFieldKeyPattern = /^[a-z][A-Za-z0-9_]{0,63}$/;

export const feedSchema = z
  .strictObject({
    id: z
      .string()
      .regex(feedIdPattern, "must be a lowercase identity such as screens")
      .describe("Stable feed identity within the package."),
    version: z
      .number()
      .int()
      .min(1)
      .max(MAX_FEED_VERSION)
      .describe("The feed version. A change to the fields is a new version."),
    title: z
      .string()
      .min(1)
      .max(80)
      .describe("The Data Source name that operators see."),
    description: z.string().min(1).max(280).optional(),
    expectedRefreshSeconds: z
      .number()
      .int()
      .min(MIN_FEED_REFRESH_SECONDS)
      .max(MAX_FEED_REFRESH_SECONDS)
      .describe(
        "How often the package publishes. Content Health reports a dataset with no publication for twice this time.",
      ),
    fields: configFieldsSchema("package")
      .min(1)
      .max(MAX_FEED_FIELDS)
      .describe("The typed scalar fields of one record."),
  })
  .describe(
    "One dataset the package publishes. It is one Data Source of the organization with the provider <package id>.<feed id>.",
  );

type FeedManifest = {
  apiVersion: number;
  packageId: string;
  runtime?: unknown;
  capabilities?: { services?: readonly { id: string }[] };
  feeds?: readonly z.output<typeof feedSchema>[];
};

/** Problems of the feeds of one manifest, beyond the JSON shape. */
export function feedProblems(
  manifest: FeedManifest,
): { path: (string | number)[]; message: string }[] {
  const problems: { path: (string | number)[]; message: string }[] = [];
  const add = (path: (string | number)[], message: string) =>
    problems.push({ path: ["feeds", ...path], message });
  const feeds = manifest.feeds;
  const granted = (manifest.capabilities?.services ?? []).some(
    (grant) => grant.id === FEED_SERVICE,
  );
  if (manifest.apiVersion < 6) {
    if (feeds !== undefined) add([], "feeds require apiVersion 6");
    if (granted) {
      problems.push({
        path: ["capabilities", "services"],
        message: `the ${FEED_SERVICE} service grant requires apiVersion 6`,
      });
    }
    return problems;
  }
  if (feeds === undefined) {
    if (granted) {
      problems.push({
        path: ["capabilities", "services"],
        message: `the ${FEED_SERVICE} service grant requires at least one feed`,
      });
    }
    return problems;
  }
  if (!manifest.runtime) add([], "feeds require a runtime module");
  if (!granted) add([], `feeds require the ${FEED_SERVICE} service grant`);
  const seen = new Set<string>();
  feeds.forEach((feed, index) => {
    if (seen.has(feed.id)) add([index, "id"], "feed ids must be unique");
    seen.add(feed.id);
    const provider = `${manifest.packageId}.${feed.id}`;
    if (provider.length > MAX_FEED_PROVIDER_ID_LENGTH) {
      add(
        [index, "id"],
        `feed "${feed.id}" has a Data Source provider identity "${provider}" longer than ${MAX_FEED_PROVIDER_ID_LENGTH} characters`,
      );
    }
    // A Data Source provider starts with a letter, so a package whose ID
    // starts with a digit cannot declare feeds.
    if (!/^[a-z]/.test(provider)) {
      add(
        [index, "id"],
        `feed "${feed.id}" has a Data Source provider identity "${provider}"; feeds need a package id that starts with a lowercase letter`,
      );
    }
    feed.fields.forEach((field, at) => {
      const path = [index, "fields", at];
      if (!feedFieldKeyPattern.test(field.key)) {
        add(
          path,
          `feed "${feed.id}" field key "${field.key}" must start with a lowercase letter and hold letters, digits, and underscores`,
        );
      }
      if (field.label.trim() === "" || field.label.length > 80) {
        add(
          path,
          `feed "${feed.id}" field "${field.key}" label must be 1 to 80 characters`,
        );
      }
      if (!(FEED_CONTROLS as readonly string[]).includes(field.control)) {
        add(
          path,
          `feed "${feed.id}" field "${field.key}" uses control "${field.control}"; a feed field is ${FEED_CONTROLS.join(", ")}`,
        );
      }
      if (field.default !== undefined && field.default !== null) {
        add(
          path,
          `feed "${feed.id}" field "${field.key}" has a default; a publication supplies every value`,
        );
      }
      const length = field.maxLength ?? 0;
      if (
        (field.control === "text" || field.control === "multiline_text") &&
        (length < 1 || length > MAX_FEED_VALUE_LENGTH)
      ) {
        add(
          path,
          `feed "${feed.id}" field "${field.key}" needs a maxLength of 1 to ${MAX_FEED_VALUE_LENGTH}`,
        );
      }
    });
  });
  return problems;
}
