import { useTranslation } from "react-i18next";
import { Button as Button } from "../components/ui/button";

export function SettingsActionBar({
  dirty,
  saving,
  success,
  error,
  onCancel,
  onSave,
  onReload,
}: {
  dirty: boolean;
  saving: boolean;
  success?: string;
  error?: string;
  onCancel: () => void;
  onSave: () => void;
  onReload?: () => void;
}) {
  const { t } = useTranslation(["settings", "common"]);
  // Keep the scrollport marker mounted even when clean, so editing a setting
  // never changes which element owns scrolling.
  if (!dirty && !success && !error)
    return <div data-slot="settings-save-bar" hidden />;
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
              {t("actionBar.unsavedTitle")}
            </strong>
            <span className="text-sm text-muted-foreground">
              {t("actionBar.unsavedDescription")}
            </span>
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
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={saving}
              onClick={onSave}
            >
              {saving
                ? t("common:actions.saving")
                : t("common:actions.saveChanges")}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
