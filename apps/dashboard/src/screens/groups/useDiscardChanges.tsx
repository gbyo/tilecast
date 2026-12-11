import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useConfirm } from "../../components/ConfirmDialog";

/**
 * The one "you have unsaved work" prompt shared by every guarded exit.
 * confirmDiscard resolves true when the person discards. Render the returned
 * dialog; in the iOS app the prompt is a native alert.
 */
export function useDiscardChanges() {
  const { t } = useTranslation("screens");
  const { confirm, dialog } = useConfirm();
  const confirmDiscard = useCallback(
    (title: string, description: string) =>
      confirm({
        title,
        body: description,
        action: t("groups.detail.discardAction"),
        cancel: t("groups.detail.keepEditing"),
        destructive: true,
      }),
    [confirm, t],
  );
  return { confirmDiscard, dialog };
}
