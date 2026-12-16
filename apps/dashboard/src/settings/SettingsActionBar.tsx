import { useTranslation } from "react-i18next";
import { Button } from "../components/ui/button";

type SettingsActionBarProps = {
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
};

function SettingsActionStatus({
  dirty,
  success,
  error,
  unsavedTitle,
  description,
}: Pick<
  SettingsActionBarProps,
  "dirty" | "success" | "error" | "unsavedTitle" | "description"
>) {
  const { t } = useTranslation(["settings", "common"]);
  if (!dirty) {
    return success ? (
      <strong className="text-sm font-semibold">{success}</strong>
    ) : (
      <strong className="text-sm text-destructive">{error}</strong>
    );
  }

  const detail =
    description === undefined ? t("actionBar.unsavedDescription") : description;

  return (
    <>
      <strong className="text-sm font-semibold">
        {unsavedTitle ?? t("actionBar.unsavedTitle")}
      </strong>
      {detail && (
        <span className="text-sm text-muted-foreground">{detail}</span>
      )}
      {error && <span className="text-sm text-destructive">{error}</span>}
    </>
  );
}

function SettingsSaveActions({
  saving,
  onCancel,
  onSave,
  cancelLabel,
  saveLabel,
}: Pick<
  SettingsActionBarProps,
  "saving" | "onCancel" | "onSave" | "cancelLabel" | "saveLabel"
>) {
  const { t } = useTranslation(["settings", "common"]);
  const label = saving
    ? t("common:actions.saving")
    : (saveLabel ?? t("common:actions.saveChanges"));

  return (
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
        {label}
      </Button>
    </>
  );
}

export function SettingsActionBar(props: SettingsActionBarProps) {
  const { dirty, success, error, onReload } = props;
  const { t } = useTranslation(["settings", "common"]);
  if (!dirty && !success && !error) return null;

  return (
    <div
      data-slot="settings-save-bar"
      className="sticky bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-30 mt-4 flex min-h-[66px] w-full min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-xl border border-border bg-card px-4 py-3 shadow-lg"
      aria-live="polite"
    >
      <div className="grid min-w-0 flex-1 gap-1 wrap-anywhere">
        <SettingsActionStatus {...props} />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 max-sm:basis-full">
        {error && onReload && (
          <Button type="button" variant="ghost" onClick={onReload}>
            {t("actionBar.reload")}
          </Button>
        )}
        {dirty && <SettingsSaveActions {...props} />}
      </div>
    </div>
  );
}
