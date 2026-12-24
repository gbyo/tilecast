import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Checkbox } from "../../components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import type {
  TransitSourceConfig,
  CAPAlertsSourceConfig,
  AirQualitySourceConfig,
} from "../../api/types";
import {
  defaultAirQualityStandard,
  useOrganizationRegionalProfile,
} from "../../settings/regionalProfile";
import { DataSourcePreview, PreviewTable } from "./DataSourcePreview";
import { SettingsGroup } from "./SettingsSection";
import { DataSourceWorkspace } from "./DataSourceWorkspace";
import { optionLabel } from "./shared";
import { isCompleteUrl, useLivePreview } from "./useLivePreview";
import {
  useDataSourceDraft,
  type DataSourceEditorProps,
} from "./useDataSourceDraft";

const feedModeOptions = [
  { value: "auto", labelKey: "dataSources.live.feedModeAuto" },
  { value: "cap", labelKey: "dataSources.live.feedModeCap" },
  { value: "index", labelKey: "dataSources.live.feedModeIndex" },
] as const;

const severityOptions = [
  { value: "unknown", labelKey: "dataSources.live.severityUnknown" },
  { value: "minor", labelKey: "dataSources.live.severityMinor" },
  { value: "moderate", labelKey: "dataSources.live.severityModerate" },
  { value: "severe", labelKey: "dataSources.live.severitySevere" },
  { value: "extreme", labelKey: "dataSources.live.severityExtreme" },
] as const;

const aqiStandardOptions = [
  {
    value: "",
    labelKey: "dataSources.live.selectAqiStandard",
  },
  { value: "us", labelKey: "dataSources.options.usAqi" },
  { value: "european", labelKey: "dataSources.options.europeanAqi" },
] as const;

const pollutantOptions = [
  "pm2_5",
  "pm10",
  "ozone",
  "nitrogen_dioxide",
  "alder_pollen",
  "birch_pollen",
  "grass_pollen",
  "ragweed_pollen",
];

export type LiveProvider = "transit" | "cap_alerts" | "air_quality";
type PreviewRecord = { id: string; values: Record<string, string> };
type LiveConfiguration =
  TransitSourceConfig | CAPAlertsSourceConfig | AirQualitySourceConfig;

function defaultLiveConfiguration(provider: LiveProvider): LiveConfiguration {
  const timezone = "UTC";
  if (provider === "transit")
    return {
      staticUrl: "https://",
      tripUpdatesUrl: "https://",
      serviceAlertsUrl: "",
      stopIds: [],
      routeIds: [],
      timezone,
      maximumDepartures: 40,
      realtimeRefreshSeconds: 60,
      staticRefreshHours: 24,
      stalenessLimitMinutes: 30,
    };
  if (provider === "cap_alerts")
    return {
      url: "https://",
      feedMode: "auto",
      preferredLanguage: "",
      minimumSeverity: "minor",
      includeAreaKeywords: [],
      excludeAreaKeywords: [],
      maximumAlerts: 50,
      refreshIntervalSeconds: 300,
      stalenessLimitHours: 24,
    };
  return {
    locationLabel: "",
    latitude: 0,
    longitude: 0,
    timezone,
    aqiStandard: undefined,
    pollutants: ["pm2_5", "pm10", "ozone", "nitrogen_dioxide"],
    forecastHours: 48,
    nonCommercialAccepted: false,
    refreshIntervalSeconds: 3600,
    stalenessLimitHours: 24,
  };
}

/** Whether the settings name something the Server can read. */
function canRead(provider: LiveProvider, configuration: LiveConfiguration) {
  if (provider === "transit") {
    const transit = configuration as TransitSourceConfig;
    return (
      isCompleteUrl(transit.staticUrl) && isCompleteUrl(transit.tripUpdatesUrl)
    );
  }
  if (provider === "cap_alerts")
    return isCompleteUrl((configuration as CAPAlertsSourceConfig).url);
  const airQuality = configuration as AirQualitySourceConfig;
  return Boolean(
    airQuality.locationLabel.trim() &&
    (airQuality.latitude || airQuality.longitude) &&
    airQuality.aqiStandard &&
    airQuality.nonCommercialAccepted,
  );
}

