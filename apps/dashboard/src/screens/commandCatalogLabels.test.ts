// The Server's Player command catalog (apps/server/internal/playercommands/
// catalog.json) names each command type. Native clients show its titles,
// confirmations and parameter labels, which come from Studio's own
// `screens:commandCatalog` translations so that there is one set of
// translations. This test is the generator: it fails when the committed
// labels are out of date, and `npm run player-commands:generate` rewrites
// them.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LANGUAGES } from "@/i18n/languages";

const here = dirname(fileURLToPath(import.meta.url));
const repository = resolve(here, "../../../..");
const packageDir = resolve(repository, "apps/server/internal/playercommands");
const labelsPath = resolve(packageDir, "labels.gen.json");

type Messages = Record<string, unknown>;
type CatalogCommand = {
  type: string;
  native: boolean;
  confirm?: boolean;
  parameters?: { name: string; type: string; options?: string[] }[];
};
type Catalog = { groups: string[]; commands: CatalogCommand[] };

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

const screens = (language: string) =>
  readJSON(
    resolve(repository, `apps/dashboard/src/locales/${language}/screens.json`),
  )?.commandCatalog as Messages | undefined;

/** The message keys of the catalog, in catalog order. */
function catalogKeys(catalog: Catalog): string[] {
  const keys = catalog.groups.map((group) => `groups.${group}`);
  for (const command of catalog.commands) {
    if (!command.native) continue;
    const base = `commands.${command.type}`;
    keys.push(`${base}.title`, `${base}.description`);
    if (command.confirm)
      keys.push(`${base}.confirmTitle`, `${base}.confirmBody`);
    for (const parameter of command.parameters ?? []) {
      keys.push(`${base}.parameters.${parameter.name}`);
      for (const option of parameter.options ?? [])
        keys.push(`${base}.parameters.${parameter.name}Options.${option}`);
    }
  }
  return keys;
}

function buildLabels() {
  const catalog = JSON.parse(
    readFileSync(resolve(packageDir, "catalog.json"), "utf8"),
  ) as Catalog;
  const keys = catalogKeys(catalog);
  const english = screens("en");
  const messages: Record<string, Record<string, string>> = {};
  for (const language of SUPPORTED_LANGUAGES) {
    const source = screens(language);
    const out: Record<string, string> = {};
    for (const key of keys) {
      const value = lookup(source, key);
      const fallback = lookup(english, key);
      // A missing translation falls back to English on the Server, as it
      // does in Studio, so only English and real translations are kept.
      if (value && (language === "en" || value !== fallback)) out[key] = value;
    }
    messages[language] = out;
  }
  return { schemaVersion: 1, languages: [...SUPPORTED_LANGUAGES], messages };
}

describe("Player command catalog labels", () => {
  it("has an English title for every native command", () => {
    const catalog = JSON.parse(
      readFileSync(resolve(packageDir, "catalog.json"), "utf8"),
    ) as Catalog;
    const english = screens("en");
    const required = catalogKeys(catalog).filter(
      (key) => !key.endsWith(".description"),
    );
    expect(required.filter((key) => !lookup(english, key))).toEqual([]);
  });

  it("matches Studio's translations", () => {
    const labels = `${JSON.stringify(buildLabels(), null, 2)}\n`;
    if (process.env.UPDATE_PLAYER_COMMAND_LABELS === "1") {
      writeFileSync(labelsPath, labels);
    }
    const committed = existsSync(labelsPath)
      ? readFileSync(labelsPath, "utf8")
      : "";
    expect(
      committed,
      "apps/server/internal/playercommands/labels.gen.json is out of date: run npm run player-commands:generate",
    ).toBe(labels);
  });
});
