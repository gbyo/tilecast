import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiErrorMessage } from "../../i18n";
import { api } from "../../api/client";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { DateInput } from "../../components/date-picker";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Field, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import type {
  StructuredField,
  StructuredInspection,
  StructuredValueType,
  StructuredRecord,
  StructuredSourceConfig,
} from "../../api/types";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { localDateInputValue } from "../../lib/dateTime";
import { useOrganizationRegionalProfile } from "../../settings/regionalProfile";
import { formatRegionalDateTimeValue } from "../../settings/regionalFormatting";
import { useStableRowIds } from "../../components/content/widget-editor/fields/rowIdentity";
import { CsvSourceInput } from "../CsvSourceInput";
import {
  DataSourcePreview,
  PreviewTable,
  RefreshDiagnostics,
  type PreviewColumn,
} from "./DataSourcePreview";
import { DataSourceWorkspace } from "./DataSourceWorkspace";
import {
  DateFormatField,
  DateTimezoneField,
  ShowRowsDetails,
  ShowRowsField,
} from "./DateRows";
import { SelectField, SettingsGroup, SettingsSection } from "./SettingsSection";
import { optionLabel } from "./shared";
import { isCompleteUrl, useLivePreview } from "./useLivePreview";
import {
  useDataSourceDraft,
  type DataSourceEditorProps,
} from "./useDataSourceDraft";

export type StructuredProvider = "rss" | "atom" | "feed" | "json" | "csv";

// Publisher presets are configuration for the Feed Data Source, not Widgets.
// A preset fills in a trusted, release-verified feed address; the author can
// still edit the URL into a custom address afterwards.
export const FEED_PRESETS = [
  {
    id: "nyt-top-stories",
    url: "https://rss.nytimes.com/services/xml/rss/nyt/HomePage.xml",
  },
  { id: "custom", url: "" },
] as const;

export type FeedPresetId = (typeof FEED_PRESETS)[number]["id"];

// A mapped provider starts with an empty mapping on purpose. Guessing "title" or "/title"
// before the data has been read produces a mapping that looks configured, silently misses
// the real columns, and leaves the author to discover it in the preview. Detection fills
// these in from the connected data instead.
const emptyMapping = {
  rootList: "",
  title: "",
  subtitle: "",
  date: "",
  imageUrl: "",
  link: "",
};

const defaultStructured = (
  provider: StructuredProvider,
): StructuredSourceConfig => ({
  url: "https://",
  presentation:
    provider === "rss" || provider === "atom" || provider === "feed"
      ? "list"
      : "cards",
  maxItems: 20,
  fields: {
    title: true,
    subtitle: true,
    date: true,
    // Only feeds publish an author and a description; a mapped Source fills its display
    // slots from the mapping alone.
    author: provider === "rss" || provider === "atom" || provider === "feed",
    description:
      provider === "rss" || provider === "atom" || provider === "feed",
    image: false,
    link: false,
  },
  filterKeyword: "",
  sort: "newest",
  ...(provider === "json" ? { mapping: { ...emptyMapping } } : {}),
  ...(provider === "csv"
    ? { mapping: { ...emptyMapping }, delimiter: "" as const }
    : {}),
  filters: [],
  refreshIntervalSeconds: 900,
  stalenessLimitHours: 168,
  // i18n-ignore: default stored content the author edits, rendered on screens
  emptyState: "No items available",
  dateSelection: {
    enabled: false,
    dateFormat: "auto",
    timezone: "UTC",
    mode: "today",
    excludePast: false,
    noMatchBehavior: "empty",
  },
});

const structuredFieldKeys = {
  title: "dataSources.structured.fieldTitle",
  subtitle: "dataSources.structured.fieldSubtitle",
  date: "dataSources.structured.fieldDate",
  author: "dataSources.structured.fieldAuthor",
  description: "dataSources.structured.fieldDescription",
  image: "dataSources.structured.fieldImage",
  link: "dataSources.structured.fieldLink",
} as const;

const mappingFieldKeys = {
  rootList: "dataSources.structured.mappingRootList",
  title: "dataSources.structured.fieldTitle",
  subtitle: "dataSources.structured.fieldSubtitle",
  date: "dataSources.structured.fieldDate",
  imageUrl: "dataSources.structured.mappingImageUrl",
  link: "dataSources.structured.fieldLink",
} as const;

const mappingPlaceholders: Record<
  StructuredProvider,
  Record<string, string>
> = {
  json: {
    rootList: "/items",
    title: "/title",
    subtitle: "/subtitle",
    date: "/date",
    imageUrl: "/image",
    link: "/link",
  },
  csv: {
    rootList: "",
    title: "title",
    subtitle: "subtitle",
    date: "date",
    imageUrl: "image_url",
    link: "link",
  },
  rss: {},
  atom: {},
  feed: {},
};

// How long a URL or pasted payload must stay unchanged before it is read.
const detectionSettleMs = 600;

