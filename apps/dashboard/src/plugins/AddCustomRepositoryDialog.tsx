import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert } from "lucide-react";
import { useNavigate } from "react-router";
import { useNativePresentation } from "@/native-presentation/presentationContext";
import { apiErrorMessage } from "../i18n";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import {
  WorkflowDialog,
  WorkflowContent,
  WorkflowDescription,
  WorkflowFooter,
  WorkflowHeader,
  WorkflowTitle,
} from "@/native-presentation/WorkflowDialog";
import { Field, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { Spinner } from "../components/ui/spinner";
import { InstallReview } from "./InstallReview";
import { usePackageLifecycle } from "./pluginCatalog";

/**
 * Add a custom repository: paste a public GitHub URL, review what the
 * latest published release supplies, then install. Resolving persists
 * nothing; installing re-resolves fresh and binds the repository, so the
 * dialog closes onto the new store entry.
 */
export function AddCustomRepositoryDialog({
  embedded = false,
  open,
  onClose,
  csrfToken,
}: {
  embedded?: boolean;
  open: boolean;
  onClose: () => void;
  csrfToken: string;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const navigate = useNavigate();
  const presentation = useNativePresentation();
  const { resolve, install } = usePackageLifecycle(csrfToken);
  const [repository, setRepository] = useState("");
  // A review belongs to the URL it resolved; editing the field retires it
  // so Install never submits a repository other than the one shown.
  const [resolvedFor, setResolvedFor] = useState<string | null>(null);
  const review = resolvedFor === repository.trim() ? resolve.data : undefined;

  const close = () => {
    resolve.reset();
    install.reset();
    setRepository("");
    setResolvedFor(null);
    onClose();
  };

  const lookUp = () => {
    install.reset();
    setResolvedFor(repository.trim());
    resolve.mutate(repository.trim());
  };

  const installReviewed = () => {
    if (!review) return;
    install.mutate(
      { packageId: review.packageId, repository: review.repositoryUrl },
      {
        onSuccess: (installed) => {
          const path = `/plugins/store/${encodeURIComponent(installed.packageId)}`;
          if (embedded && presentation) {
            presentation.navigate(path);
          } else {
            close();
            void navigate(path);
          }
        },
      },
    );
  };

  return (
    <WorkflowDialog
      embedded={embedded}
      title={t("store.add.title")}
      busy={install.isPending}
      open={open}
      onOpenChange={(next) => {
        if (!next && !install.isPending) close();
      }}
    >
      <WorkflowContent>
        <WorkflowHeader>
          <WorkflowTitle>{t("store.add.title")}</WorkflowTitle>
          <WorkflowDescription>
            {t("store.add.description")}
          </WorkflowDescription>
        </WorkflowHeader>
        <div className="grid gap-4">
          <Field>
            <FieldLabel htmlFor="custom-repository-url">
              {t("store.add.urlLabel")}
            </FieldLabel>
            <div className="flex gap-2">
              <Input
                id="custom-repository-url"
                autoFocus
                inputMode="url"
                autoComplete="url"
                placeholder={t("store.add.urlPlaceholder")}
                value={repository}
                onChange={(event) => setRepository(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter" && repository.trim()) lookUp();
                }}
              />
              <Button
                variant="outline"
                disabled={!repository.trim() || resolve.isPending}
                onClick={lookUp}
              >
                {resolve.isPending && (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                )}
                {resolve.isPending
                  ? t("store.add.resolving")
                  : t("store.add.resolve")}
              </Button>
            </div>
          </Field>
          {resolve.error && (
            <Alert variant="destructive">
              <CircleAlert aria-hidden="true" />
              <AlertDescription>
                {apiErrorMessage(resolve.error)}
              </AlertDescription>
            </Alert>
          )}
          {review && <InstallReview review={review} />}
          {install.error && (
            <Alert variant="destructive">
              <CircleAlert aria-hidden="true" />
              <AlertDescription>
                {apiErrorMessage(install.error)}
              </AlertDescription>
            </Alert>
          )}
        </div>
        <WorkflowFooter>
          <Button
            variant="outline"
            type="button"
            disabled={install.isPending}
            onClick={close}
          >
            {t("common:actions.cancel")}
          </Button>
          <Button
            type="button"
            disabled={!review || install.isPending || !review.compatible}
            onClick={installReviewed}
          >
            {install.isPending && (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            )}
            {install.isPending
              ? t("store.add.installing")
              : t("store.add.install")}
          </Button>
        </WorkflowFooter>
      </WorkflowContent>
    </WorkflowDialog>
  );
}
