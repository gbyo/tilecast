import { useTranslation } from "react-i18next";
import { ArrowRight, ArrowUpCircle, Download, Monitor } from "lucide-react";
import type { PlayerRelease, Screen, ScreenGroup } from "../../api/types";
import { AdaptiveWorkflow } from "@/native-presentation/AdaptiveWorkflow";
import {
  DeployAlerts,
  DeployFooter,
  DeployReleaseStage,
  DeployRolloutStage,
  DeployStageIntro,
  DeployTargetStage,
} from "./DeployUpdateStages";
import { useDeployUpdateModel } from "./DeployUpdateModel";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Alert, AlertDescription } from "../../components/ui/alert";
import {
  Progress,
  ProgressLabel,
  ProgressValue,
} from "../../components/ui/progress";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../components/ui/card";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../../components/ui/item";
import { Spinner } from "../../components/ui/spinner";
import { useFormatLocale } from "../../i18n";
import { formatBytes } from "../../lib/formatBytes";
import { artifactIdentity, deployable, releaseReadiness } from "./model";
import { releaseUpdateTab } from "../../playerPlatform";

export function DeployUpdateSheet({
  embedded = false,
  releases,
  screens,
  groups,
  preselected,
  initialScreenIds,
  canPrepare = false,
  onClose,
  onCreated,
}: {
  embedded?: boolean;
  releases: PlayerRelease[];
  screens: Screen[];
  groups: ScreenGroup[];
  preselected?: string;
  initialScreenIds?: string[];
  canPrepare?: boolean;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const locale = useFormatLocale();
  const model = useDeployUpdateModel({
    releases,
    screens,
    groups,
    preselected,
    initialScreenIds,
    canPrepare,
    onClose,
    onCreated,
  });
  const description = t("updates.console.step", {
    stage: model.stage,
    title: t(`updates.console.steps.${model.stageKey}`),
  });
  const title = model.quick
    ? t("updates.overview.reviewTitle")
    : t("updates.panel.deployAction");
  const selectedRelease = model.release;
  const selectedFamily = selectedRelease && releaseUpdateTab(selectedRelease);

  // Native sheet dismissal arrives over an asynchronous bridge. Keep its
  // chrome locked during preparation; footer Cancel aborts before dismissal.
  return (
    <AdaptiveWorkflow
      frame="wide"
      bodyClassName="grid content-start gap-5"
      embedded={embedded}
      nativeTitle={t("updates.panel.deployAction")}
      busy={model.submitting || (embedded && model.preparing)}
      open
      onOpenChange={(open) => !open && model.dismiss()}
      title={title}
      description={model.quick ? t("updates.overview.reviewHint") : description}
      footer={
        <DeployFooter
          stage={model.stage}
          pending={model.deploy.isPending}
          releaseReady={model.releaseReady}
          targetsReady={model.targetsReady}
          rolloutReady={model.rolloutReady}
          onBack={model.goBack}
          onContinue={model.continue}
          onDeploy={model.startDeploy}
          quick={model.quick}
          preparing={model.preparing}
        />
      }
    >
      <fieldset
        disabled={model.deploy.isPending}
        className="grid min-w-0 gap-4"
      >
        {!model.quick && (
          <DeployStageIntro stage={model.stage} stageKey={model.stageKey} />
        )}
        {model.quick && model.stage === 3 && (
          <section className="grid min-w-0 gap-3">
            {selectedRelease && (
              <Card size="sm">
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="flex items-center gap-2 text-base wrap-anywhere">
                      <ArrowUpCircle
                        className="size-4 shrink-0"
                        aria-hidden="true"
                      />
                      {selectedRelease.versionName}
                    </CardTitle>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-auto min-h-7 whitespace-normal"
                      onClick={model.changeVersion}
                    >
                      {t("updates.overview.changeVersion")}
                    </Button>
                  </div>
                  <CardDescription>
                    {artifactIdentity(selectedRelease, t)} ·{" "}
                    {formatBytes(selectedRelease.apkSizeBytes, locale)}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-2">
                  <Badge variant="outline">
                    {selectedRelease.channel === "beta"
                      ? t("updates.panel.channelBeta")
                      : t("updates.panel.channelStable")}
                  </Badge>
                  <Badge
                    variant={
                      deployable(selectedRelease) ? "secondary" : "outline"
                    }
                    className="h-auto whitespace-normal"
                  >
                    {releaseReadiness(selectedRelease, t).label}
                  </Badge>
                </CardContent>
              </Card>
            )}
            {!selectedRelease && (
              <Alert variant="destructive">
                <AlertDescription>
                  {t("updates.overview.planChanged")}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={model.changeVersion}
                  >
                    {t("updates.overview.changeVersion")}
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">
                {t("updates.console.selectedCount", {
                  count: model.selected.length,
                })}
              </h2>
              {model.preview.isFetching && (
                <span
                  role="status"
                  className="flex items-center gap-2 text-xs text-muted-foreground"
                >
                  <Spinner />
                  {t("updates.console.checkingCompatibility")}
                </span>
              )}
            </div>
            <ItemGroup render={<ul />} className="gap-1">
              {model.selected.map((target) => {
                const screen = screens.find((item) => item.id === target.value);
                return (
                  <Item
                    key={target.value}
                    render={<li />}
                    variant="outline"
                    size="sm"
                  >
                    <ItemMedia variant="icon">
                      <Monitor aria-hidden="true" />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{target.label}</ItemTitle>
                      <ItemDescription className="flex flex-wrap items-center gap-1 line-clamp-none wrap-anywhere">
                        <span>
                          {t("updates.overview.installedVersion", {
                            version:
                              screen?.playerVersion ||
                              t("updates.overview.status.unknown"),
                          })}
                        </span>
                        {selectedRelease && (
                          <>
                            <ArrowRight
                              className="size-3.5"
                              aria-hidden="true"
                            />
                            <span className="font-medium text-foreground">
                              {t("updates.overview.targetVersion", {
                                version: selectedRelease.versionName,
                              })}
                            </span>
                          </>
                        )}
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                );
              })}
            </ItemGroup>
          </section>
        )}
        {model.stage === 1 && (
          <DeployReleaseStage
            releases={
              model.quick && model.release
                ? releases.filter(
                    (release) =>
                      releaseUpdateTab(release) === selectedFamily &&
                      ((selectedFamily !== "edge" &&
                        selectedFamily !== "windows") ||
                        release.architecture === selectedRelease?.architecture),
                  )
                : releases
            }
            releaseId={model.releaseId}
            onReleaseChange={model.chooseRelease}
            canPrepare={canPrepare}
          />
        )}
        {model.stage === 2 && (
          <DeployTargetStage
            release={model.release}
            screens={screens}
            groups={groups}
            choices={model.choices}
            selected={model.selected}
            search={model.search}
            candidateById={model.candidateById}
            candidatesFetching={model.candidates.isFetching}
            candidatesError={model.candidates.error}
            candidatesReady={!!model.candidates.data}
            previewFetching={model.preview.isFetching}
            result={model.result}
            onSelectedChange={model.setSelected}
            onSearchChange={model.setSearch}
          />
        )}
        {model.stage === 3 && (
          <DeployRolloutStage
            release={model.release}
            result={model.result}
            mode={model.mode}
            windowStart={model.windowStart}
            canary={model.canary}
            canarySize={model.canarySize}
            invalidWindow={model.invalidWindow}
            invalidCanary={model.invalidCanary}
            onModeChange={model.setMode}
            onWindowStartChange={model.setWindowStart}
            onCanaryChange={model.setCanary}
            onCanarySizeChange={model.setCanarySize}
          />
        )}
      </fieldset>
      {model.release &&
        (!deployable(model.release) || model.preparing) &&
        model.stage === 3 && (
          <Alert>
            <Download aria-hidden="true" />
            <AlertDescription>
              {t("updates.overview.prepareHint")}
              {model.preparing && (
                <Progress
                  value={
                    model.release.cacheStatus === "downloading"
                      ? Math.min(
                          100,
                          Math.round(
                            (model.release.downloadedBytes /
                              Math.max(1, model.release.apkSizeBytes)) *
                              100,
                          ),
                        )
                      : null
                  }
                  className="w-full"
                >
                  <ProgressLabel>
                    {releaseReadiness(model.release, t).label}
                  </ProgressLabel>
                  {model.release.cacheStatus === "downloading" && (
                    <ProgressValue />
                  )}
                </Progress>
              )}
            </AlertDescription>
          </Alert>
        )}
      <DeployAlerts
        stage={model.stage}
        previewError={model.preview.error}
        candidatesError={model.candidates.error}
        blocked={model.blocked}
        result={model.result}
        deployError={model.deploy.error}
        onRetry={() => {
          void model.preview.refetch();
          void model.candidates.refetch();
        }}
      />
    </AdaptiveWorkflow>
  );
}
