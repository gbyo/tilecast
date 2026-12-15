/**
 * Which Widgets can show a Data Source.
 *
 * The answer comes from what both sides declare (docs/widget-authoring.md,
 * Choosing a Widget for a Data Source): the kinds and fields a Widget's
 * `data_source` control accepts, the mapping controls that read it, and the
 * fields and semantic roles of the source. No provider is named here.
 */
import type {
  ContentDefinitionField,
  DataSourceDefinition,
  DataSourceField,
  WidgetDefinition,
} from "@/api/types";
import { connectDataSource } from "@/components/content/widget-editor/fields/useAutomaticFieldMapping";
import type { WidgetAuthoring } from "@/components/content/widget-editor/widgetAuthoring";
import {
  initialConfiguration,
  type WidgetConfiguration,
} from "@/components/content/widget-editor/widgetEditorModel";
import { suggestedSourceField } from "@/components/content/widget-editor/fields/fieldMapping";
import {
  acceptsDefinition,
  collectSelectableFields,
} from "../dataSourceBindings";
import type { ConnectedSource } from "./useConnectedSource";
import type { ExplorerWidget } from "./widgetExplorerModel";

export interface SourceShape {
  readonly definition: DataSourceDefinition;
  readonly fields: readonly DataSourceField[];
}

export interface WidgetDataFit {
  /** The Widget's control that takes the source. */
  readonly field: ContentDefinitionField;
  /** How many of the Widget's slots the source names outright. */
  readonly score: number;
}

/** Whether the author could map some field of the source to this slot. */
function canFill(slot: ContentDefinitionField, source: SourceShape): boolean {
  const types = slot.dataSourceFieldTypes ?? [];
  if (types.length === 0) return source.fields.length > 0;
  return source.fields.some((field) => types.includes(field.type));
}

/** Whether the source declares the slot's role or a known key, not just a type. */
function namesSlot(slot: ContentDefinitionField, source: SourceShape): boolean {
  return (
    suggestedSourceField(
      { ...slot, ui: { ...slot.ui, typeFallback: false } },
      source.fields,
    ) !== ""
  );
}

export function widgetDataFit(
  definition: WidgetDefinition,
  source: SourceShape,
): WidgetDataFit | null {
  // A web integration shows another service's page. Data only fills in its
  // address, so it does not present the source.
  if (definition.runtime === "web") return null;
  const fields = definition.configurationSchema.fields;
  const field = fields.find(
    (candidate) =>
      candidate.control === "data_source" &&
      acceptsDefinition(candidate, source.definition),
  );
  if (!field) return null;
  const slots = collectSelectableFields(fields, field.key);
  const needs = field.ui?.needs ?? slots.slice(0, 1).map((slot) => slot.key);
  const met = needs.every((need) => {
    const slot = slots.find((candidate) => candidate.key === need);
    return slot
      ? canFill(slot, source)
      : source.fields.some(
          (entry) => entry.key === need || entry.role === need,
        );
  });
  if (!met) return null;
  if (slots.some((slot) => slot.required && !canFill(slot, source)))
    return null;
  const named = slots.filter((slot) => namesSlot(slot, source)).length;
  // A Widget that reads the source by name, with no slots to map, was made
  // for it.
  const direct = field.ui?.needs && slots.length === 0 ? needs.length + 1 : 0;
  return { field, score: named + direct };
}

/** The Widgets that fit the source, closest fit first. */
export function widgetsForSource(
  widgets: readonly ExplorerWidget[],
  source: SourceShape,
): ExplorerWidget[] {
  return widgets
    .flatMap((widget) => {
      const fit = widgetDataFit(widget.definition, source);
      return fit ? [{ widget, fit }] : [];
    })
    .sort((a, b) => b.fit.score - a.fit.score)
    .map(({ widget }) => widget);
}

/**
 * A new Widget's configuration with the source connected and mapped, or
 * undefined when the Widget cannot show it.
 */
export function connectedConfiguration(
  definition: WidgetDefinition,
  authoring: WidgetAuthoring,
  source: ConnectedSource,
): WidgetConfiguration | undefined {
  const fit = widgetDataFit(definition, source);
  return (
    (fit &&
      connectDataSource(
        definition.configurationSchema.fields,
        initialConfiguration(definition, authoring),
        fit.field.key,
        source,
      )) ??
    undefined
  );
}
