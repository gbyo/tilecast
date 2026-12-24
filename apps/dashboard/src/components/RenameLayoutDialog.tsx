import { useState } from "react";
import { useTranslation } from "react-i18next";
import { apiErrorMessage } from "../i18n";
import { Alert, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Field, FieldLabel } from "./ui/field";
import { Input } from "./ui/input";

/** Mount it with a key for each Layout, so it starts from the current name. */
export function RenameLayoutDialog({
  name,
  pending,
  error,
  onRename,
  onClose,
}: {
  name: string;
  pending: boolean;
  error?: Error | null;
  onRename: (name: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["layouts", "common"]);
  const [value, setValue] = useState(name);
  const next = value.trim();
  const ready = Boolean(next) && next !== name && !pending;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("library.renameTitle")}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <Field>
            <FieldLabel htmlFor="layout-rename-name">
              {t("library.formName")}
            </FieldLabel>
            <Input
              id="layout-rename-name"
              autoFocus
              value={value}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  ready
                )
                  onRename(next);
              }}
            />
          </Field>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
            </Alert>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common:actions.cancel")}
          </Button>
          <Button
            type="button"
            disabled={!ready}
            onClick={() => onRename(next)}
          >
            {pending ? t("common:actions.saving") : t("library.renameSave")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
