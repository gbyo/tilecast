import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import type { WeatherSourceConfig } from "../../api/types";
import {
  defaultWeatherUnits,
  useOrganizationRegionalProfile,
} from "../../settings/regionalProfile";
import { DataSourcePreview } from "./DataSourcePreview";
import { DataSourceWorkspace } from "./DataSourceWorkspace";
import { optionLabel } from "./shared";
import { useLivePreview } from "./useLivePreview";
import {
  useDataSourceDraft,
  type DataSourceEditorProps,
} from "./useDataSourceDraft";
import { savedWeatherConfiguration } from "./weatherTimezone";

const weatherUnitOptions = [
  { value: "imperial", labelKey: "dataSources.options.imperial" },
  { value: "metric", labelKey: "dataSources.options.metric" },
] as const;

export function WeatherDataSourceEditor(props: DataSourceEditorProps) {
  const { dataSource, csrf } = props;
  const { t } = useTranslation(["content", "common"]);
  const regional = useOrganizationRegionalProfile();
  const touched = useRef(new Set<keyof WeatherSourceConfig>());
  const {
    configuration,
    setConfiguration,
    adjustConfiguration,
    locked: readOnly,
    unchangedId,
    session,
  } = useDataSourceDraft<WeatherSourceConfig>(props, "weather", () => ({
    name: dataSource?.name ?? "",
    description: dataSource?.description ?? "",
    configuration: savedWeatherConfiguration(
      dataSource?.configuration as WeatherSourceConfig | undefined,
    ) ?? {
      locationLabel: "",
      latitude: 0,
      longitude: 0,
      timezone: "",
      units: "metric",
      forecastDays: 5,
      contact: "",
      refreshIntervalSeconds: 1800,
      stalenessLimitHours: 24,
    },
  }));
  useEffect(() => {
    if (dataSource || !regional.ready) return;
    adjustConfiguration((current) => ({
      ...current,
      timezone: touched.current.has("timezone")
        ? current.timezone
        : regional.timezone,
      units: touched.current.has("units")
        ? current.units
        : defaultWeatherUnits(regional.region),
    }));
  }, [
    adjustConfiguration,
    dataSource,
    regional.ready,
    regional.region,
    regional.timezone,
  ]);
  const preview = useLivePreview({
    configuration,
    ready: Boolean(
      unchangedId ||
      (configuration.locationLabel.trim() &&
        (configuration.latitude || configuration.longitude) &&
        /@.+\..|^https:\/\/.+\../.test(configuration.contact)),
    ),
    load: () =>
      unchangedId
        ? api.previewSavedRecordSource(unchangedId)
        : api.previewRecordSource("weather", configuration, csrf),
  });
  const set = <K extends keyof WeatherSourceConfig>(
    key: K,
    value: WeatherSourceConfig[K],
  ) => {
    touched.current.add(key);
    setConfiguration((current) => ({ ...current, [key]: value }));
  };
  return (
    <DataSourceWorkspace
      session={session}
      moreOptions={
        <Field>
          <FieldLabel htmlFor="weather-timezone">
            {t("dataSources.editor.timezone")}
          </FieldLabel>
          <Input
            id="weather-timezone"
            value={configuration.timezone}
            disabled={readOnly}
            onChange={(event) => set("timezone", event.target.value)}
          />
        </Field>
      }
      data={
        <DataSourcePreview preview={preview}>
          {(forecast) => (
            <>
              <div className="grid gap-2 @xl:grid-cols-2">
                {forecast.records.map((record) => (
                  <div
                    key={record.id}
                    className="grid gap-0.5 rounded-lg border p-3"
                  >
                    <strong className="text-sm font-medium">
                      {record.values.date ?? t("dataSources.weather.current")}
                    </strong>
                    <span className="text-sm text-muted-foreground">
                      {record.values.condition}{" "}
                      {record.values.temperature
                        ? `${record.values.temperature}${record.values.temperatureUnit}`
                        : `${record.values.high}${record.values.temperatureUnit} / ${record.values.low}${record.values.temperatureUnit}`}
                    </span>
                  </div>
                ))}
              </div>
              <small className="text-xs text-muted-foreground">
                {forecast.attribution}
              </small>
            </>
          )}
        </DataSourcePreview>
      }
    >
      <div className="grid gap-4 @md:grid-cols-2">
        <Field className="@md:col-span-2">
          <FieldLabel htmlFor="weather-location">
            {t("dataSources.weather.locationLabel")}
          </FieldLabel>
          <Input
            id="weather-location"
            value={configuration.locationLabel}
            disabled={readOnly}
            onChange={(event) => set("locationLabel", event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="weather-latitude">
            {t("dataSources.weather.latitude")}
          </FieldLabel>
          <Input
            id="weather-latitude"
            type="number"
            step="0.0001"
            value={configuration.latitude}
            disabled={readOnly}
            onChange={(event) => set("latitude", Number(event.target.value))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="weather-longitude">
            {t("dataSources.weather.longitude")}
          </FieldLabel>
          <Input
            id="weather-longitude"
            type="number"
            step="0.0001"
            value={configuration.longitude}
            disabled={readOnly}
            onChange={(event) => set("longitude", Number(event.target.value))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="weather-units">
            {t("dataSources.weather.units")}
          </FieldLabel>
          <Select
            value={configuration.units}
            disabled={readOnly}
            onValueChange={(next) =>
              set("units", next as WeatherSourceConfig["units"])
            }
            items={weatherUnitOptions.map((option) => ({
              value: option.value,
              label: t(option.labelKey),
            }))}
          >
            <SelectTrigger
              id="weather-units"
              aria-label={t("dataSources.weather.units")}
            >
              <SelectValue>
                {optionLabel(
                  weatherUnitOptions.map((option) => ({
                    value: option.value,
                    label: t(option.labelKey),
                  })),
                  configuration.units,
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {weatherUnitOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {t(option.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="weather-forecast-days">
            {t("dataSources.weather.forecastDays")}
          </FieldLabel>
          <Input
            id="weather-forecast-days"
            type="number"
            min={1}
            max={7}
            value={configuration.forecastDays}
            disabled={readOnly}
            onChange={(event) =>
              set("forecastDays", Number(event.target.value))
            }
          />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="weather-contact">
          {t("dataSources.weather.contact")}
        </FieldLabel>
        <Input
          id="weather-contact"
          value={configuration.contact}
          disabled={readOnly}
          onChange={(event) => set("contact", event.target.value)}
        />
        <FieldDescription>
          {t("dataSources.weather.contactHint")}
        </FieldDescription>
      </Field>
    </DataSourceWorkspace>
  );
}
