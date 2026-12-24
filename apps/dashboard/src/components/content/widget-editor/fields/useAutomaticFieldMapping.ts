/**
 * Automatic semantic mapping (docs/widget-authoring.md, Semantic field roles).
 * When the author connects a different Data Source, every slot that reads it
 * is filled from its declared role, legacy keys, or compatible
 * types. A choice the new source still has stands; a key it lacks is stale
 * and remaps (or clears). Opening a saved Widget maps nothing, so looking
 * at a Widget never changes it.
 *
 * This runs once for the whole draft rather than inside each control, so a
 * slot in another inspector tab is mapped even while it is not mounted.
 */
import { useQueries } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef } from "react";
import { api } from "@/api/client";
import type {
  ContentDefinitionField,
  DataSourceDetail,
  DataSourceField,
} from "@/api/types";
import { resolveDataSourceKey } from "@/content/dataSourceBindings";
import type { WidgetConfiguration } from "../widgetEditorModel";
import { groupItemDefaults } from "./fieldContext";
import { suggestedSourceField } from "./fieldMapping";
import {
  chosenDataset,
  connectedDataset,
  datasetControl,
  selectableFields,
  type SourceData,
} from "./sourceDatasets";

type SourceSelection = {
  /** "dataSourceId", or "items.2.dataSourceId" inside a group. */
  readonly path: string;
  readonly key: string;
  readonly id: string;
  /** The dataset the author named, for a root source that has several. */
  readonly dataset: string;
};

/** What a mapping was made for. Another source or dataset maps again. */
const selectionId = ({ id, dataset }: SourceSelection) =>
  id && `${id} ${dataset}`;

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

function sourceSelections(
  fields: readonly ContentDefinitionField[],
  values: WidgetConfiguration,
  prefix = "",
): SourceSelection[] {
  const out: SourceSelection[] = [];
  for (const field of fields) {
    if (field.control === "data_source")
      out.push({
        path: `${prefix}${field.key}`,
        key: field.key,
        id: text(values[field.key]),
        dataset: prefix ? "" : chosenDataset(fields, values, field.key),
      });
    if (field.control === "repeating_group" && Array.isArray(values[field.key]))
      (values[field.key] as WidgetConfiguration[]).forEach((item, index) => {
        if (item && typeof item === "object")
          out.push(
            ...sourceSelections(
              field.itemFields ?? [],
              item,
              `${prefix}${field.key}.${index}.`,
            ),
          );
      });
  }
  return out;
}

/**
 * The first item of an empty group, when the source declares the role that
 * the group's slot asks for. Nothing is added on a guess by type.
 */
function firstItem(
  group: ContentDefinitionField,
  sourceKey: string,
  sourceFields: readonly DataSourceField[],
  rootFields: readonly ContentDefinitionField[],
): WidgetConfiguration[] {
  const itemFields = group.itemFields ?? [];
  const declared = itemFields.some(
    (field) =>
      field.control === "data_source_field" &&
      resolveDataSourceKey(field, itemFields, rootFields) === sourceKey &&
      sourceFields.some(
        ({ role }) => role !== undefined && role === field.ui?.semanticRole,
      ),
  );
  return declared ? [groupItemDefaults(itemFields)] : [];
}

/** Remap the slots of one object level that read `sourceKey`. */
function remapLevel(
  fields: readonly ContentDefinitionField[],
  values: WidgetConfiguration,
  sourceKey: string,
  sourceFields: readonly DataSourceField[],
  rootFields: readonly ContentDefinitionField[],
  includeGroups: boolean,
): WidgetConfiguration {
  const known = new Set(sourceFields.map((entry) => entry.key));
  let next = values;
  for (const field of fields) {
    if (
      field.control === "data_source_field" &&
      resolveDataSourceKey(field, fields, rootFields) === sourceKey
    ) {
      const current = text(values[field.key]);
      if (current && known.has(current)) continue;
      const suggestion = suggestedSourceField(field, sourceFields);
      if (suggestion !== current) next = { ...next, [field.key]: suggestion };
    }
    // Groups without their own source read the root one.
    if (
      includeGroups &&
      field.control === "repeating_group" &&
      Array.isArray(values[field.key]) &&
      !(field.itemFields ?? []).some((item) => item.control === "data_source")
    ) {
      const items =
        (values[field.key] as WidgetConfiguration[]).length > 0
          ? (values[field.key] as WidgetConfiguration[])
          : firstItem(field, sourceKey, sourceFields, rootFields);
      const mapped = items.map((item) =>
        remapLevel(
          field.itemFields ?? [],
          item,
          sourceKey,
          sourceFields,
          rootFields,
          false,
        ),
      );
      if (
        items !== values[field.key] ||
        mapped.some((item, index) => item !== items[index])
      )
        next = { ...next, [field.key]: mapped };
    }
  }
  return next;
}

function remap(
  configuration: WidgetConfiguration,
  selection: SourceSelection,
  rootFields: readonly ContentDefinitionField[],
  sourceFields: readonly DataSourceField[],
): WidgetConfiguration {
  // The path is "group.row.group.row...key"; the final segment is the
  // source's own key, and the segments before it locate the item.
  const path = selection.path.split(".").slice(0, -1);
  if (path.length === 0)
    return remapLevel(
      rootFields,
      configuration,
      selection.key,
      sourceFields,
      rootFields,
      true,
    );
  return remapItem(
    configuration,
    rootFields,
    path,
    selection,
    sourceFields,
    rootFields,
  );
}

