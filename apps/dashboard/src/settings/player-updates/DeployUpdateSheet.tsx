import { useTranslation } from "react-i18next";
import type { PlayerRelease, Screen, ScreenGroup } from "../../api/types";
import { UpdateSurface } from "./UpdateSurface";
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
import { Progress } from "../../components/ui/progress";
import { deployable } from "./model";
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

  return (
    <UpdateSurface
      embeddedTitle={embedded ? t("updates.panel.deployAction") : undefined}
      busy={model.deploy.isPending}
      open
      onOpenChange={(open) => !open && !model.deploy.isPending && onClose()}
      title={t("updates.panel.deployAction")}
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
          onDeploy={() => model.deploy.mutate()}
          quick={model.quick}
          preparing={model.preparing}
        />
      }
      presentation="dialog"
    >
      <fieldset
        disabled={model.deploy.isPending}
        className="grid min-w-0 gap-4"
      >
        {!model.quick && (
          <DeployStageIntro stage={model.stage} stageKey={model.stageKey} />
        )}
        {model.quick && model.stage === 3 && (
          <section className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold">
                {t("updates.console.screens")}
              </h2>
              <Button
                variant="ghost"
                size="sm"
                disabled={model.deploy.isPending}
                onClick={model.changeVersion}
              >
                {t("updates.overview.changeVersion")}
              </Button>
            </div>
            {model.selected.map((target) => (
              <div
                key={target.value}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
              >
                <span className="font-medium">{target.label}</span>
                <Badge variant="outline">
                  {screens.find((screen) => screen.id === target.value)
                    ?.playerVersion || "—"}{" "}
                  → {model.release?.versionName}
                </Badge>
              </div>
            ))}
          </section>
        )}
        {model.stage === 1 && (
          <DeployReleaseStage
            releases={
              model.quick && model.release
                ? releases.filter(
                    (release) =>
                      releaseUpdateTab(release) ===
                      releaseUpdateTab(model.release!),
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
      {model.release && !deployable(model.release) && model.stage === 3 && (
        <Alert>
          <AlertDescription>
            {t("updates.overview.prepareHint")}
            {model.preparing && (
              <Progress
                value={Math.min(
                  100,
                  Math.round(
                    (model.release.downloadedBytes /
                      Math.max(1, model.release.apkSizeBytes)) *
                      100,
                  ),
                )}
                aria-label={t("updates.overview.preparing")}
              />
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
    </UpdateSurface>
  );
}
