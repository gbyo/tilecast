import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useConfirm } from "../components/ConfirmDialog";
import { toast } from "../components/ui/toast";
import { scheduleMutations } from "../data/schedules";
import { apiErrorMessage } from "../i18n";
import type { ScheduleEditorSession } from "./useScheduleEditorSession";

/**
 * Names the schedule and what deleting it does, then deletes it. Render the
 * returned dialog; in the iOS app the confirmation is a native alert.
 */
export function useScheduleDelete(
  session: ScheduleEditorSession,
  csrf: string,
) {
  const { t } = useTranslation("schedules");
  const queryClient = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const remove = useMutation({
    ...scheduleMutations.remove(queryClient, csrf, session.scheduleId ?? ""),
    onSuccess: () => {
      toast.add({ title: t("notifications.deleted"), type: "success" });
      // Deleting deliberately discards the draft; there is nothing to keep.
      session.leave("/schedules");
    },
    onError: (error) => {
      toast.add({
        title: t("editor.delete.failed"),
        description: apiErrorMessage(error),
        type: "error",
      });
    },
  });
  const schedule = session.schedule;
  const requestDelete = async () => {
    if (!schedule || remove.isPending) return;
    const confirmed = await confirm({
      title: t("editor.delete.title", { name: schedule.name }),
      body: t("editor.delete.body"),
      action: t("editor.delete.confirm"),
      cancel: t("editor.delete.keep"),
      destructive: true,
    });
    if (confirmed) remove.mutate();
  };
  return { requestDelete, dialog };
}
