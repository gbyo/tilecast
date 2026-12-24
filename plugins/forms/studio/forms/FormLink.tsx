import { useId } from "react";
import { Copy, QrCode as QrCodeIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { copyText, QrCode, usePluginTranslation } from "@tilecast/studio";
import { Button } from "@tilecast/studio/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@tilecast/studio/ui/dialog";
import { Field, FieldLabel } from "@tilecast/studio/ui/field";
import { Input } from "@tilecast/studio/ui/input";
import en from "../locales/en.json";

/** Where people submit the form. They sign in there first. */
export const formAddress = (id: string) =>
  `${window.location.origin}/forms/${id}`;

export function FormQr({ formId }: { formId: string }) {
  const { t } = usePluginTranslation("forms", en);
  return (
    <div className="grid justify-items-center">
      <QrCode
        uri={formAddress(formId)}
        alt={t("settings.submit.qrTitle")}
        failure={t("settings.submit.qrFailed")}
      />
    </div>
  );
}

export function FormLink({
  formId,
  withQr = false,
}: {
  formId: string;
  /** Offers the QR code in a dialog of its own. */
  withQr?: boolean;
}) {
  const { t } = usePluginTranslation("forms", en);
  const { t: commonT } = useTranslation("common");
  const id = useId();
  const label = t("settings.submit.link");
  const address = formAddress(formId);
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          readOnly
          value={address}
          className="min-w-48 flex-1"
          onFocus={(event) => event.target.select()}
        />
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            void copyText(address, {
              success: commonT("clipboard.copied", { label }),
              failure: commonT("clipboard.copyFailed", { label }),
            })
          }
        >
          <Copy data-icon="inline-start" aria-hidden="true" />
          {t("settings.submit.copy")}
        </Button>
        {withQr && (
          <Dialog>
            <DialogTrigger render={<Button type="button" variant="outline" />}>
              <QrCodeIcon data-icon="inline-start" aria-hidden="true" />
              {t("settings.submit.qr")}
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t("settings.submit.qrTitle")}</DialogTitle>
              </DialogHeader>
              <FormQr formId={formId} />
              <p className="text-center text-sm wrap-anywhere">{address}</p>
            </DialogContent>
          </Dialog>
        )}
      </div>
    </Field>
  );
}
