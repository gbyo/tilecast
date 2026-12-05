import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CloudSun, Link2, Plus, Siren, TriangleAlert, X } from "lucide-react";
import { Link } from "react-router";
import {
  ApiError,
  PluginPage,
  apiErrorMessage,
  useFormatLocale,
  useNavigationWarning,
  usePluginTranslation,
  useStudioSession,
  type PluginT,
} from "@tilecast/studio";
import { api } from "./api";
import type {
  NWSAlertRule,
  NWSAlertSettings,
  NWSAlertSettingsDocument,
} from "./types";
import en from "./locales/en.json";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import { Badge } from "@tilecast/studio/ui/badge";
import { Button, buttonVariants } from "@tilecast/studio/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@tilecast/studio/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@tilecast/studio/ui/empty";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSeparator,
  FieldSet,
} from "@tilecast/studio/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@tilecast/studio/ui/item";
import {
  NativeSelect,
  NativeSelectOption,
} from "@tilecast/studio/ui/native-select";
import { Spinner } from "@tilecast/studio/ui/spinner";
import { Switch } from "@tilecast/studio/ui/switch";

type EmergencyT = PluginT<typeof en>;

const nwsAreas = [
  ["AL", "Alabama"],
  ["AK", "Alaska"],
  ["AZ", "Arizona"],
  ["AR", "Arkansas"],
  ["CA", "California"],
  ["CO", "Colorado"],
  ["CT", "Connecticut"],
  ["DE", "Delaware"],
  ["DC", "District of Columbia"],
  ["FL", "Florida"],
  ["GA", "Georgia"],
  ["HI", "Hawaii"],
  ["ID", "Idaho"],
  ["IL", "Illinois"],
  ["IN", "Indiana"],
  ["IA", "Iowa"],
  ["KS", "Kansas"],
  ["KY", "Kentucky"],
  ["LA", "Louisiana"],
  ["ME", "Maine"],
  ["MD", "Maryland"],
  ["MA", "Massachusetts"],
  ["MI", "Michigan"],
  ["MN", "Minnesota"],
  ["MS", "Mississippi"],
  ["MO", "Missouri"],
  ["MT", "Montana"],
  ["NE", "Nebraska"],
  ["NV", "Nevada"],
  ["NH", "New Hampshire"],
  ["NJ", "New Jersey"],
  ["NM", "New Mexico"],
  ["NY", "New York"],
  ["NC", "North Carolina"],
  ["ND", "North Dakota"],
  ["OH", "Ohio"],
  ["OK", "Oklahoma"],
  ["OR", "Oregon"],
  ["PA", "Pennsylvania"],
  ["RI", "Rhode Island"],
  ["SC", "South Carolina"],
  ["SD", "South Dakota"],
  ["TN", "Tennessee"],
  ["TX", "Texas"],
  ["UT", "Utah"],
  ["VT", "Vermont"],
  ["VA", "Virginia"],
  ["WA", "Washington"],
  ["WV", "West Virginia"],
  ["WI", "Wisconsin"],
  ["WY", "Wyoming"],
  ["AS", "American Samoa"],
  ["GU", "Guam"],
  ["MP", "Northern Mariana Islands"],
  ["PR", "Puerto Rico"],
  ["VI", "U.S. Virgin Islands"],
] as const;

const severityKeys = {
  Minor: "rules.severity.minor",
  Moderate: "rules.severity.moderate",
  Severe: "rules.severity.severe",
  Extreme: "rules.severity.extreme",
} as const;

const queryKeys = {
  overview: ["nws-alerts", "overview"],
  settings: ["plugin-settings", "emergency_alerts"],
  rules: ["nws-alerts", "rules"],
  connections: ["nws-alerts", "connections"],
} as const;

/**
 * The Emergency Alerts overview: the monitor, its health, the alerts the
 * rules answer now, and the rules. The host stores the monitor settings and
 * the rules and generates the rule, settings, and connection pages; this
 * page adds the NWS location picker and the poll health.
 *
 * It lives under Plugins rather than in Settings because it is a feature
 * an installation opts into. Settings keeps the manual-takeover and command
 * policy that applies whether or not this plugin is used at all.
 */
