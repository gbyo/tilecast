import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { useCapabilities } from "../auth/capabilities";
import { installationQueries } from "../data/installation";
import { Button } from "../components/ui/button";
import { useOnboardingState } from "./onboardingState";

/**
 * Offers the Owner of a Tilecast Managed installation the rest of the
 * guided setup until it is finished or dismissed. It never blocks Studio.
 */
export function ResumeOnboarding() {
  const { t } = useTranslation("system");
  const navigate = useNavigate();
  const { isOwner } = useCapabilities();
  const installation = useQuery({
    ...installationQueries.status(),
    enabled: isOwner,
  });
  const managed = installation.data?.method === "managed";
  const onboarding = useOnboardingState(isOwner && managed);
  if (!isOwner || !managed || onboarding.state !== "pending") return null;
  return (
    <section
      aria-labelledby="resume-onboarding-title"
      className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted/60 px-4 py-3"
    >
      <div className="flex items-start gap-3">
        <Sparkles aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
        <div className="grid gap-0.5">
          <h2 id="resume-onboarding-title" className="text-sm font-semibold">
            {t("onboarding.card.title")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("onboarding.card.description")}
          </p>
          {onboarding.error ? (
            <p className="text-sm text-[var(--tc-status-danger)]">
              {onboarding.error}
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex gap-2">
        <Button
          variant="ghost"
          size="sm"
          disabled={onboarding.saving}
          onClick={() => void onboarding.complete("dismissed")}
        >
          {t("onboarding.card.dismiss")}
        </Button>
        <Button size="sm" onClick={() => void navigate("/welcome")}>
          {t("onboarding.card.continue")}
        </Button>
      </div>
    </section>
  );
}