// The display slots a mapped Source can fill. Author and description exist only on feeds.
const mappedDisplayFields = [
  "title",
  "subtitle",
  "date",
  "image",
  "link",
] as const;

const mappingSlotForField: Record<string, keyof typeof emptyMapping> = {
  title: "title",
  subtitle: "subtitle",
  date: "date",
  image: "imageUrl",
  link: "link",
};

// Names the data a configuration reads, so a result is only ever applied to the
// connection it came from.
function connectionOf(configuration: StructuredSourceConfig) {
  return configuration.uploaded
    ? `upload:${configuration.uploadedContent?.length ?? 0}:${(configuration.uploadedContent ?? "").slice(0, 200)}`
    : `url:${configuration.url ?? ""}`;
}

function mappingIsEmpty(mapping: StructuredSourceConfig["mapping"]) {
  if (!mapping) return true;
  return (
    !mapping.title &&
    !mapping.subtitle &&
    !mapping.date &&
    !mapping.imageUrl &&
    !mapping.link &&
    Object.keys(mapping.valueFields ?? {}).length === 0
  );
}

// A mapped Source displays exactly what it maps, so the displayed-field set is derived
// rather than being a second place to configure the same decision.
function fieldsFromMapping(
  mapping: NonNullable<StructuredSourceConfig["mapping"]>,
): StructuredSourceConfig["fields"] {
  return {
    title: Boolean(mapping.title),
    subtitle: Boolean(mapping.subtitle),
    date: Boolean(mapping.date),
    author: false,
    description: false,
    image: Boolean(mapping.imageUrl),
    link: Boolean(mapping.link),
  };
}

// StructuredDetectionNotice reports what detection found, or why it has not run. Mapping
// without it is guesswork, so its state is stated rather than left to be inferred from
// empty dropdowns.
function StructuredDetectionNotice({
  provider,
  detectable,
  inspection,
}: {
  provider: StructuredProvider;
  detectable: boolean;
  inspection: UseQueryResult<StructuredInspection>;
}) {
  const { t } = useTranslation(["content", "common"]);
  if (!detectable)
    return (
      <p className="text-sm text-muted-foreground">
        {t(
          provider === "csv"
            ? "dataSources.structured.detectionWaitingCsv"
            : "dataSources.structured.detectionWaitingEndpoint",
        )}
      </p>
    );
  if (inspection.isPending)
    return (
      <p className="text-sm text-muted-foreground">
        {t("dataSources.structured.detectionReading")}
      </p>
    );
  if (inspection.isError)
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {inspection.error instanceof Error
            ? apiErrorMessage(inspection.error)
            : t("dataSources.structured.detectionReadError")}{" "}
          {t("dataSources.structured.detectionMapByName")}
        </AlertDescription>
      </Alert>
    );
  if (!inspection.data) return null;
  const detected = inspection.data;
  return (
    <p className="text-sm text-muted-foreground">
      {t("dataSources.structured.detectionSummary", {
        fields: t(
          provider === "csv"
            ? "dataSources.structured.detectionColumns"
            : "dataSources.structured.detectionFields",
          { count: detected.fields.length },
        ),
        rows: t("dataSources.structured.detectionRows", {
          count: detected.rowCount,
        }),
        delimiter: detected.delimiter
          ? t("dataSources.structured.detectionDelimited", {
              label:
                detected.delimiter in delimiterLabelKeys
                  ? t(
                      delimiterLabelKeys[
                        detected.delimiter as keyof typeof delimiterLabelKeys
                      ],
                    )
                  : t("dataSources.structured.detectionDetected"),
            })
          : "",
      })}
    </p>
  );
}

// The Server caps a mapping at a dozen values, keeping both the form and the record it
// produces readable.
const maximumValueFields = 12;

// URL is a technical token: every language repeats it verbatim.
const valueTypeOptions = [
  { value: "text", labelKey: "dataSources.options.text" },
  { value: "number", labelKey: "dataSources.options.number" },
  { value: "date", labelKey: "dataSources.options.date" },
  { value: "datetime", labelKey: "dataSources.options.datetime" },
  { value: "url", labelKey: "dataSources.options.url" },
] as const;

const sortOptions = [
  { value: "newest", labelKey: "dataSources.options.newest" },
  { value: "oldest", labelKey: "dataSources.options.oldest" },
  { value: "title", labelKey: "dataSources.options.titleSort" },
  { value: "source", labelKey: "dataSources.options.originalOrder" },
] as const;

const delimiterOptions = [
  { value: "", labelKey: "dataSources.options.detect" },
  { value: ",", labelKey: "dataSources.options.comma" },
  { value: ";", labelKey: "dataSources.options.semicolon" },
  { value: "\t", labelKey: "dataSources.options.tab" },
  { value: "|", labelKey: "dataSources.options.pipe" },
] as const;

const filterOperatorOptions = [
  { value: "equals", labelKey: "dataSources.options.equals" },
  { value: "contains", labelKey: "dataSources.options.contains" },
] as const;