export function EmergencyAlertsPage() {
  const { t } = usePluginTranslation("emergency_alerts", en);
  const locale = useFormatLocale();
  const session = useStudioSession();
  const editable = session.canManage;
  const queryClient = useQueryClient();
  const overview = useQuery({
    queryKey: queryKeys.overview,
    queryFn: api.overview,
    refetchInterval: 30_000,
  });
  const settings = useQuery({
    queryKey: queryKeys.settings,
    queryFn: api.settings,
  });
  const rules = useQuery({ queryKey: queryKeys.rules, queryFn: api.rules });
  const connections = useQuery({
    queryKey: queryKeys.connections,
    queryFn: api.connections,
  });
  const [enabled, setEnabled] = useState(false);
  const [areas, setAreas] = useState<string[]>([]);
  const [zones, setZones] = useState<string[]>([]);
  const [selectedArea, setSelectedArea] = useState("");
  const [selectedZone, setSelectedZone] = useState("");
  const [pollInterval, setPollInterval] = useState(120);
  const [baseline, setBaseline] = useState<NWSAlertSettingsDocument>();
  const [conflict, setConflict] = useState(false);
  const dirty =
    baseline !== undefined &&
    (enabled !== (baseline.values.enabled ?? false) ||
      JSON.stringify(areas) !== JSON.stringify(baseline.values.areas ?? []) ||
      JSON.stringify(zones) !== JSON.stringify(baseline.values.zones ?? []) ||
      pollInterval !== (baseline.values.pollIntervalSeconds ?? 120));
  const navigationDialog = useNavigationWarning({
    dirty: editable && dirty,
    title: t("leaveTitle"),
    body: t("leaveBody"),
  });
  const hydrate = (document: NWSAlertSettingsDocument) => {
    const values = document.values;
    setEnabled(values.enabled ?? false);
    setAreas(values.areas ?? []);
    setZones(values.zones ?? []);
    setSelectedArea(values.areas?.[0] ?? values.zones?.[0]?.slice(0, 2) ?? "");
    setSelectedZone("");
    setPollInterval(values.pollIntervalSeconds ?? 120);
    setBaseline(document);
    setConflict(false);
  };
  useEffect(() => {
    if (!settings.data || dirty || settings.data === baseline) return;
    hydrate(settings.data);
  }, [settings.data, baseline, dirty]);

  // The settings keep the chosen connection. An installation with one NWS
  // connection uses it without asking.
  const nwsConnections = (connections.data?.items ?? []).filter(
    (item) => item.definition === "nws",
  );
  const connection =
    baseline?.values.connection ??
    (nwsConnections.length === 1 ? nwsConnections[0]!.id : undefined);
  const needsConnection = connections.isSuccess && !connection;
  const zoneOptions = useQuery({
    queryKey: ["nws-zones", selectedArea, connection],
    queryFn: () => api.zones(selectedArea, connection ?? ""),
    enabled: selectedArea !== "" && !!connection,
    staleTime: 24 * 60 * 60_000,
  });

  const refresh = () =>
    Promise.all(
      Object.values(queryKeys).map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
  const saveMonitor = useMutation({
    mutationFn: () => {
      const values: NWSAlertSettings = {
        enabled,
        areas,
        zones,
        pollIntervalSeconds: pollInterval,
      };
      if (connection) values.connection = connection;
      return api.saveSettings(
        values,
        baseline?.revision ?? 0,
        session.csrfToken,
      );
    },
    onSuccess: (next) => {
      queryClient.setQueryData(queryKeys.settings, next);
      hydrate(next);
      void queryClient.invalidateQueries({ queryKey: queryKeys.overview });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        setConflict(true);
      }
    },
  });
  const poll = useMutation({
    mutationFn: () => api.poll(session.csrfToken),
    onSuccess: refresh,
  });
  const monitor = overview.data?.monitor;
  const ruleName = (id: string) =>
    rules.data?.items.find((item) => item.id === id)?.name ?? "";
  return (
    <PluginPage
      pluginId="emergency_alerts"
      title={t("title")}
      description={t("description")}
    >
      {navigationDialog}
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{t("prepare.title")}</h2>
          </CardTitle>
          <CardDescription>{t("prepare.description")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Link
            className={buttonVariants({ variant: "outline", size: "sm" })}
            to="/playlists"
          >
            {t("prepare.managePlaylists")}
          </Link>
          <Link
            className={buttonVariants({ variant: "outline", size: "sm" })}
            to="/screens"
          >
            {t("prepare.takeoverNow")}
          </Link>
          <Link
            className={buttonVariants({ variant: "outline", size: "sm" })}
            to="/settings/operations/takeover"
          >
            {t("prepare.takeoverDefaults")}
          </Link>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{t("monitor.title")}</h2>
          </CardTitle>
          <CardDescription>{t("monitor.description")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5">
          <Alert>
            <TriangleAlert aria-hidden="true" />
            <AlertTitle>{t("monitor.safetyTitle")}</AlertTitle>
            <AlertDescription>{t("monitor.safetyBody")}</AlertDescription>
          </Alert>
          {needsConnection && (
            <Alert>
              <Link2 aria-hidden="true" />
              <AlertTitle>{t("monitor.connectionTitle")}</AlertTitle>
              <AlertDescription>
                <p>{t("monitor.connectionBody")}</p>
                {editable && (
                  <Link
                    className={buttonVariants({
                      variant: "outline",
                      size: "sm",
                    })}
                    to="connections/new"
                  >
                    {t("monitor.connectionAction")}
                  </Link>
                )}
              </AlertDescription>
            </Alert>
          )}
          <FieldGroup>
            <Field orientation="horizontal">
              <Switch
                id="nws-enabled"
                checked={enabled}
                disabled={!editable}
                onCheckedChange={(next) => setEnabled(next)}
              />
              <FieldContent>
                <FieldLabel htmlFor="nws-enabled">
                  {t("monitor.enabledLabel")}
                </FieldLabel>
                <FieldDescription>{t("monitor.enabledHint")}</FieldDescription>
              </FieldContent>
            </Field>
            <FieldSeparator />
            <FieldSet>
              <FieldLegend>{t("monitor.coverageLegend")}</FieldLegend>
              <FieldDescription>{t("monitor.coverageHint")}</FieldDescription>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="nws-state">
                    {t("monitor.stateLabel")}
                  </FieldLabel>
                  <NativeSelect
                    id="nws-state"
                    className="w-full"
                    value={selectedArea}
                    disabled={!editable}
                    onChange={(event) => {
                      setSelectedArea(event.target.value);
                      setSelectedZone("");
                    }}
                  >
                    <NativeSelectOption value="">
                      {t("monitor.statePlaceholder")}
                    </NativeSelectOption>
                    {nwsAreas.map(([code, name]) => (
                      <NativeSelectOption key={code} value={code}>
                        {name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-fit"
                    disabled={
                      !editable || !selectedArea || areas.includes(selectedArea)
                    }
                    onClick={() => setAreas(addUnique(areas, selectedArea))}
                  >
                    <Plus data-icon="inline-start" aria-hidden="true" />
                    {t("monitor.monitorState")}
                  </Button>
                </Field>
                <Field>
                  <FieldLabel htmlFor="nws-zone">
                    {t("monitor.zoneLabel")}
                  </FieldLabel>
                  <NativeSelect
                    id="nws-zone"
                    className="w-full"
                    value={selectedZone}
                    disabled={
                      !editable || !selectedArea || zoneOptions.isLoading
                    }
                    onChange={(event) => setSelectedZone(event.target.value)}
                  >
                    <NativeSelectOption value="">
                      {zoneOptions.isLoading
                        ? t("monitor.loadingLocations")
                        : t("monitor.locationPlaceholder")}
                    </NativeSelectOption>
                    {zoneOptions.data?.items.map((item) => (
                      <NativeSelectOption key={item.id} value={item.id}>
                        {t("monitor.zoneWithType", {
                          name: item.name,
                          type:
                            item.type === "county"
                              ? t("monitor.county")
                              : t("monitor.forecastZone"),
                        })}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-fit"
                    disabled={
                      !editable || !selectedZone || zones.includes(selectedZone)
                    }
                    onClick={() => {
                      setZones(addUnique(zones, selectedZone));
                      setSelectedZone("");
                    }}
                  >
                    <Plus data-icon="inline-start" aria-hidden="true" />
                    {t("monitor.addLocation")}
                  </Button>
                  {zoneOptions.isError && (
                    <FieldError>{t("monitor.zonesError")}</FieldError>
                  )}
                </Field>
              </div>
              <div
                className="flex flex-wrap items-center gap-1.5"
                aria-label={t("monitor.monitoredLocations")}
              >
                {areas.map((area) => (
                  <Badge key={area} variant="secondary" className="pr-0.5">
                    {t("monitor.entireState", { name: areaName(area) })}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="size-4 rounded-full"
                      aria-label={t("monitor.removeState", {
                        name: areaName(area),
                      })}
                      disabled={!editable}
                      onClick={() =>
                        setAreas(areas.filter((item) => item !== area))
                      }
                    >
                      <X aria-hidden="true" />
                    </Button>
                  </Badge>
                ))}
                {zones.map((zone) => (
                  <Badge key={zone} variant="secondary" className="pr-0.5">
                    {zoneLabel(zone, zoneOptions.data?.items ?? [], t)}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="size-4 rounded-full"
                      aria-label={t("monitor.removeZone", { name: zone })}
                      disabled={!editable}
                      onClick={() =>
                        setZones(zones.filter((item) => item !== zone))
                      }
                    >
                      <X aria-hidden="true" />
                    </Button>
                  </Badge>
                ))}
                {areas.length + zones.length === 0 && (
                  <span className="text-sm text-muted-foreground">
                    {t("monitor.noLocations")}
                  </span>
                )}
              </div>
            </FieldSet>
            <FieldSeparator />
            <Field>
              <FieldLabel htmlFor="nws-interval">
                {t("monitor.pollLabel")}
              </FieldLabel>
              <NativeSelect
                id="nws-interval"
                value={pollInterval}
                disabled={!editable}
                onChange={(event) =>
                  setPollInterval(Number(event.target.value))
                }
              >
                {pollIntervals(pollInterval).map(([seconds, key]) => (
                  <NativeSelectOption key={seconds} value={seconds}>
                    {key ? t(key) : t("monitor.intervals.custom", { seconds })}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <FieldDescription>{t("monitor.pollHint")}</FieldDescription>
            </Field>
          </FieldGroup>
          {errorText(saveMonitor.error ?? poll.error) && (
            <Alert variant="destructive">
              <AlertDescription>
                {errorText(saveMonitor.error ?? poll.error)}
                {conflict && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void settings.refetch().then((next) => {
                        if (next.isSuccess) {
                          hydrate(next.data);
                          saveMonitor.reset();
                        }
                      });
                    }}
                  >
                    {t("monitor.reloadSettings")}
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}
          {monitor && (
            <dl className="grid grid-cols-2 gap-3 rounded-xl bg-muted/50 p-4 text-sm sm:grid-cols-4">
              {[
                {
                  term: t("monitor.lastSuccess"),
                  value: dateText(
                    monitor.lastSuccessAt,
                    locale,
                    t("monitor.never"),
                  ),
                },
                {
                  term: t("monitor.lastAttempt"),
                  value: dateText(
                    monitor.lastPolledAt,
                    locale,
                    t("monitor.never"),
                  ),
                },
                {
                  term: t("monitor.matchedRules"),
                  value: String(monitor.lastMatchedCount),
                },
                {
                  term: t("monitor.health"),
                  value: monitor.lastErrorCode || t("monitor.healthy"),
                },
              ].map(({ term, value }) => (
                <div key={term} className="grid gap-0.5">
                  <dt className="text-xs text-muted-foreground">{term}</dt>
                  <dd className="font-medium">{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </CardContent>
        <CardFooter className="flex-wrap gap-2">
          <Button
            type="button"
            // Saving before the stored settings load would submit component
            // defaults and replace the saved monitor.
            disabled={
              !editable || !baseline || conflict || saveMonitor.isPending
            }
            onClick={() => saveMonitor.mutate()}
          >
            {saveMonitor.isPending && (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            )}
            {t("monitor.saveMonitor")}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!editable || poll.isPending}
            onClick={() => poll.mutate()}
          >
            {poll.isPending ? t("monitor.checking") : t("monitor.checkNow")}
          </Button>
        </CardFooter>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{t("rules.title")}</h2>
          </CardTitle>
          <CardDescription>{t("rules.description")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {(rules.data?.items.length ?? 0) === 0 ? (
            <p className="text-sm text-muted-foreground">{t("rules.empty")}</p>
          ) : (
            <ItemGroup className="gap-2">
              {rules.data?.items.map((item) => (
                <Item
                  key={item.id}
                  variant="outline"
                  size="sm"
                  render={<Link to={`rules/${item.id}`} />}
                >
                  <ItemContent>
                    <ItemTitle>
                      {item.name}
                      <Badge variant={item.enabled ? "default" : "secondary"}>
                        {item.enabled
                          ? t("rules.enabledBadge")
                          : t("rules.disabledBadge")}
                      </Badge>
                    </ItemTitle>
                    <ItemDescription>{ruleSummary(item, t)}</ItemDescription>
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
          )}
        </CardContent>
        {editable && (
          <CardFooter className="flex-wrap gap-2">
            <Link className={buttonVariants({ size: "sm" })} to="rules/new">
              <Plus data-icon="inline-start" aria-hidden="true" />
              {t("rules.addRuleButton")}
            </Link>
            <Link
              className={buttonVariants({ variant: "outline", size: "sm" })}
              to="rules"
            >
              {t("rules.manage")}
            </Link>
          </CardFooter>
        )}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{t("active.title")}</h2>
          </CardTitle>
          <CardDescription>{t("active.description")}</CardDescription>
        </CardHeader>
        <CardContent>
          {(overview.data?.activeAlerts.length ?? 0) === 0 ? (
            <Empty className="py-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <CloudSun aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>{t("active.emptyTitle")}</EmptyTitle>
                <EmptyDescription>{t("active.emptyBody")}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ItemGroup className="gap-2">
              {overview.data?.activeAlerts.map((item) => (
                <Item
                  key={`${item.alertId}:${item.ruleId}`}
                  variant="outline"
                  size="sm"
                >
                  <ItemMedia variant="icon">
                    <Siren aria-hidden="true" />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{item.event}</ItemTitle>
                    <ItemDescription>
                      {item.headline || item.areaDescription}
                    </ItemDescription>
                    {ruleName(item.ruleId) && (
                      <ItemDescription>
                        {t("active.rule", { name: ruleName(item.ruleId) })}
                      </ItemDescription>
                    )}
                  </ItemContent>
                  <ItemActions>
                    <Badge variant="destructive">{item.severity}</Badge>
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          )}
        </CardContent>
      </Card>
    </PluginPage>
  );
}

/** The interval choices, with a stored value outside them kept. */
const pollIntervals = (current: number) => {
  const choices: Array<[number, LocaleIntervalKey | null]> = [
    [60, "monitor.intervals.oneMinute"],
    [120, "monitor.intervals.twoMinutes"],
    [300, "monitor.intervals.fiveMinutes"],
    [900, "monitor.intervals.fifteenMinutes"],
  ];
  if (!choices.some(([seconds]) => seconds === current)) {
    choices.push([current, null]);
    choices.sort(([left], [right]) => left - right);
  }
  return choices;
};
type LocaleIntervalKey =
  | "monitor.intervals.oneMinute"
  | "monitor.intervals.twoMinutes"
  | "monitor.intervals.fiveMinutes"
  | "monitor.intervals.fifteenMinutes";

const addUnique = (items: string[], value: string) =>
  value && !items.includes(value) ? [...items, value] : items;
const areaName = (code: string) =>
  nwsAreas.find(([area]) => area === code)?.[1] ?? code;
const zoneLabel = (
  id: string,
  items: Array<{ id: string; name: string; type: string }>,
  t: EmergencyT,
) => {
  const zone = items.find((item) => item.id === id);
  return zone
    ? t("monitor.zoneWithType", {
        name: zone.name,
        type:
          zone.type === "county"
            ? t("monitor.county")
            : t("monitor.forecastZone"),
      })
    : id;
};
const dateText = (value: string | undefined, locale: string, never: string) =>
  value ? new Date(value).toLocaleString(locale) : never;
const errorText = (error: unknown) =>
  error instanceof Error ? apiErrorMessage(error) : "";

/** One line about a rule: its events, its threshold, and its response. */
export const ruleSummary = (
  rule: Pick<
    NWSAlertRule,
    "eventNames" | "minimumSeverity" | "responseMode" | "presentationMode"
  >,
  t: EmergencyT,
) => {
  const events = rule.eventNames?.length
    ? rule.eventNames.join(", ")
    : t("rules.allEventTypes");
  const severity = t(
    severityKeys[rule.minimumSeverity] ?? "rules.severity.severe",
  );
  return `${events} · ${severity}+ · ${emergencyDisplayLabel(rule, t)}`;
};

export const emergencyDisplayLabel = (
  rule: Pick<NWSAlertRule, "responseMode" | "presentationMode">,
  t: EmergencyT,
) => {
  if (rule.responseMode === "ticker") return t("displaySummary.ticker");
  if (rule.presentationMode === "playlist") return t("displaySummary.playlist");
  return t("displaySummary.builtin");
};
