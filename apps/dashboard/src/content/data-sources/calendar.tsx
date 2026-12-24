import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Field, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import type { CalendarConfig } from "../../api/types";
import { formatRegionalDateTimeValue } from "../../settings/regionalFormatting";
import { useOrganizationRegionalProfile } from "../../settings/regionalProfile";
import {
  DataSourcePreview,
  PreviewTable,
  RefreshDiagnostics,
} from "./DataSourcePreview";
import { SettingsGroup, SettingsSection } from "./SettingsSection";
import { DataSourceWorkspace } from "./DataSourceWorkspace";
import { optionLabel } from "./shared";
import { isCompleteUrl, useLivePreview } from "./useLivePreview";
import {
  useDataSourceDraft,
  type DataSourceEditorProps,
} from "./useDataSourceDraft";

// Option arrays hold label keys and translate at render so the editor follows
// language changes. Values sent to the API stay untranslated.
const displayModeOptions = [
  { value: "today", labelKey: "dataSources.options.today" },
  { value: "upcoming", labelKey: "dataSources.calendar.displayUpcoming" },
  { value: "this_week", labelKey: "dataSources.calendar.displayThisWeek" },
  { value: "agenda", labelKey: "dataSources.options.agenda" },
] as const;

const calendarRefreshOptions = [
  { value: 300, labelKey: "dataSources.durations.minutes5" },
  { value: 900, labelKey: "dataSources.durations.minutes15" },
  { value: 3600, labelKey: "dataSources.durations.hour1" },
  { value: 21600, labelKey: "dataSources.durations.hours6" },
  { value: 86400, labelKey: "dataSources.durations.day1" },
] as const;

const stalenessOptions = [
  { value: 24, labelKey: "dataSources.durations.day1" },
  { value: 72, labelKey: "dataSources.durations.days3" },
  { value: 168, labelKey: "dataSources.durations.days7" },
  { value: 720, labelKey: "dataSources.durations.days30" },
] as const;

const calendarFieldKeys = {
  title: "dataSources.calendar.fields.title",
  startTime: "dataSources.calendar.fields.startTime",
  endTime: "dataSources.calendar.fields.endTime",
  date: "dataSources.calendar.fields.date",
  location: "dataSources.calendar.fields.location",
  descriptionExcerpt: "dataSources.calendar.fields.descriptionExcerpt",
} as const satisfies Record<keyof CalendarConfig["fields"], string>;

const defaultCalendar: CalendarConfig = {
  calendars: [{ name: "Calendar", url: "https://" }],
  displayMode: "upcoming",
  maxEvents: 10,
  fields: {
    title: true,
    startTime: true,
    endTime: false,
    date: true,
    location: true,
    descriptionExcerpt: false,
  },
  timezone: "UTC",
  refreshIntervalSeconds: 900,
  stalenessLimitHours: 168,
  // i18n-ignore: default stored content the author edits, rendered on screens
  emptyState: "No events scheduled",
};