/**
 * The configuration with a root source control connected and every slot that
 * reads it mapped, as connecting the source in the inspector would leave it.
 */
export function connectDataSource(
  fields: readonly ContentDefinitionField[],
  configuration: WidgetConfiguration,
  sourceKey: string,
  source: { readonly id: string } & SourceData,
): WidgetConfiguration {
  return remapSource(
    { ...configuration, [sourceKey]: source.id },
    { path: sourceKey, key: sourceKey, id: source.id, dataset: "" },
    fields,
    source,
  );
}

/**
 * Maps the fields of the dataset the Widget shows. When a source is connected,
 * it also names that dataset, when the Widget can. The author's own choice
 * stays, also when it is to follow the first dataset.
 */
function remapSource(
  configuration: WidgetConfiguration,
  selection: SourceSelection,
  fields: readonly ContentDefinitionField[],
  source: SourceData,
  connecting = true,
): WidgetConfiguration {
  const control = selection.path.includes(".")
    ? undefined
    : datasetControl(fields, selection.key);
  const current = control ? text(configuration[control.key]) : "";
  const dataset =
    control && connecting ? connectedDataset(source, current) : current;
  return remap(
    control && dataset !== current
      ? { ...configuration, [control.key]: dataset }
      : configuration,
    selection,
    fields,
    selectableFields(source, dataset),
  );
}

/**
 * Follows a group and row path, however deep, to the item holding the
 * source. That item's own slots are mapped; sibling groups are not.
 */
function remapItem(
  values: WidgetConfiguration,
  fields: readonly ContentDefinitionField[],
  path: readonly string[],
  selection: SourceSelection,
  sourceFields: readonly DataSourceField[],
  rootFields: readonly ContentDefinitionField[],
): WidgetConfiguration {
  const [groupKey, indexText, ...rest] = path;
  const group = fields.find(
    (field) => field.key === groupKey && field.control === "repeating_group",
  );
  const stored = values[groupKey!];
  const items: unknown[] = Array.isArray(stored) ? stored : [];
  const index = Number(indexText);
  const item = items[index];
  if (!group || !item || typeof item !== "object") return values;
  const target = item as WidgetConfiguration;
  const mapped =
    rest.length === 0
      ? remapLevel(
          group.itemFields ?? [],
          target,
          selection.key,
          sourceFields,
          rootFields,
          false,
        )
      : remapItem(
          target,
          group.itemFields ?? [],
          rest,
          selection,
          sourceFields,
          rootFields,
        );
  if (mapped === target) return values;
  return {
    ...values,
    [groupKey!]: items.map((entry, position) =>
      position === index ? mapped : entry,
    ),
  };
}

export function useAutomaticFieldMapping({
  fields,
  configuration,
  readOnly,
  updateConfiguration,
}: {
  fields: readonly ContentDefinitionField[];
  configuration: WidgetConfiguration;
  readOnly: boolean;
  updateConfiguration: (
    update: (current: WidgetConfiguration) => WidgetConfiguration,
  ) => void;
}) {
  const selections = sourceSelections(fields, configuration);
  const ids = [...new Set(selections.map((entry) => entry.id).filter(Boolean))];
  const details = useQueries({
    queries: ids.map((id) => ({
      queryKey: ["definition-form-data-source", id],
      queryFn: () => api.getDataSource(id),
    })),
  });
  const sources = new Map<string, DataSourceDetail>(
    ids.flatMap((id, index) => {
      const data = details[index]?.data;
      return data ? [[id, data] as const] : [];
    }),
  );
  // What each source control held when the editor opened, or after the
  // last mapping. Only a change from this triggers mapping, so opening a
  // saved Widget never changes it. It is recorded by the first effect run,
  // after the first commit and before anyone can have edited anything.
  const seen = useRef<Map<string, string> | null>(null);

  const selectionKey = JSON.stringify(selections);
  const loadedKey = [...sources.keys()].join(",");
  // An Effect Event always reads the latest fields and loaded sources
  // without making the effect below re-run for them.
  const mapChangedSelections = useEffectEvent(() => {
    const current = JSON.parse(selectionKey) as SourceSelection[];
    if (seen.current === null) {
      seen.current = new Map(
        current.map((entry) => [entry.path, selectionId(entry)]),
      );
      return;
    }
    const memory = seen.current;
    // Disconnecting is remembered too, so reconnecting the same source maps.
    for (const entry of current) if (!entry.id) memory.set(entry.path, "");
    const pending = current.filter(
      (entry) =>
        entry.id &&
        memory.get(entry.path) !== selectionId(entry) &&
        sources.has(entry.id),
    );
    if (pending.length === 0) return;
    const kept = new Set(
      pending.filter(({ id, path }) => memory.get(path)?.startsWith(`${id} `)),
    );
    for (const entry of pending) memory.set(entry.path, selectionId(entry));
    updateConfiguration((configuration) =>
      pending.reduce(
        (next, entry) =>
          remapSource(
            next,
            entry,
            fields,
            sources.get(entry.id) ?? {},
            !kept.has(entry),
          ),
        configuration,
      ),
    );
  });
  useEffect(() => {
    if (!readOnly) mapChangedSelections();
  }, [selectionKey, loadedKey, readOnly]);
}