const refreshOptions = [
  { value: 300, labelKey: "dataSources.durations.minutes5" },
  { value: 900, labelKey: "dataSources.durations.minutes15" },
  { value: 3600, labelKey: "dataSources.durations.hourly" },
  { value: 21600, labelKey: "dataSources.durations.hours6" },
] as const;

type OptionLabelKey = (
  | typeof valueTypeOptions
  | typeof sortOptions
  | typeof delimiterOptions
  | typeof filterOperatorOptions
  | typeof refreshOptions
)[number]["labelKey"];

// delimiterLabelKeys names the detected delimiter for the detection summary.
// The keys stay literal so t() type-checks.
const delimiterLabelKeys = {
  ",": "dataSources.structured.delimiterComma",
  ";": "dataSources.structured.delimiterSemicolon",
  "\t": "dataSources.structured.delimiterTab",
  "|": "dataSources.structured.delimiterPipe",
} as const;

// detectedFieldOptionLabel shows a detected field with its first sample value.
// Both are server-provided data, never interface copy.
function detectedFieldOptionLabel(field: StructuredField) {
  if (field.samples.length === 0) return field.label;
  return `${field.label} — ${field.samples[0]}`; // i18n-ignore: server-detected field label and sample value
}

type MappingControlProps = {
  label: string;
  value: string;
  fields: StructuredField[];
  placeholder?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
};

function MappingSelect(props: MappingControlProps) {
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{props.label}</FieldLabel>
      <MappingControl {...props} id={id} />
    </Field>
  );
}

