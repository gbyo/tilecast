/** Directory entries, their groups, and how they divide into pages. */
import {
  empty,
  failure,
  firstRecordsDataset,
  parseHexColor,
  ready,
  type ConfigResult,
  type WidgetResolution,
  type WidgetResources,
} from "@tilecast/widget-sdk";
import {
  boundText,
  fieldRef,
  fieldsByKey,
  formatWidgetValue,
  parseFontId,
  searchFilter,
} from "@tilecast/widget-kit";

export const SORT_ORDERS = ["source", "name"] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

export interface DirectoryConfig {
  readonly dataSourceId: string;
  readonly nameField: string;
  readonly detailField: string;
  readonly locationField: string;
  readonly contactField: string;
  readonly groupField: string;
  readonly heading: string;
  readonly sort: SortOrder;
  readonly pageSeconds: number;
  readonly emptyText: string;
  readonly background: string | null;
  readonly foreground: string | null;
  readonly fontId: string | null;
  readonly accent: string | null;
}

export interface DirectoryEntry {
  readonly id: string;
  readonly name: string;
  /** Role and contact, as one line. */
  readonly detail: string;
  readonly location: string;
  readonly group: string;
}

export interface DirectoryData {
  readonly entries: readonly DirectoryEntry[];
}

export type DirectoryLine =
  | { readonly kind: "group"; readonly name: string }
  | { readonly kind: "entry"; readonly entry: DirectoryEntry };

export type DirectoryColumn = readonly DirectoryLine[];
export type DirectoryPage = readonly DirectoryColumn[];

export function parseDirectoryConfig(
  value: unknown,
): ConfigResult<DirectoryConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const dataSourceId = fieldRef(raw["dataSourceId"], 200);
  const nameField = fieldRef(raw["nameField"]);
  const detailField = fieldRef(raw["detailField"]);
  const locationField = fieldRef(raw["locationField"]);
  const contactField = fieldRef(raw["contactField"]);
  const groupField = fieldRef(raw["groupField"]);
  if (
    dataSourceId === null ||
    nameField === null ||
    detailField === null ||
    locationField === null ||
    contactField === null ||
    groupField === null
  ) {
    return { ok: false, problem: "the source and its fields must be names" };
  }
  const sort = raw["sort"] ?? "source";
  if (!SORT_ORDERS.includes(sort as never)) {
    return { ok: false, problem: "sort must be source or name" };
  }
  const pageSeconds = raw["pageSeconds"] ?? 12;
  if (
    typeof pageSeconds !== "number" ||
    !Number.isInteger(pageSeconds) ||
    pageSeconds < 5 ||
    pageSeconds > 60
  ) {
    return {
      ok: false,
      problem: "pageSeconds must be an integer from 5 to 60",
    };
  }
  return {
    ok: true,
    config: {
      dataSourceId,
      nameField,
      detailField,
      locationField,
      contactField,
      groupField,
      heading: boundText(raw["heading"] ?? "", 120),
      sort: sort as SortOrder,
      pageSeconds,
      emptyText: boundText(raw["emptyText"] ?? "", 200),
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
      fontId: parseFontId(raw["fontId"]),
      accent: parseHexColor(raw["accent"]),
    },
  };
}

export function resolveDirectoryData(
  config: DirectoryConfig,
  resources: WidgetResources,
): WidgetResolution<DirectoryData> {
  if (config.dataSourceId === "") return empty("no_source");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const dataset = firstRecordsDataset(document);
  if (!dataset) return failure("incompatible_source");
  const fields = fieldsByKey(dataset);
  const entries: DirectoryEntry[] = [];
  for (const { id, values } of dataset.records ?? []) {
    const text = (key: string, maximum: number) =>
      formatWidgetValue(values[key], fields[key], {
        locale: "en",
        maximum,
      }).trim();
    const name = text(config.nameField, 160);
    if (name === "") continue;
    entries.push({
      id,
      name,
      detail: [text(config.detailField, 160), text(config.contactField, 160)]
        .filter(Boolean)
        .join(" · "),
      location: text(config.locationField, 60),
      group: text(config.groupField, 80),
    });
  }
  return entries.length > 0 ? ready({ entries }) : empty("no_records");
}

/**
 * Entries under their group headings. Groups keep the order of the source,
 * or sort naturally, so "Floor 2" comes before "Floor 10".
 */
export function directoryLines(
  entries: readonly DirectoryEntry[],
  sort: SortOrder,
  locale: string,
): readonly (readonly DirectoryLine[])[] {
  const groups = new Map<string, DirectoryEntry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.group);
    if (group) group.push(entry);
    else groups.set(entry.group, [entry]);
  }
  const ordered = [...groups];
  if (sort === "name") {
    const { compare } = new Intl.Collator(locale, { numeric: true });
    ordered.sort(([a], [b]) => compare(a, b));
    for (const [, group] of ordered) {
      group.sort((a, b) => compare(a.name, b.name));
    }
  }
  return ordered.map(([name, group]) => [
    ...(name === "" ? [] : [{ kind: "group" as const, name }]),
    ...group.map((entry) => ({ kind: "entry" as const, entry })),
  ]);
}

/**
 * Fill columns top to bottom, then pages. A heading never ends a column, and
 * a group that continues in the next column repeats its heading there.
 */
export function paginate(
  groups: readonly (readonly DirectoryLine[])[],
  rows: number,
  columns: number,
): readonly DirectoryPage[] {
  const height = Math.max(2, rows);
  const filled: DirectoryLine[][] = [[]];
  for (const group of groups) {
    const heading = group[0]?.kind === "group" ? group[0] : null;
    for (const [index, line] of group.entries()) {
      let column = filled[filled.length - 1]!;
      const needed = line === heading ? 2 : 1;
      if (column.length > 0 && column.length + needed > height) {
        column = [];
        filled.push(column);
        if (heading && index > 0) column.push(heading);
      }
      column.push(line);
    }
  }
  const pages: DirectoryPage[] = [];
  for (let index = 0; index < filled.length; index += columns) {
    pages.push(filled.slice(index, index + columns));
  }
  return pages;
}

/** Every screen on the same corrected clock shows the same page. */
export function pageAt(
  nowMs: number,
  pageSeconds: number,
  pages: number,
): number {
  return Math.floor(nowMs / (pageSeconds * 1000)) % Math.max(1, pages);
}

/** What a visitor asked the directory for. */
export interface DirectoryQuery {
  readonly text: string;
  /** A group name, or null for every group. */
  readonly group: string | null;
}

/** The groups that a visitor can choose, or none when a choice adds nothing. */
export function groupChoices(
  groups: readonly (readonly DirectoryLine[])[],
): readonly string[] {
  const names = groups.flatMap(([first]) =>
    first?.kind === "group" ? [first.name] : [],
  );
  // More buttons than this are slower to read than the list with its headings.
  return names.length > 1 && names.length <= 12 ? names : [];
}

/** The groups with the entries that match. An empty group goes. */
export function findEntries(
  groups: readonly (readonly DirectoryLine[])[],
  query: DirectoryQuery,
): readonly (readonly DirectoryLine[])[] {
  const matches = searchFilter(query.text);
  return groups
    .map((lines) =>
      lines.filter(
        (line) =>
          line.kind === "group" ||
          ((query.group === null || line.entry.group === query.group) &&
            matches([
              line.entry.name,
              line.entry.detail,
              line.entry.location,
              line.entry.group,
            ])),
      ),
    )
    .filter((lines) => lines.some((line) => line.kind === "entry"));
}
