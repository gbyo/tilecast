import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Square } from "lucide-react";
import { api } from "../../api/client";
import type { PresentationOverride } from "../../api/types";
import { SCREEN_STATUS_REFRESH_MS, screenKeys } from "../../data/screens";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { Button } from "../../components/ui/button";
import { Badge } from "../../components/ui/badge";
import { Card, CardContent } from "../../components/ui/card";
import { Spinner } from "../../components/ui/spinner";
import { toast } from "../../components/ui/toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";

const overridesKey = ["presentation-overrides"] as const;

function SessionRow({
  session,
  canManage,
  csrfToken,
}: {
  session: PresentationOverride;
  canManage: boolean;
  csrfToken: string;
}) {
  const { t } = useTranslation(["alerts", "common"]);
  const locale = useFormatLocale();
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const group = session.targetType === "group";
  const stop = useMutation({
    mutationFn: () => api.stopPresentationOverride(session.id, csrfToken),
    onSuccess: async () => {
      setConfirm(false);
      toast.add({ title: t("quickPresent.stopped"), type: "success" });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: overridesKey }),
        queryClient.invalidateQueries({
          queryKey: group
            ? screenKeys.all
            : screenKeys.detail(session.targetId),
        }),
      ]);
    },
    onError: () => {
      setConfirm(false);
      void queryClient.invalidateQueries({ queryKey: overridesKey });
    },
  });
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">{t("quickPresent.active")}</Badge>
            <span className="break-words text-sm font-medium">
              {session.contentName}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">
            {group ? `${session.targetName} · ` : ""}
            {session.expiresAt
              ? t("quickPresent.endsAt", {
                  time: new Date(session.expiresAt).toLocaleString(locale, {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  }),
                })
              : t("quickPresent.durations.untilStopped")}
          </p>
        </div>
        {canManage && (
          <Button
            size="sm"
            variant="outline"
            disabled={stop.isPending}
            onClick={() => (group ? setConfirm(true) : stop.mutate())}
          >
            {stop.isPending ? (
              <Spinner aria-hidden="true" />
            ) : (
              <Square aria-hidden="true" />
            )}
            {t("quickPresent.end")}
          </Button>
        )}
      </div>
      {stop.isError && (
        <p role="alert" className="text-sm text-[var(--tc-status-danger)]">
          {apiErrorMessage(stop.error)}
        </p>
      )}
      <AlertDialog
        open={confirm}
        onOpenChange={(open) => {
          if (!stop.isPending) setConfirm(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("quickPresent.endGroup")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("quickPresent.endGroupBody", { name: session.targetName })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={stop.isPending}>
              {t("common:actions.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={stop.isPending}
              onClick={() => stop.mutate()}
            >
              {stop.isPending && <Spinner aria-hidden="true" />}
              {t("quickPresent.end")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Active temporary sessions, independent of the currently selected playback. */
export function ScreenQuickPresentCard({
  screenId,
  groupId,
  canManage,
  csrfToken,
}: {
  screenId: string;
  groupId?: string;
  canManage: boolean;
  csrfToken: string;
}) {
  const { t } = useTranslation("alerts");
  const overrides = useQuery({
    queryKey: overridesKey,
    queryFn: api.presentationOverrides,
    refetchInterval: SCREEN_STATUS_REFRESH_MS,
  });
  const sessions = (overrides.data?.items ?? []).filter(
    (session) =>
      !session.stoppedAt &&
      (!session.expiresAt || Date.parse(session.expiresAt) > Date.now()) &&
      (session.targetType === "screen"
        ? session.targetId === screenId
        : session.targetId === groupId),
  );
  if (!sessions.length && !overrides.isError) return null;
  return (
    <Card size="sm">
      <CardContent className="grid gap-3">
        {overrides.isError && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="alert" className="text-sm text-muted-foreground">
              {t("quickPresent.loadFailed")}
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void overrides.refetch()}
              disabled={overrides.isFetching}
            >
              {t("quickPresent.retry")}
            </Button>
          </div>
        )}
        {sessions.map((session) => (
          <SessionRow
            key={session.id}
            session={session}
            canManage={canManage && !overrides.isError}
            csrfToken={csrfToken}
          />
        ))}
      </CardContent>
    </Card>
  );
}