// MappingControl offers the detected fields, keeps a value the data no longer contains
// visible rather than silently dropping it, and falls back to free entry when nothing has
// been detected yet.
function MappingControl({
  id,
  label,
  value,
  fields,
  placeholder,
  disabled,
  optional = true,
  onChange,
}: MappingControlProps & {
  id?: string;
  /** Whether "Not used" is a choice. */
  optional?: boolean;
}) {
  const { t } = useTranslation(["content", "common"]);
  if (fields.length === 0)
    return (
      <Input
        id={id}
        aria-label={id ? undefined : label}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  const choices = [
    ...(optional
      ? [{ value: "", label: t("dataSources.options.notUsed") }]
      : []),
    ...fields.map((field) => ({
      value: field.key,
      label: detectedFieldOptionLabel(field),
    })),
  ];
  if (value && !fields.some((field) => field.key === value))
    choices.push({
      value,
      label: t("dataSources.structured.valueNotFound", { value }),
    });
  return (
    <Select
      items={choices}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next);
      }}
    >
      <SelectTrigger id={id} aria-label={label} className="w-full">
        <SelectValue>
          <span className="truncate">{optionLabel(choices, value)}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {choices.map((choice) => (
          <SelectItem key={choice.value} value={choice.value}>
            {choice.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function StructuredDataSourceEditor({
  provider,
  ...props
}: DataSourceEditorProps & { provider: StructuredProvider }) {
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
  } = useDataSourceDraft<StructuredSourceConfig>(props, provider, () => {
    const configured = dataSource?.configuration as
      StructuredSourceConfig | undefined;
    const defaults = defaultStructured(provider);
    return {
      name: dataSource?.name ?? "",
      description: dataSource?.description ?? "",
      configuration: {
        ...defaults,
        ...configured,
        dateSelection: {
          ...defaults.dateSelection,
          ...configured?.dateSelection,
        },
      },
    };
  });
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
  const filterRows = useStableRowIds(configuration.filters?.length ?? 0);
  const [previewDate, setPreviewDate] = useState(() => localDateInputValue());
  const diagnostics = useQuery({
    queryKey: ["data-source-diagnostics", dataSource?.id],
    queryFn: () => api.dataSourceDiagnostics(dataSource!.id),
    enabled: Boolean(dataSource),
  });
  const mapping = configuration.mapping;
  const mapped = provider === "json" || provider === "csv";
  const updateConfiguration = (patch: Partial<StructuredSourceConfig>) =>
    setConfiguration((current) => ({ ...current, ...patch }));
  const updateMapping = (
    key: keyof NonNullable<StructuredSourceConfig["mapping"]>,
    value: string | Record<string, string>,
  ) =>
    setConfiguration((current) => {
      const next = { ...(current.mapping ?? emptyMapping), [key]: value };
      return {
        ...current,
        mapping: next,
        // A mapped Source shows what it maps, so the two stay in agreement without a
        // second control asking the author the same question again.
        fields: mapped ? fieldsFromMapping(next) : current.fields,
      };
    });

  // Field detection reads the connected data itself. It is keyed on what identifies the
  // connection so switching file, URL, or delimiter re-detects, and an unchanged
  // connection is answered from cache rather than refetched.
  const connection = connectionOf(configuration);
  // A half-typed URL passes the shape test — "https://exa.o" does — so keying the query on
  // the live value would fetch an unintended host once per keystroke. Detection waits for
  // the input to settle instead.
  const settledConnection = useDebouncedValue(connection, detectionSettleMs);
  // The query only runs once the live connection matches the settled one, so the latest
  // configuration is by definition the one that settled.
  const latestConfiguration = useRef(configuration);
  useEffect(() => {
    latestConfiguration.current = configuration;
  }, [configuration]);
  const detectable =
    Boolean(csrf) &&
    (configuration.uploaded
      ? Boolean(configuration.uploadedContent)
      : isCompleteUrl(configuration.url));
  // A saved CSV upload keeps its bytes on the Server, so reopening that Source detects by
  // id rather than sending a configuration that no longer carries the data.
  const savedUpload = Boolean(
    dataSource && configuration.uploaded && !configuration.uploadedContent,
  );
  const inspection = useQuery({
    queryKey: [
      "data-source-inspection",
      provider,
      savedUpload ? `saved:${dataSource?.id}` : settledConnection,
      configuration.delimiter ?? "",
    ],
    queryFn: () =>
      savedUpload
        ? api.inspectSavedDataSource(dataSource!.id)
        : api.inspectDataSource(provider, latestConfiguration.current, csrf),
    // A saved upload has nothing to type, so it detects immediately.
    enabled: savedUpload || (detectable && connection === settledConnection),
    retry: false,
    staleTime: 60_000,
  });
  const detectedFields = inspection.data?.fields ?? [];
  const asOf = configuration.dateSelection.enabled ? previewDate : undefined;
  const preview = useLivePreview({
    configuration,
    previewDate: asOf,
    ready:
      Boolean(unchangedId) ||
      ((detectable || savedUpload) && !(mapped && mappingIsEmpty(mapping))),
    load: () =>
      unchangedId
        ? api.previewSavedStructuredSource(unchangedId, asOf)
        : api.previewStructuredSource(
            provider,
            configuration,
            csrf,
            asOf,
            // The form does not hold a stored file, so the Server adds it.
            savedUpload ? dataSource?.id : undefined,
          ),
  });
  // A mapped value is a path and a declared type, so the two maps are always written
  // together: a rename or a removal that touched only one of them would leave a type
  // stranded on a value that no longer exists, which the Server rejects on save.
  const updateValues = (
    values: Record<string, string>,
    types: Record<string, StructuredValueType>,
  ) =>
    setConfiguration((current) => {
      const next = {
        ...(current.mapping ?? emptyMapping),
        valueFields: values,
        valueFieldTypes: types,
      };
      return {
        ...current,
        mapping: next,
        fields: mapped ? fieldsFromMapping(next) : current.fields,
      };
    });
  const valueMaps = () => ({
    values: { ...(mapping?.valueFields ?? {}) },
    types: { ...(mapping?.valueFieldTypes ?? {}) },
  });
  // Detection already knows what a field holds, so pointing a value at one types it. An
  // author who has chosen another type keeps it: the data is evidence, not a correction.
  const setValueField = (label: string, path: string) => {
    const { values, types } = valueMaps();
    const typeOf = (key: string | undefined) =>
      detectedFields.find((field) => field.key === key)?.type;
    const detected = typeOf(path);
    if (detected && (!types[label] || types[label] === typeOf(values[label])))
      types[label] = detected;
    values[label] = path;
    updateValues(values, types);
  };
  const setValueFieldType = (label: string, type: StructuredValueType) => {
    const { values, types } = valueMaps();
    types[label] = type;
    updateValues(values, types);
  };
  const renameValueField = (label: string, renamed: string) => {
    const { values, types } = valueMaps();
    // Rebuilt in order so a rename leaves the row where the author is typing.
    const nextValues: Record<string, string> = {};
    const nextTypes: Record<string, StructuredValueType> = {};
    for (const [key, path] of Object.entries(values)) {
      const name = key === label ? renamed : key;
      nextValues[name] = path;
      const type = types[key];
      if (type) nextTypes[name] = type;
    }
    updateValues(nextValues, nextTypes);
  };
  // A Source saved before its times were mapped, or one whose author skipped them, cannot
  // reach the suggestion: that applies only to a mapping with nothing in it yet. Detection
  // already knows which fields are timestamps, so it offers them as one deliberate action.
  const mappedValueFields = new Set(Object.values(mapping?.valueFields ?? {}));
  const unmappedTimestamps = detectedFields.filter(
    (field) =>
      field.type === "datetime" &&
      !mappedValueFields.has(field.key) &&
      field.key !== mapping?.title &&
      field.key !== mapping?.subtitle,
  );
  const addTimestampValues = () => {
    const { values, types } = valueMaps();
    for (const field of unmappedTimestamps) {
      if (Object.keys(values).length >= maximumValueFields) break;
      values[field.label] = field.key;
      types[field.label] = "datetime";
    }
    updateValues(values, types);
  };
  const canAddValue =
    Object.keys(mapping?.valueFields ?? {}).length < maximumValueFields;
  // The next column nothing uses yet, already named and typed. Without detected
  // columns there is only a placeholder to rename.
  const addValueField = () => {
    const { values, types } = valueMaps();
    const used = new Set([
      ...Object.values(values),
      mapping?.title,
      mapping?.subtitle,
      mapping?.date,
      mapping?.imageUrl,
      mapping?.link,
    ]);
    const next = detectedFields.find(
      (field) => !used.has(field.key) && !(field.label in values),
    );
    if (next) {
      values[next.label] = next.key;
      types[next.label] = next.type;
    } else {
      const count = Object.keys(values).length + 1;
      // Generated default value label the author renames.
      values[`Value ${count}`] =
        detectedFields[0]?.key ?? (provider === "json" ? "/value" : "value");
    }
    updateValues(values, types);
  };
  const removeValueField = (label: string) => {
    const { values, types } = valueMaps();
    delete values[label];
    delete types[label];
    updateValues(values, types);
  };
  const suggested = inspection.data?.suggested;
  const suggestionKey = `${connection}:${JSON.stringify(suggested ?? null)}`;
  const appliedSuggestion = useRef("");
  useEffect(() => {
    // The suggestion is a starting point, never an override: it is applied only while the
    // mapping is still empty, and only once per detection result.
    if (!mapped || !suggested || appliedSuggestion.current === suggestionKey)
      return;
    appliedSuggestion.current = suggestionKey;
    adjustConfiguration((current) => {
      if (
        connectionOf(current) !== connection ||
        !mappingIsEmpty(current.mapping)
      )
        return current;
      // The mapping is empty here, so the suggested values (detected timestamps the
      // display slots cannot carry) replace nothing the author entered.
      const next = { ...(current.mapping ?? emptyMapping), ...suggested };
      return { ...current, mapping: next, fields: fieldsFromMapping(next) };
    });
  }, [adjustConfiguration, connection, mapped, suggested, suggestionKey]);

  const available = inspection.data?.available;
  const availableKey = `${connection}:${JSON.stringify(available ?? null)}`;
  const appliedAvailable = useRef("");
  useEffect(() => {
    // Disable fields the feed does not publish so the Widget does not render blank space.
    if (mapped || !available || appliedAvailable.current === availableKey)
      return;
    appliedAvailable.current = availableKey;
    adjustConfiguration((current) =>
      connectionOf(current) !== connection
        ? current
        : {
            ...current,
            fields: {
              title: current.fields.title && available.title,
              subtitle: current.fields.subtitle && available.subtitle,
              date: current.fields.date && available.date,
              author: current.fields.author && available.author,
              description: current.fields.description && available.description,
              image: current.fields.image && available.image,
              link: current.fields.link && available.link,
            },
          },
    );
  }, [adjustConfiguration, connection, mapped, available, availableKey]);
  const options = <Value extends string | number>(
    list: readonly { value: Value; labelKey: OptionLabelKey }[],
  ) => list.map(({ value, labelKey }) => ({ value, label: t(labelKey) }));
  // Until there is data to read, there are no fields to choose from.
  const connected =
    Boolean(dataSource) || detectable || !(mapped && mappingIsEmpty(mapping));
  const selectsDates = mapped && configuration.dateSelection.enabled;
  const choosesDates = selectsDates || (mapped && Boolean(mapping?.date));
  // The column was read as text, so its dates need their format named.
  const dateUnread =
    configuration.dateSelection.dateFormat !== "auto" ||
    detectedFields.find((field) => field.key === mapping?.date)?.type ===
      "text";
  const dateRows = {
    selection: configuration.dateSelection,
    disabled: readOnly,
    onChange: (patch: Partial<StructuredSourceConfig["dateSelection"]>) => {
      if (patch.timezone !== undefined) touchedTimezone.current = true;
      setConfiguration((current) => ({
        ...current,
        dateSelection: { ...current.dateSelection, ...patch },
      }));
    },
  };
  const recordDate = (value: string | undefined) =>
    value &&
    formatRegionalDateTimeValue(
      value,
      value.includes("T") ? "datetime" : "date",
      {
        ...regional,
        timezone: configuration.dateSelection.timezone || regional.timezone,
      },
    );
  const previewColumns: PreviewColumn<StructuredRecord>[] = [
    {
      key: "title",
      label: t("dataSources.structured.fieldTitle"),
      value: (record) => record.title,
    },
    {
      key: "subtitle",
      label: t("dataSources.structured.fieldSubtitle"),
      value: (record) => record.subtitle,
    },
    {
      key: "date",
      label: t("dataSources.structured.fieldDate"),
      value: (record) => recordDate(record.date),
    },
    {
      key: "author",
      label: t("dataSources.structured.fieldAuthor"),
      value: (record) => record.author,
    },
    // Named by the author, so a name may repeat one of the columns above.
    ...Object.keys(mapping?.valueFields ?? {}).map((label) => ({
      key: `value:${label}`,
      label,
      value: (record: StructuredRecord) => {
        const type = mapping?.valueFieldTypes?.[label];
        const value = record.values?.[label];
        return type === "date" || type === "datetime"
          ? recordDate(value)
          : value;
      },
    })),
    {
      key: "description",
      label: t("dataSources.structured.fieldDescription"),
      value: (record) => record.description,
    },
    {
      key: "image",
      label: t("dataSources.structured.fieldImage"),
      value: (record) => record.imageUrl,
    },
    {
      key: "link",
      label: t("dataSources.structured.fieldLink"),
      value: (record) => record.link,
    },
  ];
  const rootListField = mapping && (
    <Field>
      <FieldLabel htmlFor="mapping-root-list">
        {t(mappingFieldKeys.rootList)}
      </FieldLabel>
      <Input
        id="mapping-root-list"
        value={mapping.rootList}
        placeholder="/items"
        disabled={readOnly}
        onChange={(event) => updateMapping("rootList", event.target.value)}
      />
    </Field>
  );
  const moreOptions = (
    <>
      <Field>
        <FieldLabel htmlFor="structured-keyword">
          {t("dataSources.editor.keywordFilter")}
        </FieldLabel>
        <Input
          id="structured-keyword"
          value={configuration.filterKeyword ?? ""}
          disabled={readOnly}
          onChange={(event) =>
            updateConfiguration({ filterKeyword: event.target.value })
          }
        />
      </Field>
      <SettingsGroup title={t("dataSources.structured.filters")}>
        {(configuration.filters ?? []).map((filter, index) => (
          <div
            className="grid gap-2 @lg:grid-cols-[1fr_1fr_1fr_auto] @lg:items-center"
            key={filterRows.ids[index]}
          >
            <Input
              aria-label={t("dataSources.structured.filterField")}
              value={filter.field}
              disabled={readOnly}
              onChange={(event) =>
                setConfiguration((current) => ({
                  ...current,
                  filters: (current.filters ?? []).map((item, position) =>
                    position === index
                      ? { ...item, field: event.target.value }
                      : item,
                  ),
                }))
              }
            />
            <Select
              value={filter.operator}
              disabled={readOnly}
              onValueChange={(next) =>
                setConfiguration((current) => ({
                  ...current,
                  filters: (current.filters ?? []).map((item, position) =>
                    position === index
                      ? {
                          ...item,
                          operator: next as "equals" | "contains",
                        }
                      : item,
                  ),
                }))
              }
              items={filterOperatorOptions.map((option) => ({
                value: option.value,
                label: t(option.labelKey),
              }))}
            >
              <SelectTrigger
                aria-label={t("dataSources.structured.filterOperator")}
              >
                <SelectValue>
                  {optionLabel(
                    filterOperatorOptions.map((option) => ({
                      value: option.value,
                      label: t(option.labelKey),
                    })),
                    filter.operator,
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {filterOperatorOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {t(option.labelKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              aria-label={t("dataSources.structured.filterValue")}
              value={filter.value}
              disabled={readOnly}
              onChange={(event) =>
                setConfiguration((current) => ({
                  ...current,
                  filters: (current.filters ?? []).map((item, position) =>
                    position === index
                      ? { ...item, value: event.target.value }
                      : item,
                  ),
                }))
              }
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("dataSources.structured.removeFilter")}
              disabled={readOnly}
              onClick={() => {
                filterRows.removeAt(index);
                setConfiguration((current) => ({
                  ...current,
                  filters: (current.filters ?? []).filter(
                    (_, position) => position !== index,
                  ),
                }));
              }}
            >
              <Trash2 size={15} aria-hidden="true" />
            </Button>
          </div>
        ))}
        {!readOnly && (configuration.filters?.length ?? 0) < 8 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="justify-self-start"
            onClick={() => {
              filterRows.append();
              setConfiguration((current) => ({
                ...current,
                filters: [
                  ...(current.filters ?? []),
                  { field: "title", operator: "contains", value: "" },
                ],
              }));
            }}
          >
            <Plus size={15} aria-hidden="true" />{" "}
            {t("dataSources.structured.addFilter")}
          </Button>
        )}
      </SettingsGroup>
      <div className="grid gap-4 @md:grid-cols-2">
        {/* An uploaded file has nothing to refresh from. */}
        {!configuration.uploaded && (
          <SelectField
            id="structured-refresh"
            label={t("dataSources.editor.refreshInterval")}
            value={configuration.refreshIntervalSeconds}
            options={options(refreshOptions)}
            disabled={readOnly}
            onChange={(refreshIntervalSeconds) =>
              updateConfiguration({ refreshIntervalSeconds })
            }
          />
        )}
        {provider === "csv" && (
          <SelectField
            id="csv-delimiter"
            label={t("dataSources.structured.delimiter")}
            value={configuration.delimiter ?? ""}
            options={options(delimiterOptions)}
            disabled={readOnly}
            onChange={(delimiter) => updateConfiguration({ delimiter })}
          />
        )}
        {provider === "json" && !inspection.isError && rootListField}
        {selectsDates && (
          <>
            {!dateUnread && <DateFormatField {...dateRows} />}
            <DateTimezoneField {...dateRows} />
          </>
        )}
      </div>
      <Field>
        <FieldLabel htmlFor="structured-empty-state">
          {t("dataSources.editor.emptyText")}
        </FieldLabel>
        <Input
          id="structured-empty-state"
          value={configuration.emptyState}
          disabled={readOnly}
          onChange={(event) =>
            updateConfiguration({ emptyState: event.target.value })
          }
        />
      </Field>
    </>
  );
  return (
    <DataSourceWorkspace
      session={session}
      moreOptions={moreOptions}
      moreOptionsInUse={Boolean(
        configuration.filterKeyword || configuration.filters?.length,
      )}
      data={
        <>
          <DataSourcePreview
            preview={preview}
            controls={
              selectsDates && (
                <DateInput
                  id="preview-date"
                  aria-label={t("dataSources.structured.previewDate")}
                  value={previewDate}
                  onChange={setPreviewDate}
                />
              )
            }
          >
            {(result) => (
              <PreviewTable
                label={t("dataSources.preview.title")}
                columns={previewColumns}
                rows={result.configuration.data.records}
              />
            )}
          </DataSourcePreview>
          {diagnostics.data && (
            <RefreshDiagnostics
              diagnostics={diagnostics.data}
              available={t("dataSources.diagnostics.items", {
                count: diagnostics.data.availableItemCount,
              })}
            />
          )}
        </>
      }
    >
      <SettingsSection title={t("dataSources.structured.connection")}>
        {provider === "csv" && (
          <CsvSourceInput
            configuration={configuration}
            readOnly={readOnly}
            onChange={updateConfiguration}
          />
        )}
        {provider === "feed" && (
          <Field>
            <FieldLabel htmlFor="structured-feed-preset">
              {t("dataSources.structured.feedPreset")}
            </FieldLabel>
            <Select
              value={
                FEED_PRESETS.some(
                  (preset) =>
                    preset.url !== "" &&
                    preset.url === (configuration.url ?? ""),
                )
                  ? (configuration.url ?? "")
                  : "custom"
              }
              disabled={readOnly}
              onValueChange={(next) =>
                setConfiguration((c) => ({
                  ...c,
                  url: (next === "custom" ? "https://" : next) ?? "https://",
                  uploadedContent: undefined,
                  uploaded: false,
                }))
              }
              items={FEED_PRESETS.map((preset) => ({
                value: preset.url === "" ? "custom" : preset.url,
                label: t(`dataSources.structured.feedPresetNames.${preset.id}`),
              }))}
            >
              <SelectTrigger
                id="structured-feed-preset"
                aria-label={t("dataSources.structured.feedPreset")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FEED_PRESETS.map((preset) => (
                  <SelectItem
                    key={preset.id}
                    value={preset.url === "" ? "custom" : preset.url}
                  >
                    {t(`dataSources.structured.feedPresetNames.${preset.id}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {t("dataSources.structured.feedPresetAttribution")}
            </p>
          </Field>
        )}
        {provider !== "csv" && (
          <Field>
            <FieldLabel htmlFor="structured-url">
              {t(
                provider === "json"
                  ? "dataSources.structured.apiUrl"
                  : "dataSources.structured.feedUrl",
              )}
            </FieldLabel>
            <Input
              id="structured-url"
              type="url"
              value={configuration.url ?? ""}
              placeholder={
                provider === "json"
                  ? "https://api.example.org/items"
                  : "https://example.org/feed.xml"
              }
              disabled={readOnly}
              onChange={(e) =>
                setConfiguration((c) => ({
                  ...c,
                  url: e.target.value,
                  uploadedContent: undefined,
                  uploaded: false,
                }))
              }
            />
          </Field>
        )}
      </SettingsSection>
      {connected && mapped && mapping && (
        <SettingsSection
          title={t("dataSources.structured.fields")}
          description={
            <StructuredDetectionNotice
              provider={provider}
              detectable={detectable || savedUpload}
              inspection={inspection}
            />
          }
        >
          {/* Detection finds the list. The path is asked for here only when it could not. */}
          {provider === "json" && inspection.isError && rootListField}
          <div className="grid gap-4 @md:grid-cols-2">
            {mappedDisplayFields.map((field) => {
              const key = mappingSlotForField[field]!;
              return (
                <MappingSelect
                  key={key}
                  label={t(mappingFieldKeys[key])}
                  value={mapping[key]}
                  fields={detectedFields}
                  placeholder={mappingPlaceholders[provider][key]}
                  disabled={readOnly}
                  onChange={(value) => updateMapping(key, value)}
                />
              );
            })}
          </div>
          <SettingsGroup
            title={t("dataSources.structured.extraFields")}
            description={t("dataSources.structured.extraFieldsHint")}
          >
            {Object.entries(mapping.valueFields ?? {}).map(
              ([label, path], index) => (
                <div
                  className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 rounded-lg border border-border p-3 @lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_9rem_auto] @lg:items-center @lg:border-0 @lg:p-0"
                  key={index}
                >
                  <Input
                    aria-label={t("dataSources.structured.valueLabel")}
                    value={label}
                    disabled={readOnly}
                    onChange={(event) =>
                      renameValueField(label, event.target.value)
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="@lg:order-last"
                    aria-label={t("dataSources.structured.removeValue", {
                      label,
                    })}
                    disabled={readOnly}
                    onClick={() => removeValueField(label)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </Button>
                  <div className="col-span-2 grid grid-cols-[minmax(0,1fr)_8.5rem] gap-2 @lg:contents">
                    <MappingControl
                      label={t("dataSources.structured.valuePath")}
                      value={path}
                      fields={detectedFields}
                      disabled={readOnly}
                      optional={false}
                      onChange={(value) => setValueField(label, value)}
                    />
                    <Select
                      value={mapping.valueFieldTypes?.[label] ?? "text"}
                      disabled={readOnly}
                      onValueChange={(next) =>
                        setValueFieldType(label, next as StructuredValueType)
                      }
                      items={options(valueTypeOptions)}
                    >
                      <SelectTrigger
                        className="w-full"
                        aria-label={t("dataSources.structured.valueType", {
                          label,
                        })}
                      >
                        <SelectValue>
                          {optionLabel(
                            options(valueTypeOptions),
                            mapping.valueFieldTypes?.[label] ?? "text",
                          )}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {options(valueTypeOptions).map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              ),
            )}
            {!readOnly && canAddValue && (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={addValueField}
                >
                  <Plus size={15} aria-hidden="true" />{" "}
                  {t("dataSources.structured.addField")}
                </Button>
                {unmappedTimestamps.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={addTimestampValues}
                  >
                    <Plus size={15} aria-hidden="true" />{" "}
                    {t("dataSources.structured.addTimestamps", {
                      count: unmappedTimestamps.length,
                    })}
                  </Button>
                )}
              </div>
            )}
          </SettingsGroup>
        </SettingsSection>
      )}
      {connected && (
        <SettingsSection title={t("dataSources.structured.whatToShow")}>
          {/* Feeds publish a fixed record, so the author chooses which parts of it to
            show, but only from the parts this feed carries. Mapped Sources have no
            such list: what they map is what they display. */}
          {!mapped && (
            <SettingsGroup
              title={t("dataSources.structured.displayedFields")}
              description={
                inspection.data &&
                t("dataSources.structured.feedItemsRead", {
                  count: inspection.data.rowCount,
                })
              }
            >
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {(
                  Object.keys(configuration.fields) as Array<
                    keyof StructuredSourceConfig["fields"]
                  >
                )
                  .filter(
                    (field) =>
                      !inspection.data ||
                      inspection.data.available[field] ||
                      configuration.fields[field],
                  )
                  .map((field) => (
                    // The wrapping label names the checkbox; an extra aria-label
                    // would double the accessible name ("Title Title").
                    <label
                      key={field}
                      className="flex items-center gap-2 text-sm"
                    >
                      <Checkbox
                        checked={configuration.fields[field]}
                        disabled={readOnly}
                        onCheckedChange={(checked) =>
                          updateConfiguration({
                            fields: {
                              ...configuration.fields,
                              [field]: checked === true,
                            },
                          })
                        }
                      />
                      <span>{t(structuredFieldKeys[field])}</span>
                    </label>
                  ))}
              </div>
            </SettingsGroup>
          )}
          {!mapped && (
            <label className="flex items-start gap-2 text-sm">
              <Switch
                checked={configuration.downloadImages === true}
                disabled={readOnly}
                onCheckedChange={(checked) =>
                  updateConfiguration({ downloadImages: checked === true })
                }
                aria-label={t("dataSources.structured.storePictures")}
                className="mt-0.5"
              />
              <span className="grid gap-0.5">
                <strong className="font-medium">
                  {t("dataSources.structured.storePictures")}
                </strong>
                <small className="text-xs text-muted-foreground">
                  {t("dataSources.structured.storePicturesHint")}
                </small>
              </span>
            </label>
          )}
          {choosesDates && (
            <>
              <ShowRowsField {...dateRows} />
              {selectsDates && dateUnread && <DateFormatField {...dateRows} />}
              <ShowRowsDetails {...dateRows} />
            </>
          )}
          <div className="grid gap-4 @md:grid-cols-2">
            <SelectField
              id="structured-sort"
              label={t("dataSources.structured.sort")}
              value={configuration.sort}
              options={options(sortOptions)}
              disabled={readOnly}
              onChange={(sort) => updateConfiguration({ sort })}
            />
            <Field>
              <FieldLabel htmlFor="structured-max-items">
                {t("dataSources.structured.maxItems")}
              </FieldLabel>
              <Input
                id="structured-max-items"
                type="number"
                min={1}
                max={200}
                value={configuration.maxItems}
                disabled={readOnly}
                onChange={(event) =>
                  updateConfiguration({ maxItems: Number(event.target.value) })
                }
              />
            </Field>
          </div>
        </SettingsSection>
      )}
    </DataSourceWorkspace>
  );
}
