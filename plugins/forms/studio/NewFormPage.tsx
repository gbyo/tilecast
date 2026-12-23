import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CalendarDays,
  Camera,
  ChartColumn,
  FilePlus2,
  Megaphone,
  PartyPopper,
  type LucideIcon,
} from "lucide-react";
import { Link, Navigate, useSearchParams } from "react-router";
import { usePluginTranslation, useStudioSession } from "@tilecast/studio";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@tilecast/studio/ui/item";
import { formsApi } from "./api";
import { FormEditor } from "./forms/FormEditor";
import {
  FORM_TEMPLATES,
  isFormTemplate,
  templatePreset,
  templateSchema,
  type FormTemplateId,
} from "./forms/formTemplates";
import { formQueryKey } from "./forms/useFormDraft";
import en from "./locales/en.json";

const TEMPLATE_ICONS: Record<FormTemplateId, LucideIcon> = {
  blank: FilePlus2,
  announcement: Megaphone,
  event: CalendarDays,
  shoutout: PartyPopper,
  photo: Camera,
  poll: ChartColumn,
};

export function NewFormPage() {
  const { t } = usePluginTranslation("forms", en);
  const canCreate = useStudioSession().can("datasource.manage");
  const [searchParams] = useSearchParams();
  const template = searchParams.get("template");

  if (!canCreate) {
    return (
      <Alert variant="destructive" className="m-4 sm:m-6">
        <AlertTitle>{t("create.deniedTitle")}</AlertTitle>
        <AlertDescription>{t("create.deniedBody")}</AlertDescription>
      </Alert>
    );
  }
  if (isFormTemplate(template)) {
    return <NewForm key={template} template={template} />;
  }
  return (
    <main className="mx-auto grid w-full max-w-4xl gap-6 px-4 py-6 sm:px-6">
      <header className="grid gap-1">
        <h1 className="text-xl font-semibold tracking-tight">
          {t("create.title")}
        </h1>
        <p className="text-sm text-muted-foreground">{t("create.subtitle")}</p>
      </header>
      <ul className="grid list-none gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {FORM_TEMPLATES.map((id) => {
          const Icon = TEMPLATE_ICONS[id];
          return (
            <li key={id} className="grid">
              <Item
                variant="outline"
                className="items-start"
                render={<Link to={`?template=${id}`} />}
              >
                <ItemMedia variant="icon">
                  <Icon aria-hidden="true" />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t(`templates.${id}.name`)}</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    {id === "blank" || id === "poll"
                      ? t(`templates.${id}.description`)
                      : templateSchema(id, t)
                          .fields.map((field) => field.label)
                          .join(" · ")}
                  </ItemDescription>
                </ItemContent>
              </Item>
            </li>
          );
        })}
      </ul>
    </main>
  );
}

/**
 * A form that exists only here until its first save. The address keeps its
 * path when the save creates the form, because a new path would reload the
 * page under the author's cursor. It carries the form's ID instead, so
 * reloading opens the saved form.
 */
function NewForm({ template }: { template: FormTemplateId }) {
  const { t } = usePluginTranslation("forms", en);
  const [searchParams, setSearchParams] = useSearchParams();
  const [created, setCreated] = useState<string | null>(null);
  const saved = searchParams.get("form");
  const form = useQuery({
    queryKey: formQueryKey(created),
    queryFn: () => formsApi.getForm(created!),
    enabled: created !== null,
  });

  if (saved && saved !== created) {
    return <Navigate to={`/plugins/forms/${saved}`} replace />;
  }
  return (
    <FormEditor
      form={form.data}
      starter={templateSchema(template, t)}
      preset={templatePreset(template)}
      onCreated={({ id }) => {
        setCreated(id);
        setSearchParams({ template, form: id }, { replace: true });
      }}
    />
  );
}
