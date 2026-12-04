import { ArrowUpRight, Lightbulb, TriangleAlert, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { useGuidanceDismissal } from "./dismissals";

export type GuidanceNoticeId =
  | "legacy"
  | "pairLinux"
  | "pairBrowser"
  | "browserContent"
  | "pairNext"
  | "fallback"
  | "tipGroups"
  | "tipSchedules"
  | "tipData"
  | "tipPlugins"
  | "tipLayouts"
  | "tipPower"
  | "tipRoles"
  | "tipAlerts";
type NoticeProps = {
  id: GuidanceNoticeId;
  href?: string;
  warning?: boolean;
  count?: number;
};

export function GuidanceNotice(props: NoticeProps & { dismissible?: boolean }) {
  return props.dismissible ? (
    <DismissibleNotice {...props} />
  ) : (
    <Notice {...props} />
  );
}

function DismissibleNotice(props: NoticeProps) {
  const { dismissed, dismiss } = useGuidanceDismissal(props.id);
  return dismissed ? null : <Notice {...props} onDismiss={dismiss} />;
}

function Notice({
  id,
  href,
  warning = false,
  count,
  onDismiss,
}: NoticeProps & { onDismiss?: () => void }) {
  const { t } = useTranslation("common");
  const Icon = warning ? TriangleAlert : Lightbulb;
  return (
    <Alert
      role={warning ? "alert" : "note"}
      className="relative items-start gap-y-1"
    >
      <Icon
        aria-hidden="true"
        className={warning ? "!text-[var(--tc-status-warning)]" : undefined}
      />
      <AlertTitle className={onDismiss ? "pe-12" : undefined}>
        {t(`guidance.${id}.title`)}
      </AlertTitle>
      <AlertDescription className={onDismiss ? "pe-12" : undefined}>
        {t(`guidance.${id}.body`, { count: count ?? 0 })}
        {href && (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="mt-2 flex w-fit items-center gap-1 font-medium text-foreground"
          >
            {t("guidance.learn")}{" "}
            <ArrowUpRight aria-hidden="true" className="size-3.5" />
          </a>
        )}
      </AlertDescription>
      {onDismiss && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="absolute end-1 top-1"
          aria-label={t("guidance.dismiss", {
            title: t(`guidance.${id}.title`),
          })}
          onClick={onDismiss}
        >
          <X aria-hidden="true" />
        </Button>
      )}
    </Alert>
  );
}
