import { useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiErrorMessage, usePluginTranslation } from "@tilecast/studio";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import { Button } from "@tilecast/studio/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@tilecast/studio/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@tilecast/studio/ui/field";
import { Input } from "@tilecast/studio/ui/input";
import { Spinner } from "@tilecast/studio/ui/spinner";
import { Textarea } from "@tilecast/studio/ui/textarea";
import { formsApi } from "../api";
import en from "../locales/en.json";
import type { FormDataSource } from "../types";
import { formQueryKey } from "./useFormDraft";

export type FormDialog = "rename" | "duplicate" | "delete";

type NamedForm = { id: string; name: string; description: string };

type DialogProps = {
  form: NamedForm;
  csrf: string;
  open: boolean;
  onClose: () => void;
  /** Runs first, so the dialog acts on the latest edits. */
  before?: () => Promise<unknown>;
};

function useRefreshForms() {
  const queryClient = useQueryClient();
  return (id: string) => {
    void queryClient.invalidateQueries({ queryKey: ["forms"] });
    void queryClient.invalidateQueries({ queryKey: ["data-source", id] });
    void queryClient.invalidateQueries({ queryKey: ["data-sources"] });
  };
}

/** Mount with a new key to start from the form's current name. */
export function RenameFormDialog({
  form,
  csrf,
  open,
  onClose,
  before,
}: DialogProps) {
  const { t } = usePluginTranslation("forms", en);
  const id = useId();
  const queryClient = useQueryClient();
  const refresh = useRefreshForms();
  const [name, setName] = useState(form.name);
  const [description, setDescription] = useState(form.description);
  const save = useMutation({
    mutationFn: async () => {
      await before?.();
      return formsApi.updateFormMetadata(
        form.id,
        { name: name.trim(), description: description.trim() },
        csrf,
      );
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(formQueryKey(form.id), updated);
      refresh(form.id);
      onClose();
    },
  });
  return (
    <FormDialogFrame
      open={open}
      onClose={onClose}
      title={t("detail.editDetails")}
      description={t("detail.editDetailsHint")}
      action={t("detail.saveDetails")}
      errorTitle={t("detail.detailsError")}
      error={save.error}
      pending={save.isPending}
      disabled={name.trim() === ""}
      onSubmit={() => save.mutate()}
    >
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor={`${id}-name`}>
            {t("detail.nameLabel")}
          </FieldLabel>
          <Input
            id={`${id}-name`}
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-description`}>
            {t("detail.descriptionLabel")}
          </FieldLabel>
          <Textarea
            id={`${id}-description`}
            rows={2}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </Field>
      </FieldGroup>
    </FormDialogFrame>
  );
}

export function DuplicateFormDialog({
  form,
  csrf,
  open,
  onClose,
  before,
  onDuplicated,
}: DialogProps & { onDuplicated: (copy: FormDataSource) => void }) {
  const { t } = usePluginTranslation("forms", en);
  const id = useId();
  const refresh = useRefreshForms();
  const [name, setName] = useState(() =>
    t("actions.copyName", { name: form.name }),
  );
  const duplicate = useMutation({
    mutationFn: async () => {
      await before?.();
      return formsApi.duplicateForm(form.id, name.trim(), csrf);
    },
    onSuccess: (copy) => {
      refresh(copy.id);
      onClose();
      onDuplicated(copy);
    },
  });
  return (
    <FormDialogFrame
      open={open}
      onClose={onClose}
      title={t("actions.duplicateTitle", { name: form.name })}
      description={t("actions.duplicateBody")}
      action={t("actions.duplicate")}
      errorTitle={t("actions.duplicateError")}
      error={duplicate.error}
      pending={duplicate.isPending}
      disabled={name.trim() === ""}
      onSubmit={() => duplicate.mutate()}
    >
      <Field>
        <FieldLabel htmlFor={`${id}-name`}>{t("detail.nameLabel")}</FieldLabel>
        <Input
          id={`${id}-name`}
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
    </FormDialogFrame>
  );
}

export function DeleteFormDialog({
  form,
  csrf,
  open,
  onClose,
  onDeleted,
}: Omit<DialogProps, "before"> & { onDeleted?: () => void }) {
  const { t } = usePluginTranslation("forms", en);
  const refresh = useRefreshForms();
  const remove = useMutation({
    mutationFn: () => formsApi.deleteForm(form.id, csrf),
    onSuccess: () => {
      onDeleted?.();
      refresh(form.id);
      onClose();
    },
  });
  return (
    <FormDialogFrame
      open={open}
      onClose={onClose}
      title={t("actions.deleteTitle", { name: form.name })}
      description={t("actions.deleteBody")}
      action={t("actions.delete")}
      errorTitle={t("actions.deleteError")}
      error={remove.error}
      pending={remove.isPending}
      destructive
      onSubmit={() => remove.mutate()}
    />
  );
}

/** A short form in a dialog that stays open, with the reason, when it fails. */
export function FormDialogFrame({
  open,
  onClose,
  title,
  description,
  action,
  errorTitle,
  error,
  pending,
  disabled = false,
  destructive = false,
  onSubmit,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  action: string;
  errorTitle: string;
  error: Error | null;
  pending: boolean;
  disabled?: boolean;
  destructive?: boolean;
  onSubmit: () => void;
  children?: React.ReactNode;
}) {
  const { t: commonT } = useTranslation("common");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    // A dialog's form sits inside other forms in the React tree.
    event.stopPropagation();
    if (!pending && !disabled) onSubmit();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
    >
      <DialogContent>
        <form className="grid gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {children}
          {error && (
            <Alert variant="destructive">
              <AlertTitle>{errorTitle}</AlertTitle>
              <AlertDescription>{apiErrorMessage(error)}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={onClose}
            >
              {commonT("actions.cancel")}
            </Button>
            <Button
              type="submit"
              variant={destructive ? "destructive" : "default"}
              disabled={disabled || pending}
              aria-busy={pending || undefined}
            >
              {pending && <Spinner aria-hidden="true" />}
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