export function CalendarDataSourceEditor(props: DataSourceEditorProps) {
  const { dataSource, csrf } = props;
  const { t } = useTranslation(["content", "common"]);
  const regional = useOrganizationRegionalProfile();
  const touchedTimezone = useRef(false);
  const {
    configuration,
    setConfiguration,
    adjustConfiguration,
    locked: readOnly,
    unchangedId,
    session,
  } = useDataSourceDraft<CalendarConfig>(props, "calendar", () => ({
    name: dataSource?.name ?? "",
    description: dataSource?.description ?? "",
    configuration:
      (dataSource?.configuration as CalendarConfig | undefined) ??
      defaultCalendar,
  }));
  useEffect(() => {
    if (dataSource || !regional.ready || touchedTimezone.current) return;
    adjustConfiguration((current) => ({
      ...current,
      timezone: regional.timezone,
    }));
  }, [adjustConfiguration, dataSource, regional.ready, regional.timezone]);
  const diagnostics = useQuery({
    queryKey: ["data-source-diagnostics", dataSource?.id],
    queryFn: () => api.dataSourceDiagnostics(dataSource!.id),
    enabled: Boolean(dataSource),
  });
  const preview = useLivePreview({
    configuration,
    ready:
      Boolean(unchangedId) ||
      configuration.calendars.every(
        (feed) => feed.name.trim() && isCompleteUrl(feed.url),
      ),
    load: () =>
      unchangedId
        ? api.previewSavedCalendarSource(unchangedId)
        : api.previewCalendarSource(configuration, csrf),
  });
  const updateFeed = (index: number, key: "name" | "url", value: string) =>
    setConfiguration((current) => {
      const previousName = current.calendars[index]?.name;
      return {
        ...current,
        calendars: current.calendars.map((feed, position) =>
          position === index ? { ...feed, [key]: value } : feed,
        ),
        filterCalendars:
          key === "name"
            ? current.filterCalendars?.map((name) =>
                name === previousName ? value : name,
              )
            : current.filterCalendars,
      };
    });
  const diagnostic = diagnostics.data;
  const filteredCalendars = new Set(configuration.filterCalendars);
  return (
    <DataSourceWorkspace
      session={session}
      moreOptions={
        <>
          <Field>
            <FieldLabel htmlFor="calendar-keyword">
              {t("dataSources.editor.keywordFilter")}
            </FieldLabel>
            <Input
              id="calendar-keyword"
              disabled={readOnly}
              value={configuration.filterKeyword ?? ""}
              onChange={(event) =>
                setConfiguration({
                  ...configuration,
                  filterKeyword: event.target.value,
                })
              }
            />
          </Field>
          <div className="grid gap-4 @md:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="calendar-refresh">
                {t("dataSources.editor.refreshInterval")}
              </FieldLabel>
              <Select
                disabled={readOnly}
                value={configuration.refreshIntervalSeconds}
                onValueChange={(next) =>
                  setConfiguration({
                    ...configuration,
                    refreshIntervalSeconds: Number(next),
                  })
                }
                items={calendarRefreshOptions.map((option) => ({
                  value: option.value,
                  label: t(option.labelKey),
                }))}
              >
                <SelectTrigger
                  id="calendar-refresh"
                  aria-label={t("dataSources.editor.refreshInterval")}
                >
                  <SelectValue>
                    {optionLabel(
                      calendarRefreshOptions.map((option) => ({
                        value: option.value,
                        label: t(option.labelKey),
                      })),
                      configuration.refreshIntervalSeconds,
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {calendarRefreshOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {t(option.labelKey)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="calendar-staleness">
                {t("dataSources.calendar.keepCached")}
              </FieldLabel>
              <Select
                disabled={readOnly}
                value={configuration.stalenessLimitHours}
                onValueChange={(next) =>
                  setConfiguration({
                    ...configuration,
                    stalenessLimitHours: Number(next),
                  })
                }
                items={stalenessOptions.map((option) => ({
                  value: option.value,
                  label: t(option.labelKey),
                }))}
              >
                <SelectTrigger
                  id="calendar-staleness"
                  aria-label={t("dataSources.calendar.keepCached")}
                >
                  <SelectValue>
                    {optionLabel(
                      stalenessOptions.map((option) => ({
                        value: option.value,
                        label: t(option.labelKey),
                      })),
                      configuration.stalenessLimitHours,
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {stalenessOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {t(option.labelKey)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="calendar-timezone">
                {t("dataSources.editor.timezone")}
              </FieldLabel>
              <Input
                id="calendar-timezone"
                disabled={readOnly}
                value={configuration.timezone}
                onChange={(event) => {
                  touchedTimezone.current = true;
                  setConfiguration({
                    ...configuration,
                    timezone: event.target.value,
                  });
                }}
              />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="calendar-empty-state">
              {t("dataSources.editor.emptyText")}
            </FieldLabel>
            <Input
              id="calendar-empty-state"
              disabled={readOnly}
              value={configuration.emptyState}
              onChange={(event) =>
                setConfiguration({
                  ...configuration,
                  emptyState: event.target.value,
                })
              }
            />
          </Field>
        </>
      }
      moreOptionsInUse={Boolean(configuration.filterKeyword)}
      data={
        <>
          <DataSourcePreview preview={preview}>
            {(calendar) => (
              <PreviewTable
                label={t("dataSources.preview.title")}
                empty={configuration.emptyState}
                rows={calendar.configuration.data.events}
                columns={[
                  {
                    key: "title",
                    label: t("dataSources.calendar.fields.title"),
                    value: (event) =>
                      event.title || t("dataSources.calendar.untitledEvent"),
                  },
                  {
                    key: "start",
                    label: t("dataSources.calendar.fields.startTime"),
                    value: (event) =>
                      formatRegionalDateTimeValue(
                        event.start,
                        event.allDay ? "date" : "datetime",
                        { ...regional, timezone: configuration.timezone },
                      ),
                  },
                  {
                    key: "location",
                    label: t("dataSources.calendar.fields.location"),
                    value: (event) => event.location,
                  },
                ]}
              />
            )}
          </DataSourcePreview>
          {diagnostic && (
            <RefreshDiagnostics
              diagnostics={diagnostic}
              available={t("dataSources.diagnostics.events", {
                count: diagnostic.availableEventCount,
              })}
            />
          )}
        </>
      }
    >
      <SettingsSection title={t("dataSources.calendar.calendarsLegend")}>
        {configuration.calendars.map((feed, index) => (
          <div className="grid gap-4 @md:grid-cols-2" key={index}>
            <Field>
              <FieldLabel htmlFor={`calendar-feed-name-${index}`}>
                {t("dataSources.calendar.feedName")}
              </FieldLabel>
              <Input
                id={`calendar-feed-name-${index}`}
                disabled={readOnly}
                value={feed.name}
                onChange={(event) =>
                  updateFeed(index, "name", event.target.value)
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`calendar-feed-url-${index}`}>
                {t("dataSources.calendar.feedUrl")}
              </FieldLabel>
              <div className="flex items-center gap-2">
                <Input
                  id={`calendar-feed-url-${index}`}
                  className="min-w-0 flex-1"
                  disabled={readOnly}
                  type="url"
                  value={feed.url}
                  onChange={(event) =>
                    updateFeed(index, "url", event.target.value)
                  }
                />
                {!readOnly && configuration.calendars.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("dataSources.calendar.removeFeed", {
                      name: feed.name,
                    })}
                    onClick={() =>
                      setConfiguration((current) => ({
                        ...current,
                        calendars: current.calendars.filter(
                          (_, position) => position !== index,
                        ),
                      }))
                    }
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </Button>
                )}
              </div>
            </Field>
          </div>
        ))}
        {!readOnly && configuration.calendars.length < 8 && (
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              setConfiguration((current) => ({
                ...current,
                calendars: [
                  ...current.calendars,
                  {
                    name: `Calendar ${current.calendars.length + 1}`,
                    url: "https://",
                  },
                ],
              }))
            }
          >
            <Plus size={16} aria-hidden="true" />{" "}
            {t("dataSources.calendar.addCalendar")}
          </Button>
        )}
      </SettingsSection>
      <SettingsSection title={t("dataSources.structured.whatToShow")}>
        <div className="grid gap-4 @md:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="calendar-display">
              {t("dataSources.calendar.display")}
            </FieldLabel>
            <Select
              disabled={readOnly}
              value={configuration.displayMode}
              onValueChange={(next) =>
                setConfiguration({
                  ...configuration,
                  displayMode: next as CalendarConfig["displayMode"],
                })
              }
              items={displayModeOptions.map((option) => ({
                value: option.value,
                label: t(option.labelKey),
              }))}
            >
              <SelectTrigger
                id="calendar-display"
                aria-label={t("dataSources.calendar.display")}
              >
                <SelectValue>
                  {optionLabel(
                    displayModeOptions.map((option) => ({
                      value: option.value,
                      label: t(option.labelKey),
                    })),
                    configuration.displayMode,
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {displayModeOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {t(option.labelKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="calendar-max-events">
              {t("dataSources.calendar.maxEvents")}
            </FieldLabel>
            <Input
              id="calendar-max-events"
              disabled={readOnly}
              type="number"
              min={1}
              max={100}
              value={configuration.maxEvents}
              onChange={(event) =>
                setConfiguration({
                  ...configuration,
                  maxEvents: Number(event.target.value),
                })
              }
            />
          </Field>
        </div>
        <SettingsGroup title={t("dataSources.calendar.eventDetails")}>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {(
              Object.keys(
                configuration.fields,
              ) as (keyof CalendarConfig["fields"])[]
            ).map((field) => (
              // The wrapping label names the checkbox; no extra aria-label.
              <label key={field} className="flex items-center gap-2 text-sm">
                <Checkbox
                  disabled={readOnly}
                  checked={configuration.fields[field]}
                  onCheckedChange={(checked) =>
                    setConfiguration({
                      ...configuration,
                      fields: {
                        ...configuration.fields,
                        [field]: checked === true,
                      },
                    })
                  }
                />
                <span>{t(calendarFieldKeys[field])}</span>
              </label>
            ))}
          </div>
        </SettingsGroup>
        {configuration.calendars.length > 1 && (
          <SettingsGroup
            title={t("dataSources.calendar.filterLegend")}
            description={t("dataSources.calendar.filterHint")}
          >
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {configuration.calendars.map((feed) => {
                const selected = filteredCalendars.has(feed.name);
                return (
                  <label
                    key={feed.name}
                    className="flex items-center gap-2 text-sm"
                  >
                    <Checkbox
                      disabled={readOnly}
                      checked={selected}
                      onCheckedChange={(checked) =>
                        setConfiguration((current) => ({
                          ...current,
                          filterCalendars:
                            checked === true
                              ? [...(current.filterCalendars ?? []), feed.name]
                              : (current.filterCalendars ?? []).filter(
                                  (name) => name !== feed.name,
                                ),
                        }))
                      }
                    />
                    <span>{feed.name}</span>
                  </label>
                );
              })}
            </div>
          </SettingsGroup>
        )}
      </SettingsSection>
    </DataSourceWorkspace>
  );
}
