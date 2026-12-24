import { newUuid } from "../../lib/uuid";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ToggleGroup, ToggleGroupItem } from "../../components/ui/toggle-group";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import { Textarea } from "../../components/ui/textarea";
import type {
  DateSelection,
  ManualColumn,
  ManualSourceConfig,
} from "../../api/types";
import {
  isISO4217CurrencyCode,
  useOrganizationRegionalProfile,
} from "../../settings/regionalProfile";
import { DateTimezoneField, ShowRowsDetails, ShowRowsField } from "./DateRows";
import { SelectField, SettingsSection } from "./SettingsSection";
import { DataSourceWorkspace } from "./DataSourceWorkspace";
import { ManualTableGrid } from "./ManualTableGrid";
import { MAX_ROWS, countInvalidCells, newRow } from "./manualTable";
import {
  useDataSourceDraft,
  type DataSourceEditorProps,
} from "./useDataSourceDraft";

// Simple list is only an editor for a single text column. The stored format stays
// the standard Manual Table configuration that every existing Widget understands.
const maximumManualTextLength = 500;

function textListItems(value: string): string[] {
  return value
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function ManualDataSourceEditor(props: DataSourceEditorProps) {
  const { dataSource } = props;
  const { t } = useTranslation(["content", "common"]);
  const regional = useOrganizationRegionalProfile();
  const touchedTimezone = useRef(false);
  const originalColumns = useRef(
    (dataSource?.configuration as ManualSourceConfig | undefined)?.columns ??
      [],
  );
  const {
    configuration,
    setConfiguration,
    adjustConfiguration,
    locked: readOnly,
    session,
  } = useDataSourceDraft<ManualSourceConfig>(props, "manual", () => ({
    name: dataSource?.name ?? "",
    description: dataSource?.description ?? "",
    configuration: (dataSource?.configuration as
      ManualSourceConfig | undefined) ?? {
      // i18n-ignore: default author-owned column, stored in the configuration
      columns: [{ key: "title", label: "Title", type: "text" }],
      rows: [newRow()],
      dateSelection: {
        enabled: false,
        dateFormat: "auto",
        timezone: "UTC",
        mode: "today",
        excludePast: false,
        noMatchBehavior: "empty",
      },
    },
  }));
  const [entryMode, setEntryMode] = useState<"table" | "list">("table");
  const [textListDraft, setTextListDraft] = useState("");
  // Discarding restores the rows, so the list text typed over them goes too.
  const [listEpoch, setListEpoch] = useState(session.epoch);
  if (listEpoch !== session.epoch) {
    setListEpoch(session.epoch);
    setEntryMode("table");
    setTextListDraft("");
  }
  const textColumn = configuration.columns[0];
  // Switching a multi-column table to a list would silently discard data.
  const canUseSimpleList =
    configuration.columns.length === 1 &&
    textColumn?.type === "text" &&
    configuration.rows.every(
      (row) => !/[\r\n]/.test(row.values[textColumn.key] ?? ""),
    );
  const tableListItems = canUseSimpleList
    ? textListItems(
        configuration.rows
          .map((row) => row.values[textColumn.key] ?? "")
          .join("\n"),
      )
    : [];
  const tableListInvalid =
    tableListItems.length > MAX_ROWS ||
    tableListItems.some(
      (line) => Array.from(line).length > maximumManualTextLength,
    );
  const listItems = textListItems(textListDraft);
  const listTooMany = listItems.length > MAX_ROWS;
  const listTooLong = listItems.some(
    (line) => Array.from(line).length > maximumManualTextLength,
  );
  const listInvalid = entryMode === "list" && (listTooMany || listTooLong);

  const changeTextList = (draft: string) => {
    setTextListDraft(draft);
    const items = textListItems(draft);
    if (
      items.length > MAX_ROWS ||
      items.some((line) => Array.from(line).length > maximumManualTextLength)
    ) {
      return;
    }
    setConfiguration((current) => {
      const column = current.columns[0];
      if (!column) return current;
      return {
        ...current,
        rows: items.map((value, index) => ({
          id: current.rows[index]?.id ?? newUuid(),
          values: { [column.key]: value },
        })),
      };
    });
  };

  useEffect(() => {
    if (dataSource || !regional.ready || touchedTimezone.current) return;
    adjustConfiguration((current) => ({
      ...current,
      dateSelection: {
        ...current.dateSelection,
        timezone: regional.timezone,
      },
    }));
  }, [adjustConfiguration, dataSource, regional.ready, regional.timezone]);
  const isUnspecifiedLegacyCurrency = (column: ManualColumn) =>
    originalColumns.current.some(
      (original) =>
        original.key === column.key &&
        original.type === "currency" &&
        !original.currency,
    );
  const dateColumns = configuration.columns.filter(
    (column) => column.type === "date" || column.type === "datetime",
  );
  const dateColumn = dateColumns.find(
    (column) => column.key === configuration.dateField,
  );
  const selectsDates = configuration.dateSelection.enabled;
  const dateRows = {
    selection: configuration.dateSelection,
    disabled: readOnly,
    onChange: (patch: Partial<DateSelection>) => {
      if (patch.timezone !== undefined) touchedTimezone.current = true;
      setConfiguration((current) => ({
        ...current,
        dateSelection: { ...current.dateSelection, ...patch },
        // Turning it on needs a column, and there is usually one.
        ...(patch.enabled && !dateColumn && dateColumns[0]
          ? { dateField: dateColumns[0].key }
          : {}),
      }));
    },
  };
  return (
    <DataSourceWorkspace
      session={session}
      moreOptions={
        selectsDates && entryMode === "table" ? (
          <DateTimezoneField {...dateRows} />
        ) : undefined
      }
      saveBlocked={
        listInvalid ||
        countInvalidCells(configuration) > 0 ||
        configuration.columns.some(
          (column) =>
            column.type === "currency" &&
            !isISO4217CurrencyCode(column.currency ?? "") &&
            !isUnspecifiedLegacyCurrency(column),
        )
      }
      dataEntry
      data={
        <>
          {(canUseSimpleList || entryMode === "list") && (
            <ToggleGroup
              aria-label={t("dataSources.manual.entryMode")}
              className="flex-wrap"
              variant="outline"
              value={[entryMode]}
              onValueChange={([next]) => {
                if (next === "table" && !listInvalid) setEntryMode("table");
                if (next === "list" && textColumn && !tableListInvalid) {
                  setTextListDraft(
                    configuration.rows
                      .map((row) => row.values[textColumn.key] ?? "")
                      .join("\n"),
                  );
                  setEntryMode("list");
                }
              }}
            >
              <ToggleGroupItem value="table" disabled={listInvalid}>
                {t("dataSources.manual.tableMode")}
              </ToggleGroupItem>
              <ToggleGroupItem value="list" disabled={tableListInvalid}>
                {t("dataSources.manual.simpleList")}
              </ToggleGroupItem>
            </ToggleGroup>
          )}
          {entryMode === "table" && (
            <ManualTableGrid
              table={configuration}
              readOnly={readOnly}
              currencyOptional={isUnspecifiedLegacyCurrency}
              onChange={setConfiguration}
            />
          )}
          {entryMode === "list" && (
            <Field>
              <FieldLabel htmlFor="manual-text-list">
                {t("dataSources.manual.textListLabel")}
              </FieldLabel>
              <Textarea
                id="manual-text-list"
                value={textListDraft}
                rows={10}
                disabled={readOnly}
                aria-invalid={listInvalid}
                aria-describedby={[
                  "manual-text-list-hint",
                  listTooMany ? "manual-text-list-too-many" : "",
                  listTooLong ? "manual-text-list-too-long" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                onChange={(event) => changeTextList(event.target.value)}
              />
              <FieldDescription id="manual-text-list-hint">
                {t("dataSources.manual.textListHint")}
              </FieldDescription>
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {t("dataSources.manual.textListCount", {
                  count: listItems.length,
                })}
              </p>
              {listTooMany && (
                <p
                  id="manual-text-list-too-many"
                  role="alert"
                  className="text-sm text-destructive"
                >
                  {t("dataSources.manual.textListTooMany")}
                </p>
              )}
              {listTooLong && (
                <p
                  id="manual-text-list-too-long"
                  role="alert"
                  className="text-sm text-destructive"
                >
                  {t("dataSources.manual.textListTooLong")}
                </p>
              )}
            </Field>
          )}
        </>
      }
    >
      {entryMode === "table" && (
        <SettingsSection title={t("dataSources.structured.whatToShow")}>
          {dateColumns.length === 0 && !selectsDates ? (
            <p className="text-sm text-muted-foreground">
              {t("dataSources.dateRows.needsColumn")}
            </p>
          ) : (
            <>
              <ShowRowsField {...dateRows} />
              {selectsDates && (dateColumns.length > 1 || !dateColumn) && (
                <SelectField
                  id="manual-date-field"
                  label={t("dataSources.dateRows.dateColumn")}
                  value={dateColumn?.key ?? ""}
                  placeholder={t("dataSources.manual.selectDateColumn")}
                  disabled={readOnly || dateColumns.length === 0}
                  options={dateColumns.map((column) => ({
                    value: column.key,
                    label: column.label,
                  }))}
                  onChange={(dateField) =>
                    setConfiguration((current) => ({ ...current, dateField }))
                  }
                />
              )}
              <ShowRowsDetails {...dateRows} />
            </>
          )}
        </SettingsSection>
      )}
    </DataSourceWorkspace>
  );
}
