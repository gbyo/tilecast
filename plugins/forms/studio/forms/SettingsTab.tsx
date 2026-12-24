import { useId } from "react";
import { useSearchParams } from "react-router";
import { usePluginTranslation } from "@tilecast/studio";
import en from "../locales/en.json";
import type { FormDataSource } from "../types";
import { AccessPanel } from "./AccessPanel";
import { ReviewSettings } from "./ReviewSettings";
import { StepsEditor } from "./StepsEditor";

/** How a form is reviewed and who can use it. */
export function SettingsTab({
  form,
  csrf,
}: {
  form: FormDataSource;
  csrf: string;
}) {
  const { t } = usePluginTranslation("forms", en);
  const id = useId();
  const [searchParams] = useSearchParams();
  if (searchParams.get("steps") === "edit") {
    return <StepsEditor form={form} csrf={csrf} />;
  }
  return (
    <div className="mx-auto grid w-full max-w-3xl gap-8">
      <ReviewSettings form={form} csrf={csrf} />
      <section aria-labelledby={`${id}-people`} className="grid min-w-0 gap-4">
        <div>
          <h2 id={`${id}-people`} className="text-base font-medium">
            {t("settings.people.title")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("settings.people.description")}
          </p>
        </div>
        <AccessPanel form={form} csrf={csrf} />
      </section>
    </div>
  );
}
