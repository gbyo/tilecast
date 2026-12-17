import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useParams, useSearchParams } from "react-router";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthProvider";
import { usePresentationChrome } from "../native-presentation/presentationContext";
import {
  DeploymentBody,
  DeploymentFooter,
  deploymentDescription,
  useUpdateDeployment,
} from "./player-updates/UpdateDeploymentDetail";
import { hasCapability } from "../auth/capabilities";

/**
 * An update deployment's per-screen status in a native presentation, at
 * /__native/modal/update-deployment/:id. It loads the deployment by id and
 * polls it, as the web Sheet and Drawer do, and renders the same summary,
 * screen list, and cancel and retry actions. The fleet list comes from this
 * page's own Studio session.
 */
export function UpdateDeploymentPresentation() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const auth = useAuth();
  const screens = useQuery({ queryKey: ["screens"], queryFn: api.screens });
  const manageable = hasCapability(auth.status, "screen.manage");
  return (
    <UpdateDeploymentBody
      deploymentId={id}
      initialFilter={params.get("focus") === "attention" ? "attention" : "all"}
      screens={screens.data?.items ?? []}
      manageable={manageable}
    />
  );
}

export function UpdateDeploymentBody(
  props: Parameters<typeof useUpdateDeployment>[0],
) {
  const { t } = useTranslation(["settings", "common"]);
  const state = useUpdateDeployment(props);
  usePresentationChrome({
    header: {
      title: state.deployment?.versionName ?? t("updates.deploymentTitle"),
      subtitle: deploymentDescription(state.deployment, t),
      navigation: "close",
      navigationLabel: t("common:actions.close"),
    },
    size: "full",
    dismissible: true,
  });
  return (
    <div className="flex min-h-full flex-col">
      <div className="grid flex-1 gap-4 p-4">
        <DeploymentBody state={state} />
      </div>
      {state.manageable && state.active && (
        <div className="sticky bottom-0 border-t border-border bg-background p-4">
          <DeploymentFooter state={state} />
        </div>
      )}
    </div>
  );
}
