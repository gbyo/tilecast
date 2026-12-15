import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert } from "lucide-react";
import { apiErrorMessage } from "../../i18n";
import type {
  GitHubInstallReview,
  InstalledPackage,
  PackageAdoptionPlan,
} from "../../api/types";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { AdaptiveWorkflow } from "@/native-presentation/AdaptiveWorkflow";
import { PackageAdoptionReview } from "./PackageAdoptionReview";
import { ReviewBody } from "./ReviewBody";

/**
 * The install review and the update review in one shell: a dialog on wide
 * viewports, a drawer on phones, with Cancel and the confirming action kept
 * in view while the body scrolls. Confirming installs or updates exactly the
 * digest the review resolved, as before.
 */
export function PackageReviewDialog({
  embedded = false,
  open,
  onOpenChange,
  review,
  installed,
  adoption,
  updatePlane,
  canConfirm,
  confirming,
  onConfirm,
  error,
}: {
  embedded?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  review: GitHubInstallReview;
  /** Present for an update: the installed package being replaced. */
  installed?: InstalledPackage;
  /**
   * Present for an update that hands the legacy managed presentation to a
   * feed. Confirming then needs the operator's explicit agreement.
   */
  adoption?: PackageAdoptionPlan;
  updatePlane?: "repository" | "catalog";
  canConfirm: boolean;
  confirming: boolean;
  /** adoptLegacy is true when the operator confirmed the adoption. */
  onConfirm: (adoptLegacy: boolean) => void;
  /** A failure of the confirming operation, shown beside the action. */
  error?: unknown;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const updating = installed !== undefined;
  const name = review.manifest.name;
  // Consent belongs to one review of one artifact and one move. Closing the
  // review or a change of either discards it, so a reopened review asks again.
  const consentKey = `${open}:${review.digest}:${adoption?.feed ?? ""}:${adoption?.dataSource.id ?? ""}`;
  const [consent, setConsent] = useState({ key: consentKey, confirmed: false });
  if (consent.key !== consentKey) {
    setConsent({ key: consentKey, confirmed: false });
  }
  const adoptionConfirmed = consent.key === consentKey && consent.confirmed;
  const setAdoptionConfirmed = (confirmed: boolean) =>
    setConsent({ key: consentKey, confirmed });
  const adoptionReady =
    !adoption || (adoptionConfirmed && adoption.blocked.length === 0);
  return (
    <AdaptiveWorkflow
      focusBody
      embedded={embedded}
      busy={confirming}
      open={open}
      onOpenChange={(next) => {
        if (next || !confirming) onOpenChange(next);
      }}
      title={
        updating
          ? t("plugins:storeDetail.review.updateTitle", { name })
          : t("plugins:storeDetail.review.installTitle", { name })
      }
      description={
        updating
          ? t("plugins:storeDetail.review.updateDescription", {
              version: review.version,
            })
          : t("plugins:storeDetail.review.installDescription")
      }
      footer={
        <>
          <Button
            variant="outline"
            disabled={confirming}
            onClick={() => onOpenChange(false)}
          >
            {t("common:actions.cancel")}
          </Button>
          {canConfirm && (
            <Button
              disabled={confirming || !review.compatible || !adoptionReady}
              onClick={() => onConfirm(adoption !== undefined)}
            >
              {confirming && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              {updating
                ? t("plugins:packages.updateTo", { version: review.version })
                : t("plugins:storeDetail.review.confirmInstall")}
            </Button>
          )}
        </>
      }
    >
      <div className="grid gap-5">
        {error ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" />
            <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
          </Alert>
        ) : null}
        {adoption && (
          <PackageAdoptionReview
            plan={adoption}
            confirmed={adoptionConfirmed}
            onConfirmedChange={setAdoptionConfirmed}
            disabled={confirming}
          />
        )}
        <ReviewBody
          review={review}
          installed={installed}
          updatePlane={updatePlane}
        />
      </div>
    </AdaptiveWorkflow>
  );
}
