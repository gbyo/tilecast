import { useState } from "react";
import { usePluginTranslation } from "@tilecast/studio";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@tilecast/studio/ui/dialog";
import en from "../locales/en.json";
import type { FormSchema } from "../types";
import { FormRenderer, type FormValues } from "./FormRenderer";
import { applyDefaults } from "./formValues";

/** The form as a submitter sees it. Answers typed here go nowhere. */
export function FormPreviewDialog({
  schema,
  open,
  onClose,
}: {
  schema: FormSchema;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const [values, setValues] = useState<FormValues>(() => applyDefaults(schema));
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("builder.preview.title")}</DialogTitle>
          <DialogDescription>{t("builder.preview.body")}</DialogDescription>
        </DialogHeader>
        <FormRenderer
          schema={schema}
          values={values}
          onChange={(key, value) =>
            setValues((current) => ({ ...current, [key]: value }))
          }
        />
      </DialogContent>
    </Dialog>
  );
}
