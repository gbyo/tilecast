import { useTranslation } from "react-i18next";
import { Button } from "../components/ui/button";

export function SettingsActionBar({
  dirty,
  saving,
  success,
  error,
  onCancel,
  onSave,
  onReload,
  unsavedTitle,
  description,
  cancelLabel,
  saveLabel,
}: {
  dirty: boolean;
  saving: boolean;
  success?: string;
  error?: string;
  onCancel: () => void;
  onSave: () => void;
  onReload?: () => void;
  unsavedTitle?: string;
  description?: string | null;
  cancelLabel?: string;
  saveLabel?: string;
}) {
  const { t } = useTranslation(["settings", "common"]);
  if (!dirty && !success && !error) return null;
  const detail =
    description === undefined ? t("actionBar.unsavedDescription") : description;
  return (
    <div
      data-slot="settings-save-bar"
      className="sticky bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-30 mt-4 flex min-h-[66px] w-full min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-xl border border-border bg-card px-4 py-3 shadow-lg"
      aria-live="polite"
    >
      <div className="grid min-w-0 flex-1 gap-1 wrap-anywhere">
        {dirty ? (
          <>
            <strong className="text-sm font-semibold">
              {unsavedTitle ?? t("actionBar.unsavedTitle")}
            </strong>
            {detail && (
              <span className="text-sm text-muted-foreground">{detail}</span>
            )}
            {error && <span className="text-sm text-destructive">{error}</span>}
          </>
        ) : success ? (
          <strong className="text-sm font-semibold">{success}</strong>
        ) : (
          <strong className="text-sm text-destructive">{error}</strong>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 max-sm:basis-full">
        {error && onReload && (
          <Button type="button" variant="ghost" onClick={onReload}>
            {t("actionBar.reload")}
          </Button>
        )}
        {dirty && (
          <>
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={onCancel}
            >
              {cancelLabel ?? t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={saving}
              onClick={onSave}
            >
              {saving
                ? t("common:actions.saving")
                : (saveLabel ?? t("common:actions.saveChanges"))}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
