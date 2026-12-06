import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { CircleAlert } from "lucide-react";
import { requirementMet, useCapabilities } from "../auth/capabilities";
import { apiErrorMessage } from "../i18n";
import { routeRequirement, useStudioRoutes } from "../navigation/studioRoutes";
import { Alert, AlertDescription, AlertTitle } from "./ui/alert";

const CONTENT_REVIEW_PATH = "/content-review";

/**
 * Whether the Server refused an assignment because Content review has not
 * approved the content's current revision. Matched by shape, like
 * apiErrorMessage, so tests that replace the API client still match.
 */
function isContentNotApproved(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "content_not_approved"
  );
}

/**
 * The way forward after content_not_approved. An account that can open
 * Content review gets a link to the queue, where the content waits at its
 * current revision. Any other account is told who can approve it.
 */
function ContentReviewNextStep() {
  const { t } = useTranslation("review");
  const routes = useStudioRoutes();
  const capabilities = useCapabilities();
  if (
    !requirementMet(routeRequirement(routes, CONTENT_REVIEW_PATH), capabilities)
  ) {
    return <span>{t("contentReview.nextStep.askReviewer")}</span>;
  }
  return (
    <Link
      to={CONTENT_REVIEW_PATH}
      className="font-medium text-primary underline-offset-4 hover:underline"
    >
      {t("contentReview.nextStep.open")}
    </Link>
  );
}

/**
 * A refused screen or Display Group assignment: the Server's reason, and for
 * content that waits for review, where to approve it.
 */
export function AssignmentErrorAlert({
  title,
  error,
  className,
}: {
  title: string;
  error: unknown;
  className?: string;
}) {
  return (
    <Alert variant="destructive" className={className}>
      <CircleAlert aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{apiErrorMessage(error)}</p>
        {isContentNotApproved(error) && (
          <p>
            <ContentReviewNextStep />
          </p>
        )}
      </AlertDescription>
    </Alert>
  );
}
