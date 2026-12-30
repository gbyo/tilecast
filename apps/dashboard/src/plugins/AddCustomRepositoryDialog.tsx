import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert } from "lucide-react";
import { useNavigate } from "react-router";
import { useNativePresentation } from "@/native-presentation/presentationContext";
import { apiErrorMessage } from "../i18n";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Field, FieldLabel } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { Spinner } from "../components/ui/spinner";
import { AdaptiveWorkflow } from "@/native-presentation/AdaptiveWorkflow";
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
  const repositoryInput = useRef<HTMLInputElement>(null);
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
      {
        packageId: review.packageId,
        repository: review.repositoryUrl,
        digest: review.digest,
      },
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
    <AdaptiveWorkflow
      focusBody
      embedded={embedded}
      title={t("store.add.title")}
      description={t("store.add.description")}
      initialFocus={repositoryInput}
      busy={install.isPending}
      open={open}
      onOpenChange={(next) => {
        if (!next && !install.isPending) close();
      }}
      footer={
        <>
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
        </>
      }
    >
      <div className="grid min-w-0 grid-cols-1 gap-4 wrap-anywhere">
        <Field>
          <FieldLabel htmlFor="custom-repository-url">
            {t("store.add.urlLabel")}
          </FieldLabel>
          <div className="flex min-w-0 gap-2">
            <Input
              ref={repositoryInput}
              id="custom-repository-url"
              autoFocus={embedded}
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
    </AdaptiveWorkflow>
  );
}
