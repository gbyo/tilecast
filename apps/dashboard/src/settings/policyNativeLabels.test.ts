// The Server builds the native Player settings of the iOS app from its
// settings registry. Their grouping and translations come from this
// Studio's Player settings editor, through the manifest
// apps/server/internal/settings/native_labels.gen.json, so there is one
// grouping and one set of translations. This test is the generator: it
// fails when the committed manifest is out of date, and
// `npm run player-settings:generate` rewrites it.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LANGUAGES } from "@/i18n/languages";
import { dedicatedPolicyKeys, policyGroups } from "./policyGroups";
import { descriptions, enumLabels } from "./settingDisplay";

const here = dirname(fileURLToPath(import.meta.url));
const repository = resolve(here, "../../../..");
const manifestPath = resolve(
  repository,
  "apps/server/internal/settings/native_labels.gen.json",
);
const registryPath = resolve(
  repository,
  "apps/server/internal/settings/registry.go",
);

type Messages = Record<string, unknown>;

function readJSON(path: string): Messages | undefined {
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as Messages)
    : undefined;
}

function lookup(messages: Messages | undefined, path: string[]) {
  let value: unknown = messages;
  for (const part of path) {
    if (typeof value !== "object" || value === null) return undefined;
    value = (value as Messages)[part];
  }
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

const settings = (language: string) =>
  readJSON(
    resolve(repository, `apps/dashboard/src/locales/${language}/settings.json`),
  );

/**
 * A text in every supported language: the translation, else the English
 * fallback that Studio renders. Only English and real translations are
 * kept; the Server falls back to English, and then to the registry text.
 */
function find(messages: Messages | undefined, path: string[]) {
  // i18next reads a dotted key as nested objects, and a flat key as written.
  return (
    lookup(messages, path) ??
    lookup(
      messages,
      path.flatMap((part) => part.split(".")),
    )
  );
}

function texts(path: string[], englishFallback?: string) {
  const english = find(settings("en"), path) ?? englishFallback;
  const out: Record<string, string> = {};
  if (!english) return out;
  for (const language of SUPPORTED_LANGUAGES) {
    const value: string | undefined =
      language === "en" ? english : find(settings(language), path);
    if (value && (language === "en" || value !== english))
      out[language] = value;
  }
  return out;
}

/** The policy keys and enum values of the Go registry. */
function registryPolicyKeys() {
  const source = readFileSync(registryPath, "utf8");
  const keys: string[] = [];
  const values = new Set<string>();
  for (const line of source.split("\n")) {
    const key = /\{Key: "([^"]+)"/.exec(line)?.[1];
    if (!key || !line.includes("Scope: ScopePolicy")) continue;
    keys.push(key);
    const allowed = /Allowed: \[\]string\{([^}]*)\}/.exec(line)?.[1];
    for (const match of allowed?.matchAll(/"([^"]+)"/g) ?? [])
      if (match[1]) values.add(match[1]);
  }
  return { keys, values: [...values].sort() };
}

function buildManifest() {
  const { keys, values } = registryPolicyKeys();
  const definitions: Record<
    string,
    Record<string, Record<string, string>>
  > = {};
  for (const key of keys) {
    const title = texts(["definitions", key, "title"]);
    const description = texts(
      ["definitions", key, "description"],
      descriptions[key],
    );
    const entry: Record<string, Record<string, string>> = {};
    if (Object.keys(title).length) entry.title = title;
    if (Object.keys(description).length) entry.description = description;
    if (Object.keys(entry).length) definitions[key] = entry;
  }
  const enumValues: Record<string, Record<string, string>> = {};
  for (const value of values) {
    const labels = texts(["enumValues", value], enumLabels[value]);
    if (Object.keys(labels).length) enumValues[value] = labels;
  }
  return {
    schemaVersion: 1,
    languages: [...SUPPORTED_LANGUAGES],
    groups: policyGroups.map((group) => ({
      id: group.titleKey.split(".")[2],
      prefixes: [...group.prefixes],
      title: texts(group.titleKey.split(".")),
      description: texts(group.descriptionKey.split(".")),
    })),
    dedicatedKeys: [...dedicatedPolicyKeys].sort(),
    definitions,
    enumValues,
  };
}

describe("Native Player settings manifest", () => {
  it("names every registry policy key once", () => {
    const { keys } = registryPolicyKeys();
    expect(keys.length).toBeGreaterThan(30);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("matches Studio's Player settings groups and translations", () => {
    const manifest = `${JSON.stringify(buildManifest(), null, 2)}\n`;
    if (process.env.UPDATE_PLAYER_SETTINGS_LABELS === "1") {
      writeFileSync(manifestPath, manifest);
    }
    const committed = existsSync(manifestPath)
      ? readFileSync(manifestPath, "utf8")
      : "";
    expect(
      committed,
      "apps/server/internal/settings/native_labels.gen.json is out of date: run npm run player-settings:generate",
    ).toBe(manifest);
  });
});