export function LiveDataSourceEditor({
  provider,
  ...props
}: DataSourceEditorProps & { provider: LiveProvider }) {
  const { dataSource, csrf } = props;
  const { t } = useTranslation(["content", "common"]);
  const regional = useOrganizationRegionalProfile();
  const touched = useRef(new Set<string>());
  const {
    configuration,
    setConfiguration,
    adjustConfiguration,
    locked: readOnly,
    unchangedId,
    session,
  } = useDataSourceDraft<LiveConfiguration>(props, provider, () => ({
    name: dataSource?.name ?? "",
    description: dataSource?.description ?? "",
    configuration:
      (dataSource?.configuration as LiveConfiguration | undefined) ??
      defaultLiveConfiguration(provider),
  }));
  useEffect(() => {
    if (dataSource || !regional.ready) return;
    adjustConfiguration((current) => {
      if (provider === "transit") {
        const transit = current as TransitSourceConfig;
        return touched.current.has("timezone")
          ? transit
          : { ...transit, timezone: regional.timezone };
      }
      if (provider === "air_quality") {
        const airQuality = current as AirQualitySourceConfig;
        return {
          ...airQuality,
          ...(touched.current.has("timezone")
            ? {}
            : { timezone: regional.timezone }),
          ...(touched.current.has("aqiStandard")
            ? {}
            : { aqiStandard: defaultAirQualityStandard(regional.region) }),
        };
      }
      return current;
    });
  }, [
    adjustConfiguration,
    dataSource,
    provider,
    regional.ready,
    regional.region,
    regional.timezone,
  ]);
  const preview = useLivePreview({
    configuration,
    ready: Boolean(unchangedId) || canRead(provider, configuration),
    load: () =>
      unchangedId
        ? api.previewSavedDatasetSource(unchangedId)
        : api.previewDatasetSource(provider, configuration, csrf),
  });
  const patch = (values: Partial<LiveConfiguration>) => {
    Object.keys(values).forEach((key) => touched.current.add(key));
    setConfiguration((current) => ({ ...current, ...values }));
  };
  const missingAqiStandard =
    provider === "air_quality" &&
    !(configuration as AirQualitySourceConfig).aqiStandard;
  const moreOptions =
    provider === "transit" ? (
      <>
        <Field>
          <FieldLabel htmlFor="transit-alerts-url">
            {t("dataSources.live.serviceAlertsUrl")}
          </FieldLabel>
          <Input
            id="transit-alerts-url"
            value={
              (configuration as TransitSourceConfig).serviceAlertsUrl ?? ""
            }
            disabled={readOnly}
            onChange={(event) =>
              patch({ serviceAlertsUrl: event.target.value })
            }
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="transit-route-ids">
            {t("dataSources.live.routeIds")}
          </FieldLabel>
          <Input
            id="transit-route-ids"
            value={
              (configuration as TransitSourceConfig).routeIds?.join(", ") ?? ""
            }
            disabled={readOnly}
            onChange={(event) =>
              patch({
                routeIds: event.target.value
                  .split(",")
                  .map((value) => value.trim())
                  .filter(Boolean),
              })
            }
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="transit-timezone">
            {t("dataSources.editor.ianaTimezone")}
          </FieldLabel>
          <Input
            id="transit-timezone"
            value={(configuration as TransitSourceConfig).timezone}
            disabled={readOnly}
            onChange={(event) => patch({ timezone: event.target.value })}
          />
        </Field>
      </>
    ) : provider === "cap_alerts" ? (
      <>
        <Field>
          <FieldLabel htmlFor="cap-language">
            {t("dataSources.live.preferredLanguage")}
          </FieldLabel>
          <Input
            id="cap-language"
            placeholder="en-US"
            value={
              (configuration as CAPAlertsSourceConfig).preferredLanguage ?? ""
            }
            disabled={readOnly}
            onChange={(event) =>
              patch({ preferredLanguage: event.target.value })
            }
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="cap-include-areas">
            {t("dataSources.live.includeAreas")}
          </FieldLabel>
          <Input
            id="cap-include-areas"
            value={
              (
                configuration as CAPAlertsSourceConfig
              ).includeAreaKeywords?.join(", ") ?? ""
            }
            disabled={readOnly}
            onChange={(event) =>
              patch({
                includeAreaKeywords: event.target.value
                  .split(",")
                  .map((value) => value.trim())
                  .filter(Boolean),
              })
            }
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="cap-exclude-areas">
            {t("dataSources.live.excludeAreas")}
          </FieldLabel>
          <Input
            id="cap-exclude-areas"
            value={
              (
                configuration as CAPAlertsSourceConfig
              ).excludeAreaKeywords?.join(", ") ?? ""
            }
            disabled={readOnly}
            onChange={(event) =>
              patch({
                excludeAreaKeywords: event.target.value
                  .split(",")
                  .map((value) => value.trim())
                  .filter(Boolean),
              })
            }
          />
        </Field>
      </>
    ) : (
      <Field>
        <FieldLabel htmlFor="air-quality-timezone">
          {t("dataSources.editor.ianaTimezone")}
        </FieldLabel>
        <Input
          id="air-quality-timezone"
          value={(configuration as AirQualitySourceConfig).timezone}
          disabled={readOnly}
          onChange={(event) => patch({ timezone: event.target.value })}
        />
      </Field>
    );
  return (
    <DataSourceWorkspace
      session={session}
      moreOptions={moreOptions}
      saveBlocked={missingAqiStandard}
      data={
        <DataSourcePreview preview={preview}>
          {(payload) =>
            payload.datasets.map((dataset) => (
              <section key={dataset.id} className="grid min-w-0 gap-2">
                <h3 className="text-sm font-medium">{dataset.id}</h3>
                {dataset.fields && dataset.records ? (
                  <PreviewTable
                    label={dataset.id}
                    columns={dataset.fields.map((field) => ({
                      key: field.key,
                      label: field.label,
                      value: (record: PreviewRecord) =>
                        record.values[field.key],
                    }))}
                    rows={dataset.records}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {t("dataSources.live.previewValues", {
                      count:
                        dataset.points?.length ??
                        Object.keys(dataset.values ?? {}).length,
                    })}
                  </p>
                )}
                {dataset.attribution && (
                  <small className="text-xs text-muted-foreground">
                    {dataset.attribution}
                  </small>
                )}
              </section>
            ))
          }
        </DataSourcePreview>
      }
    >
      {provider === "transit" && (
        <>
          <div className="grid gap-4 @md:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="transit-static-url">
                {t("dataSources.live.staticUrl")}
              </FieldLabel>
              <Input
                id="transit-static-url"
                value={(configuration as TransitSourceConfig).staticUrl}
                disabled={readOnly}
                onChange={(event) => patch({ staticUrl: event.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="transit-trip-url">
                {t("dataSources.live.tripUpdatesUrl")}
              </FieldLabel>
              <Input
                id="transit-trip-url"
                value={(configuration as TransitSourceConfig).tripUpdatesUrl}
                disabled={readOnly}
                onChange={(event) =>
                  patch({ tripUpdatesUrl: event.target.value })
                }
              />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="transit-stop-ids">
              {t("dataSources.live.stopIds")}
            </FieldLabel>
            <Textarea
              id="transit-stop-ids"
              value={(configuration as TransitSourceConfig).stopIds.join("\n")}
              disabled={readOnly}
              onChange={(event) =>
                patch({
                  stopIds: event.target.value
                    .split(/[\n,]/)
                    .map((value) => value.trim())
                    .filter(Boolean),
                })
              }
            />
          </Field>
        </>
      )}
      {provider === "cap_alerts" && (
        <>
          <div className="grid gap-4 @md:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="cap-url">
                {t("dataSources.live.capUrl")}
              </FieldLabel>
              <Input
                id="cap-url"
                value={(configuration as CAPAlertsSourceConfig).url}
                disabled={readOnly}
                onChange={(event) => patch({ url: event.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="cap-feed-mode">
                {t("dataSources.live.feedMode")}
              </FieldLabel>
              <Select
                value={(configuration as CAPAlertsSourceConfig).feedMode}
                disabled={readOnly}
                onValueChange={(next) =>
                  patch({
                    feedMode: next as CAPAlertsSourceConfig["feedMode"],
                  })
                }
                items={feedModeOptions.map((option) => ({
                  value: option.value,
                  label: t(option.labelKey),
                }))}
              >
                <SelectTrigger
                  id="cap-feed-mode"
                  aria-label={t("dataSources.live.feedMode")}
                >
                  <SelectValue>
                    {optionLabel(
                      feedModeOptions.map((option) => ({
                        value: option.value,
                        label: t(option.labelKey),
                      })),
                      (configuration as CAPAlertsSourceConfig).feedMode,
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {feedModeOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {t(option.labelKey)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="cap-severity">
                {t("dataSources.live.minimumSeverity")}
              </FieldLabel>
              <Select
                value={(configuration as CAPAlertsSourceConfig).minimumSeverity}
                disabled={readOnly}
                onValueChange={(next) =>
                  patch({
                    minimumSeverity:
                      next as CAPAlertsSourceConfig["minimumSeverity"],
                  })
                }
                items={severityOptions.map((option) => ({
                  value: option.value,
                  label: t(option.labelKey),
                }))}
              >
                <SelectTrigger
                  id="cap-severity"
                  aria-label={t("dataSources.live.minimumSeverity")}
                >
                  <SelectValue>
                    {optionLabel(
                      severityOptions.map((option) => ({
                        value: option.value,
                        label: t(option.labelKey),
                      })),
                      (configuration as CAPAlertsSourceConfig).minimumSeverity,
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {severityOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {t(option.labelKey)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
        </>
      )}
      {provider === "air_quality" && (
        <>
          <div className="grid gap-4 @md:grid-cols-2">
            {(
              [
                ["locationLabel", "dataSources.weather.locationLabel", "text"],
                ["latitude", "dataSources.weather.latitude", "number"],
                ["longitude", "dataSources.weather.longitude", "number"],
              ] as const
            ).map(([key, labelKey, type]) => (
              <Field
                key={key}
                className={
                  key === "locationLabel" ? "@md:col-span-2" : undefined
                }
              >
                <FieldLabel htmlFor={`air-quality-${key}`}>
                  {t(labelKey)}
                </FieldLabel>
                <Input
                  id={`air-quality-${key}`}
                  type={type}
                  step={type === "number" ? "0.0001" : undefined}
                  value={
                    (
                      configuration as unknown as Record<
                        string,
                        string | number
                      >
                    )[key]
                  }
                  disabled={readOnly}
                  onChange={(event) =>
                    patch({
                      [key]:
                        type === "number"
                          ? Number(event.target.value)
                          : event.target.value,
                    })
                  }
                />
              </Field>
            ))}
            <Field className="@md:col-span-2">
              <FieldLabel htmlFor="air-quality-standard">
                {t("dataSources.live.aqiStandard")}
              </FieldLabel>
              <Select
                value={
                  (configuration as AirQualitySourceConfig).aqiStandard ?? ""
                }
                disabled={readOnly}
                onValueChange={(next) =>
                  patch({
                    aqiStandard:
                      next === "us" || next === "european" ? next : undefined,
                  })
                }
                items={aqiStandardOptions.map((option) => ({
                  value: option.value,
                  label: t(option.labelKey),
                }))}
              >
                <SelectTrigger
                  id="air-quality-standard"
                  aria-label={t("dataSources.live.aqiStandard")}
                >
                  <SelectValue>
                    {optionLabel(
                      aqiStandardOptions.map((option) => ({
                        value: option.value,
                        label: t(option.labelKey),
                      })),
                      (configuration as AirQualitySourceConfig).aqiStandard ??
                        "",
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {aqiStandardOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {t(option.labelKey)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldDescription>
                {t("dataSources.live.aqiStandardHint")}
              </FieldDescription>
            </Field>
          </div>
          <SettingsGroup title={t("dataSources.live.measurements")}>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {pollutantOptions.map((pollutant) => (
                // The wrapping label names the checkbox; no extra aria-label.
                <label
                  key={pollutant}
                  className="flex items-center gap-2 text-sm"
                >
                  <Checkbox
                    checked={(
                      configuration as AirQualitySourceConfig
                    ).pollutants.includes(pollutant)}
                    disabled={readOnly}
                    onCheckedChange={(checked) => {
                      const values = (configuration as AirQualitySourceConfig)
                        .pollutants;
                      patch({
                        pollutants:
                          checked === true
                            ? [...values, pollutant]
                            : values.filter((value) => value !== pollutant),
                      });
                    }}
                  />
                  <span>{pollutant.replaceAll("_", " ").toUpperCase()}</span>
                </label>
              ))}
            </div>
          </SettingsGroup>
          {/* The wrapping label names the switch; no extra aria-label. */}
          <label className="flex items-center gap-2 text-sm">
            <Switch
              checked={
                (configuration as AirQualitySourceConfig).nonCommercialAccepted
              }
              disabled={readOnly}
              onCheckedChange={(checked) =>
                patch({ nonCommercialAccepted: checked === true })
              }
            />
            <span>{t("dataSources.live.nonCommercial")}</span>
          </label>
          <FieldDescription>
            {t("dataSources.live.commercialHint")}
          </FieldDescription>
        </>
      )}
      {dataSource && (
        <Alert>
          <AlertDescription>
            {t("dataSources.live.suggestedWidgets", {
              suggestions: t(
                provider === "transit"
                  ? "dataSources.live.suggestionsTransit"
                  : provider === "cap_alerts"
                    ? "dataSources.live.suggestionsCapAlerts"
                    : "dataSources.live.suggestionsAirQuality",
              ),
            })}
          </AlertDescription>
        </Alert>
      )}
    </DataSourceWorkspace>
  );
}
