import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpCircle, Monitor } from "lucide-react";
import type {
  PlayerRelease,
  Screen,
  UpdateRecommendation,
} from "../../api/types";
import { Input } from "../../components/ui/input";
import { Button } from "../../components/ui/button";
import { Badge } from "../../components/ui/badge";
import {
  Card,
  CardContent,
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
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../../components/ui/empty";
import { screenUpdateTab } from "../../playerPlatform";
import { artifactIdentity, familyLabel, plannable } from "./model";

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
  const { t } = useTranslation(["settings", "common"]);
  const [search, setSearch] = useState("");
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
    return { screen, recommendation, release, status };
  });
  const available = rows.filter((row) => row.status === "available");
  const current = rows.filter((row) => row.status === "current");
  const updating = rows.filter((row) => row.status === "updating");
  const matching = rows.filter(({ screen }) =>
    screen.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const groups = new Map<string, { release: PlayerRelease; ids: string[] }>();
  for (const row of matching) {
    if (
      row.status !== "available" ||
      !row.release ||
      !plannable(row.release, owner)
    )
      continue;
    const group = groups.get(row.release.id) ?? {
      release: row.release,
      ids: [],
    };
    group.ids.push(row.screen.id);
    groups.set(row.release.id, group);
  }
  return (
    <section
      className="grid min-w-0 gap-5"
      aria-label={t("updates.overview.title")}
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {(
          [
            ["available", available.length],
            ["current", current.length],
            ["updating", updating.length],
          ] as const
        ).map(([status, count]) => (
          <Card key={status} size="sm">
            <CardContent className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm text-muted-foreground">
                {t(`updates.overview.status.${status}`)}
              </span>
              <span className="text-xl font-semibold tabular-nums">
                {count}
              </span>
            </CardContent>
          </Card>
        ))}
      </div>
      {manageable &&
        [...groups.values()].some((group) => group.ids.length > 1) && (
          <Card size="sm">
            <CardHeader>
              <CardTitle>{t("updates.overview.availableBuilds")}</CardTitle>
            </CardHeader>
            <CardContent>
              <ItemGroup className="gap-2">
                {[...groups.values()]
                  .filter((group) => group.ids.length > 1)
                  .map(({ release, ids }) => (
                    <Item
                      key={release.id}
                      variant="outline"
                      className="flex-wrap"
                    >
                      <ItemMedia variant="icon">
                        <ArrowUpCircle aria-hidden="true" />
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle>{release.versionName}</ItemTitle>
                        <ItemDescription>
                          {artifactIdentity(release, t)}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions>
                        <Button onClick={() => onReview(release.id, ids)}>
                          {t("updates.overview.reviewScreens", {
                            count: ids.length,
                          })}
                        </Button>
                      </ItemActions>
                    </Item>
                  ))}
              </ItemGroup>
            </CardContent>
          </Card>
        )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">
          {t("updates.console.screens")}
        </h2>
        <Input
          className="w-full sm:max-w-64"
          aria-label={t("updates.overview.search")}
          placeholder={t("updates.overview.search")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      {matching.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{t("updates.overview.noScreens")}</EmptyTitle>
            <EmptyDescription>
              {t("updates.overview.noScreensHint")}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ItemGroup className="gap-2">
          {[...matching]
            .sort(
              (a, b) =>
                Number(b.status === "available") -
                  Number(a.status === "available") ||
                Number(b.status === "updating") -
                  Number(a.status === "updating") ||
                a.screen.name.localeCompare(b.screen.name),
            )
            .map(({ screen, release, status, recommendation }) => {
              const family = screenUpdateTab(screen);
              return (
                <Item key={screen.id} variant="outline" className="flex-wrap">
                  <ItemMedia variant="icon">
                    <Monitor aria-hidden="true" />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle>{screen.name}</ItemTitle>
                    <ItemDescription className="line-clamp-none break-words">
                      {family && familyLabel(family, t)}
                      {screen.playerArchitecture
                        ? ` · ${screen.playerArchitecture}`
                        : ""}
                      {" · "}
                      {screen.playerVersion ||
                        t("updates.overview.status.unknown")}
                      {release && status === "available"
                        ? ` → ${release.versionName}`
                        : ""}
                    </ItemDescription>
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
                  <ItemActions className="flex flex-wrap">
                    <Badge
                      variant={status === "available" ? "default" : "outline"}
                    >
                      {t(`updates.overview.status.${status}`)}
                    </Badge>
                    {manageable &&
                      status === "available" &&
                      release &&
                      plannable(release, owner) && (
                        <Button
                          variant="outline"
                          aria-label={t("updates.overview.updateScreen", {
                            name: screen.name,
                          })}
                          onClick={() => onReview(release.id, [screen.id])}
                        >
                          {t("updates.overview.update")}
                        </Button>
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
