import { useFormatLocale, usePluginTranslation } from "@tilecast/studio";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import en from "../locales/en.json";
import type { FormDataSource } from "../types";
import { FormRenderer } from "./FormRenderer";

export function ReadOnlyForm({ form }: { form: FormDataSource }) {
  const { t } = usePluginTranslation("forms", en);
  const locale = useFormatLocale();
  const revision = form.publishedRevision;
  return (
    <div className="grid content-start gap-4">
      <Alert>
        <AlertTitle>{t("detail.readOnlyTitle")}</AlertTitle>
        <AlertDescription>{t("detail.readOnlyBody")}</AlertDescription>
      </Alert>
      {revision && (
        <p className="text-sm text-muted-foreground">
          {t("detail.publishedMeta", {
            revision: revision.revisionNumber,
            date: new Date(revision.publishedAt).toLocaleString(locale),
          })}
        </p>
      )}
      <FormRenderer schema={form.draftSchema} readOnly />
    </div>
  );
}
