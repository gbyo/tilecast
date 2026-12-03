import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowRight,
  ArrowUpCircle,
  CircleCheck,
  CircleHelp,
  Layers,
  Monitor,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type {
  PlayerRelease,
  Screen,
  UpdateRecommendation,
} from "../../api/types";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "../../components/ui/input-group";
import { Button } from "../../components/ui/button";
import { Badge } from "../../components/ui/badge";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../components/ui/card";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../../components/ui/item";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { screenUpdateTab } from "../../playerPlatform";
import {
  artifactIdentity,
  deployable,
  familyLabel,
  plannable,
  releaseReadiness,
} from "./model";

type Filter = "all" | "available" | "current" | "updating" | "other";
const filters = [
  { value: "available", icon: ArrowUpCircle },
  { value: "current", icon: CircleCheck },
  { value: "updating", icon: RefreshCw },
  { value: "other", icon: CircleHelp },
] as const;

function filterFor(
  status: UpdateRecommendation["status"],
): Exclude<Filter, "all"> {
  return status === "unknown" || status === "unavailable" ? "other" : status;
}

export function FleetUpdateOverview({
  screens,
  releases,
  recommendations,
  manageable,
  owner,
  onReview,
  onOpenDeployment,
}: {
  screens: Screen[];
  releases: PlayerRelease[];
  recommendations: UpdateRecommendation[];
  manageable: boolean;
  owner: boolean;
  onReview: (releaseId: string, screenIds: string[]) => void;
  onOpenDeployment: (id: string) => void;
}) {
  const { t } = useTranslation(["settings", "common", "screens"]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  // A refresh must never silently replace the exact build a user selected.
  const [selection, setSelection] = useState<Map<string, string>>(
    () => new Map(),
  );
  function changeFilter(value: Filter) {
    setFilter(value);
    setSelection(new Map());
  }
  function changeSearch(value: string) {
    setSearch(value);
    setSelection(new Map());
  }
  const counts = { available: 0, current: 0, updating: 0, other: 0 };
  const byId = new Map(recommendations.map((item) => [item.screenId, item]));
  const releaseById = new Map(releases.map((item) => [item.id, item]));
  const rows = screens.map((screen) => {
    const recommendation = byId.get(screen.id);
    const release = recommendation?.releaseId
      ? releaseById.get(recommendation.releaseId)
      : undefined;
    const status =
      recommendation?.status === "available" && !release
        ? "unknown"
        : (recommendation?.status ?? "unknown");
    counts[filterFor(status)]++;
    return {
      screen,
      recommendation,
      release,
      status,
      eligible:
        manageable &&
        status === "available" &&
        !!release &&
        plannable(release, owner),
    };
  });
  const matching = rows.filter(
    ({ screen, status }) =>
      (filter === "all" || filterFor(status) === filter) &&
      screen.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const eligible = matching.filter((row) => row.eligible);
  const selected = eligible.filter(
    ({ screen, release }) => selection.get(screen.id) === release!.id,
  );
  const groups = new Map<string, { release: PlayerRelease; ids: string[] }>();
  for (const row of selection.size ? selected : eligible) {
    const group = groups.get(row.release!.id) ?? {
      release: row.release!,
      ids: [],
    };
    group.ids.push(row.screen.id);
    groups.set(row.release!.id, group);
  }
  const bulk = [...groups.values()].filter(
    (group) => selected.length > 0 || group.ids.length > 1,
  );
  return (
    <section
      className="grid min-w-0 gap-5"
      aria-label={t("updates.overview.title")}
    >
      <div
        role="group"
        aria-label={t("updates.overview.statusFilter")}
        className="grid grid-cols-2 gap-2 lg:grid-cols-4"
      >
        {filters.map(({ value, icon: Icon }) => (
          <Button
            key={value}
            variant={filter === value ? "secondary" : "outline"}
            aria-pressed={filter === value}
            onClick={() => changeFilter(filter === value ? "all" : value)}
            className="h-auto min-w-0 flex-col items-start justify-start gap-2 whitespace-normal px-3 py-3 text-start aria-pressed:border-primary"
          >
            <span className="flex w-full items-center justify-between gap-2">
              <span className="text-2xl font-semibold tabular-nums">
                {counts[value]}
              </span>
              <Icon className="text-muted-foreground" aria-hidden="true" />
            </span>
            <span className="text-xs text-muted-foreground">
              {value === "other"
                ? t("updates.overview.other")
                : t(`updates.overview.status.${value}`)}
            </span>
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">
            {t("updates.console.screens")}
          </h2>
          <p className="text-sm text-muted-foreground" role="status">
            {t("screens:list.resultCount", {
              filtered: matching.length,
              total: rows.length,
            })}
          </p>
        </div>
        <InputGroup className="w-full sm:max-w-64">
          <InputGroupAddon>
            <Search aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            aria-label={t("updates.overview.search")}
            placeholder={t("updates.overview.search")}
            value={search}
            onChange={(event) => changeSearch(event.target.value)}
          />
          {search && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                size="icon-xs"
                aria-label={t("screens:list.clearSearch")}
                onClick={() => changeSearch("")}
              >
                <X aria-hidden="true" />
              </InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>
      </div>
      {filter !== "all" && (
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">
            {filter === "other"
              ? t("updates.overview.other")
              : t(`updates.overview.status.${filter}`)}
          </Badge>
          <Button size="sm" variant="ghost" onClick={() => changeFilter("all")}>
            {t("screens:list.allLabel")}
            <X aria-hidden="true" />
          </Button>
        </div>
      )}
      {(eligible.length > 0 || (manageable && selection.size > 0)) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2">
          <label className="flex min-h-8 cursor-pointer items-center gap-3 text-sm any-pointer-coarse:min-h-11">
            <Checkbox
              aria-label={t("updates.overview.selectVisible")}
              disabled={!eligible.length}
              checked={
                eligible.length > 0 && selected.length === eligible.length
              }
              indeterminate={
                selected.length > 0 && selected.length < eligible.length
              }
              onCheckedChange={(checked) =>
                setSelection(
                  checked
                    ? new Map(
                        eligible.map(({ screen, release }) => [
                          screen.id,
                          release!.id,
                        ]),
                      )
                    : new Map(),
                )
              }
            />
            {t("updates.overview.selectVisible")}
          </label>
          {selection.size > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm" role="status">
                {t("updates.console.selectedCount", { count: selected.length })}
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setSelection(new Map())}
              >
                {t("updates.panel.clearSelection")}
              </Button>
            </div>
          )}
          {selection.size > selected.length && (
            <p
              role="status"
              className="basis-full text-xs text-muted-foreground"
            >
              {t("updates.overview.selectionChanged")}
            </p>
          )}
        </div>
      )}
      {bulk.length > 0 && (
        <Card size="sm">
          <CardHeader>
            <CardTitle>
              {t(
                selection.size
                  ? "updates.overview.selectedTitle"
                  : "updates.overview.availableBuilds",
              )}
            </CardTitle>
            <CardDescription>{t("updates.overview.buildHint")}</CardDescription>
          </CardHeader>
          <CardContent>
            <ItemGroup className="gap-2" render={<ul />}>
              {bulk.map(({ release, ids }) => (
                <Item
                  key={release.id}
                  render={<li />}
                  variant="muted"
                  className="flex-wrap"
                >
                  <ItemMedia variant="icon">
                    <Layers aria-hidden="true" />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{release.versionName}</ItemTitle>
                    <ItemDescription
                      id={`update-build-${release.id}`}
                      className="line-clamp-none wrap-anywhere"
                    >
                      {artifactIdentity(release, t)}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions className="max-w-full">
                    <Button
                      className="h-auto min-h-8 whitespace-normal"
                      aria-describedby={`update-build-${release.id}`}
                      onClick={() => onReview(release.id, ids)}
                    >
                      {ids.length === 1
                        ? t("updates.overview.reviewScreen")
                        : t("updates.overview.reviewScreens", {
                            count: ids.length,
                          })}
                      <ArrowRight aria-hidden="true" />
                    </Button>
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          </CardContent>
        </Card>
      )}
      {matching.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Search aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("updates.overview.noScreens")}</EmptyTitle>
            <EmptyDescription>
              {t("updates.overview.noScreensHint")}
            </EmptyDescription>
          </EmptyHeader>
          {(search || filter !== "all") && (
            <EmptyContent>
              <Button
                variant="outline"
                onClick={() => {
                  changeFilter("all");
                  changeSearch("");
                }}
              >
                {t("screens:list.clearFilters")}
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <ItemGroup className="gap-2" render={<ul />}>
          {[...matching]
            .sort(
              (a, b) =>
                Number(b.status === "available") -
                  Number(a.status === "available") ||
                Number(b.status === "updating") -
                  Number(a.status === "updating") ||
                a.screen.name.localeCompare(b.screen.name),
            )
            .map(({ screen, release, status, recommendation, eligible }) => {
              const family = screenUpdateTab(screen);
              const checked =
                eligible && selection.get(screen.id) === release!.id;
              return (
                <Item
                  key={screen.id}
                  render={<li />}
                  variant="outline"
                  data-selected={checked}
                  className="flex-wrap items-start data-[selected=true]:border-primary data-[selected=true]:bg-muted/30"
                >
                  {eligible ? (
                    <div className="flex min-h-8 items-center px-1 any-pointer-coarse:min-h-11">
                      <Checkbox
                        aria-label={t("updates.overview.selectScreen", {
                          name: screen.name,
                        })}
                        checked={checked}
                        onCheckedChange={(next) =>
                          setSelection((previous) => {
                            const updated = new Map(previous);
                            if (next) updated.set(screen.id, release!.id);
                            else updated.delete(screen.id);
                            return updated;
                          })
                        }
                      />
                    </div>
                  ) : (
                    <ItemMedia variant="icon" className="min-h-8 px-1">
                      <Monitor aria-hidden="true" />
                    </ItemMedia>
                  )}
                  <ItemContent className="min-w-0 basis-48">
                    <ItemTitle>
                      {screen.name}
                      <Badge
                        variant="outline"
                        className="h-auto whitespace-normal"
                      >
                        {t(`screens:status.${screen.status}`)}
                      </Badge>
                    </ItemTitle>
                    <ItemDescription className="line-clamp-none wrap-anywhere">
                      {[
                        family && familyLabel(family, t),
                        screen.playerArchitecture,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </ItemDescription>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                      <span className="text-muted-foreground wrap-anywhere">
                        {t("updates.overview.installedVersion", {
                          version:
                            screen.playerVersion ||
                            t("updates.overview.status.unknown"),
                        })}
                      </span>
                      {release && status === "available" && (
                        <>
                          <ArrowRight
                            className="size-3.5 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <span className="font-medium wrap-anywhere">
                            {t("updates.overview.recommendedVersion", {
                              version: release.versionName,
                            })}
                          </span>
                        </>
                      )}
                    </div>
                    {recommendation?.reason && (
                      <p className="text-xs text-muted-foreground">
                        {recommendation.reason}
                      </p>
                    )}
                    {manageable &&
                      status === "available" &&
                      release &&
                      !plannable(release, owner) && (
                        <p className="text-xs text-muted-foreground">
                          {t("updates.overview.ownerPrepare")}
                        </p>
                      )}
                  </ItemContent>
                  <ItemActions className="flex max-w-full flex-wrap self-center">
                    <Badge
                      variant={status === "available" ? "secondary" : "outline"}
                      className="h-auto max-w-full whitespace-normal"
                    >
                      {t(`updates.overview.status.${status}`)}
                    </Badge>
                    {eligible && (
                      <Button
                        variant="outline"
                        aria-label={t("updates.overview.updateScreen", {
                          name: screen.name,
                        })}
                        onClick={() => onReview(release!.id, [screen.id])}
                      >
                        <ArrowUpCircle aria-hidden="true" />
                        {t("updates.overview.update")}
                      </Button>
                    )}
                    {eligible && release && !deployable(release) && (
                      <Badge
                        variant="outline"
                        className="h-auto whitespace-normal"
                      >
                        {releaseReadiness(release, t).label}
                      </Badge>
                    )}
                    {status === "updating" && recommendation?.deploymentId && (
                      <Button
                        variant="outline"
                        onClick={() =>
                          onOpenDeployment(recommendation.deploymentId!)
                        }
                      >
                        {t("updates.console.viewRollout")}
                      </Button>
                    )}
                  </ItemActions>
                </Item>
              );
            })}
        </ItemGroup>
      )}
    </section>
  );
}
