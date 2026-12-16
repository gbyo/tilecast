// The Server serves Studio's navigation catalog to native clients that have
// not loaded Studio (GET /api/v1/navigation). It reads a manifest built from
// the same route metadata, plugin contributions, and translations that this
// Studio renders, so there is one source of destinations. This test is the
// generator: it fails when the committed manifest is out of date, and
// `npm run studio-navigation:generate` rewrites it.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { studioRoutes } from "@/App";
import { SUPPORTED_LANGUAGES } from "@/i18n/languages";
import { studioPlugins } from "@/plugin-host/discovery";
import { collectSecondaryNavItems } from "@/plugin-host/secondaryNav";
import {
  collectNavigationDestinations,
  pluginDestinationId,
  studioNavigationGroups,
} from "./studioNavigation";

const here = dirname(fileURLToPath(import.meta.url));
const repository = resolve(here, "../../../..");
const manifestPath = resolve(
  repository,
  "apps/server/internal/studionav/manifest.json",
);

type Messages = Record<string, unknown>;

function readJSON(path: string): Messages | undefined {
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as Messages)
    : undefined;
}

function lookup(messages: Messages | undefined, key: string) {
  let value: unknown = messages;
  for (const part of key.split(".")) {
    if (typeof value !== "object" || value === null) return undefined;
    value = (value as Messages)[part];
  }
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** A label in every supported language. English is required. */
function labels(read: (language: string) => Messages | undefined, key: string) {
  const english = lookup(read("en"), key);
  if (!english) throw new Error(`no English navigation label for ${key}`);
  const out: Record<string, string> = {};
  for (const language of SUPPORTED_LANGUAGES) {
    const value = lookup(read(language), key);
    // A missing translation falls back to English on the Server, as it
    // does in Studio, so the manifest leaves it out.
    if (value && (language === "en" || value !== english)) out[language] = value;
  }
  return out;
}

const coreMessages = (language: string) =>
  readJSON(
    resolve(repository, `apps/dashboard/src/locales/${language}/navigation.json`),
  );

function buildManifest() {
  const destinations = collectNavigationDestinations(studioRoutes);
  const plugins = studioPlugins();
  const contributions = collectSecondaryNavItems(
    plugins,
    destinations.map((destination) => destination.to),
  );
  return {
    schemaVersion: 1,
    languages: [...SUPPORTED_LANGUAGES],
    groups: studioNavigationGroups.map((group) => ({
      id: group.id,
      placement: group.placement,
      ...("labelKey" in group
        ? { labels: labels(coreMessages, group.labelKey) }
        : {}),
    })),
    destinations: destinations.map((destination) => ({
      id: destination.id,
      group: destination.group,
      path: destination.to,
      icon: destination.icon,
      order: destination.order,
      placement: destination.mobilePlacement ?? "more",
      requirement: destination.requirement.map((group) => [...group]),
      labels: labels(coreMessages, destination.labelKey),
    })),
    pluginItems: contributions.map(({ pluginId, item }) => {
      const dir = plugins.find((plugin) => plugin.id === pluginId)?.dir;
      const messages = (language: string) =>
        readJSON(
          resolve(repository, `plugins/${dir}/studio/locales/${language}.json`),
        );
      return {
        id: pluginDestinationId(pluginId, item.id),
        pluginId,
        path: item.to,
        icon: item.iconToken ?? "plugin",
        order: 500,
        // Studio decides this item's visibility with its own query, so the
        // Server leaves it out and the live Studio catalog adds it.
        studioVisibility: item.visibility !== undefined,
        labels: labels(messages, item.labelKey),
      };
    }),
  };
}

describe("Server navigation manifest", () => {
  it("matches Studio's route metadata and translations", () => {
    const manifest = `${JSON.stringify(buildManifest(), null, 2)}\n`;
    if (process.env.UPDATE_NAVIGATION_MANIFEST === "1") {
      writeFileSync(manifestPath, manifest);
    }
    const committed = existsSync(manifestPath)
      ? readFileSync(manifestPath, "utf8")
      : "";
    expect(
      committed,
      "apps/server/internal/studionav/manifest.json is out of date: run npm run studio-navigation:generate",
    ).toBe(manifest);
  });
});
