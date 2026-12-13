import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../auth/AuthProvider";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { screenQueries } from "../data/screens";
import {
  WorkflowContent,
  WorkflowDescription,
  WorkflowDialog,
  WorkflowFooter,
  WorkflowHeader,
  WorkflowTitle,
} from "../native-presentation/WorkflowDialog";
import { UploadPublish } from "./UploadPublish";

/**
 * Upload and publish from a screen with no default content: the same guided
 * publish as setup, opened from the Screen page.
 */
export function QuickPublishDialog({
  open,
  screenId,
  onClose,
}: {
  open: boolean;
  screenId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation(["setup", "common"]);
  const auth = useAuth();
  const [busy, setBusy] = useState(false);
  const screen = useQuery({
    ...screenQueries.detail(screenId),
    enabled: open,
  });
  const assignment = useQuery({
    ...screenQueries.assignment(screenId),
    enabled: open,
  });
  return (
    <WorkflowDialog
      title={t("publish.title")}
      busy={busy}
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <WorkflowContent className="sm:max-w-2xl">
        <WorkflowHeader>
          <WorkflowTitle>{t("publish.title")}</WorkflowTitle>
          <WorkflowDescription>
            {screen.data
              ? t("publish.description", { screen: screen.data.name })
              : t("publish.descriptionGeneric")}
          </WorkflowDescription>
        </WorkflowHeader>
        {screen.data ? (
          <UploadPublish
            screen={screen.data}
            assignment={assignment.data}
            csrfToken={auth.status?.csrfToken ?? ""}
            onAssigned={onClose}
            onBusyChange={setBusy}
          />
        ) : (
          <p role="status" className="flex items-center gap-2">
            <Spinner aria-hidden="true" />
            {t("common:status.loading")}
          </p>
        )}
        <WorkflowFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t("common:actions.close")}
          </Button>
        </WorkflowFooter>
      </WorkflowContent>
    </WorkflowDialog>
  );
}
