import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router";
import { usePluginTranslation, useStudioSession } from "@tilecast/studio";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import { formsApi } from "./api";
import { canManageForm } from "./forms/capabilities";
import { FormEditor } from "./forms/FormEditor";
import { FormTabs } from "./forms/FormTabs";
import { ReadOnlyForm } from "./forms/ReadOnlyForm";
import { formQueryKey } from "./forms/useFormDraft";
import en from "./locales/en.json";

export function FormDataSourcePage() {
  const { t } = usePluginTranslation("forms", en);
  const { id } = useParams();
  const session = useStudioSession();
  const form = useQuery({
    queryKey: formQueryKey(id ?? null),
    queryFn: () => formsApi.getForm(id!),
    enabled: Boolean(id),
  });

  if (form.isLoading) {
    return (
      <p className="px-4 py-6 text-sm text-muted-foreground sm:px-6">
        {t("detail.loading")}
      </p>
    );
  }
  const detail = form.data;
  if (!detail) {
    return (
      <Alert variant="destructive" className="m-4 sm:m-6">
        <AlertTitle>{t("detail.unavailable")}</AlertTitle>
        <AlertDescription>{t("detail.unavailableBody")}</AlertDescription>
      </Alert>
    );
  }

  // Keyed by form: the editor holds a local draft that must not carry over to
  // another cached form.
  if (canManageForm(detail.grantedCapabilities)) {
    return <FormEditor key={detail.id} form={detail} />;
  }
  return (
    <section
      key={detail.id}
      className="mx-auto flex min-h-full w-full max-w-6xl flex-col gap-4 px-4 py-6 sm:px-6"
    >
      <header className="grid gap-1">
        <h1 className="text-xl font-semibold tracking-tight">{detail.name}</h1>
        {detail.description && (
          <p className="text-sm text-muted-foreground">{detail.description}</p>
        )}
      </header>
      <FormTabs
        form={detail}
        csrf={session.csrfToken}
        questions={<ReadOnlyForm form={detail} />}
      />
    </section>
  );
}
