import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { useCapabilities } from "../../auth/capabilities";
import { buttonVariants } from "../../components/ui/button";
import { useOnboardingState } from "../../pages/onboardingState";
import { SystemSection } from "./shared";

/**
 * Reopens guided setup for an Owner. Opening it changes no screen, content
 * or setting; setup resumes from what the Server reports.
 */
export function GuidedSetupSection() {
  const { t } = useTranslation("setup");
  const { isOwner } = useCapabilities();
  const setup = useOnboardingState(isOwner);
  if (!isOwner) return null;
  const status =
    setup.firstPlayback === "reported"
      ? t("settings.reported")
      : setup.firstPlayback === "confirmed"
        ? t("settings.confirmed")
        : setup.state === "completed"
          ? t("settings.finished")
          : t("settings.notFinished");
  return (
    <SystemSection
      id="guided-setup"
      title={t("settings.title")}
      description={t("settings.description")}
      action={
        <Link
          to="/welcome"
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          {t("settings.open")}
        </Link>
      }
    >
      <p className="text-sm text-muted-foreground">
        {setup.loading ? null : status}
      </p>
    </SystemSection>
  );
}
