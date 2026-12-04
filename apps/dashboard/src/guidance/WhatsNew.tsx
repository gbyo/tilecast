import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Sparkles, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "../api/client";
import { useCapabilities } from "../auth/capabilities";
import { Button } from "../components/ui/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardAction,
  CardContent,
} from "../components/ui/card";
import { useGuidanceDismissal } from "./dismissals";

export function WhatsNew() {
  const { t } = useTranslation("common");
  const { can } = useCapabilities();
  const status = useQuery({
    queryKey: ["system-status"],
    queryFn: api.systemStatus,
    enabled: can("system.manage"),
    retry: false,
    staleTime: 60_000,
  });
  const { dismissed, dismiss } = useGuidanceDismissal("release-1.6");
  if (
    !can("system.manage") ||
    !status.isSuccess ||
    status.data.channel !== "stable" ||
    !/^v?1\.6\.\d+$/.test(status.data.tilecastVersion) ||
    dismissed
  )
    return null;
  return (
    <Card size="sm" className="gap-2">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sparkles className="size-4" aria-hidden="true" />
          {t("guidance.release.title")}
        </CardTitle>
        <CardDescription>{t("guidance.release.body")}</CardDescription>
        <CardAction>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={dismiss}
            aria-label={t("guidance.dismiss", {
              title: t("guidance.release.title"),
            })}
          >
            <X aria-hidden="true" />
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <a
          href="https://tilecast.org/news/"
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-sm font-medium underline underline-offset-4"
        >
          {t("guidance.release.action")}{" "}
          <ArrowUpRight className="size-4" aria-hidden="true" />
        </a>
      </CardContent>
    </Card>
  );
}
