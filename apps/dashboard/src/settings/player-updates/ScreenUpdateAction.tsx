import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { Screen } from "../../api/types";
import { useAuth } from "../../auth/AuthProvider";
import { hasCapability } from "../../auth/capabilities";
import { playerUpdateQueries } from "../../data/playerUpdates";
import { screenUpdateTab, releaseUpdateTab } from "../../playerPlatform";
import { Button } from "../../components/ui/button";
import {
  presentationPath,
  useOpenNativeWorkflow,
} from "../../native-presentation/openNativePresentation";
import { DeployUpdateSheet } from "./DeployUpdateSheet";
import { UpdateDeploymentDetail } from "./UpdateDeploymentDetail";
import { plannable } from "./model";

/** The screen detail and update center share the same recommendation and
 * deployment workflow, including the native presentation when available. */
export function ScreenUpdateAction({ screen }: { screen: Screen }) {
  const { t } = useTranslation(["settings", "common"]);
  const auth = useAuth();
  const owner = hasCapability(auth.status, "player.releases");
  const manageable = hasCapability(auth.status, "screen.manage");
  const family = screenUpdateTab(screen);
  const enabled = !!family && manageable;
  const releases = useQuery({ ...playerUpdateQueries.releases(), enabled });
  const recommendations = useQuery({
    ...playerUpdateQueries.recommendations(),
    enabled: enabled && !!releases.data,
  });
  const openNative = useOpenNativeWorkflow();
  const [draft, setDraft] = useState<string>();
  const [deploymentId, setDeploymentId] = useState<string>();
  if (!enabled || !family) return null;
  const recommendation = recommendations.data?.items.find(
    (item) => item.screenId === screen.id,
  );
  const release = releases.data?.items.find(
    (item) => item.id === recommendation?.releaseId,
  );
  const familyReleases = (releases.data?.items ?? []).filter(
    (item) => releaseUpdateTab(item) === family,
  );
  return (
    <>
      {recommendation?.status === "available" && release && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="text-xs text-muted-foreground">
            {t("updates.overview.status.available")} · {release.versionName}
          </span>
          {plannable(release, owner) &&
          !releases.isError &&
          !recommendations.isError ? (
            <Button
              size="sm"
              variant="outline"
              aria-label={t("updates.overview.updateScreen", {
                name: screen.name,
              })}
              onClick={() =>
                openNative(
                  {
                    path: presentationPath(
                      "player-deploy",
                      family,
                      release.id,
                      screen.id,
                    ),
                    title: t("updates.panel.deployAction"),
                    size: "full",
                  },
                  () => setDraft(release.id),
                )
              }
            >
              {t("updates.overview.update")}
            </Button>
          ) : !plannable(release, owner) ? (
            <span className="text-xs text-muted-foreground">
              {t("updates.overview.ownerPrepare")}
            </span>
          ) : null}
        </div>
      )}
      {draft && (
        <DeployUpdateSheet
          releases={familyReleases}
          screens={[screen]}
          groups={[]}
          preselected={draft}
          initialScreenIds={[screen.id]}
          canPrepare={owner}
          onClose={() => setDraft(undefined)}
          onCreated={(id) => {
            setDraft(undefined);
            setDeploymentId(id);
          }}
        />
      )}
      {deploymentId && (
        <UpdateDeploymentDetail
          deploymentId={deploymentId}
          screens={[screen]}
          manageable={manageable}
          open
          onOpenChange={(open) => !open && setDeploymentId(undefined)}
        />
      )}
    </>
  );
}
