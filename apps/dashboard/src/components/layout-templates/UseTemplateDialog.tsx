import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { cn } from "cn";
import { api } from "../../api/client";
import type { LayoutSummary } from "../../api/types";
import { useAuth } from "../../auth/AuthProvider";
import { hasCapability } from "../../auth/capabilities";
import { fontKeys, fontQueries } from "../../data/fonts";
import { layoutKeys } from "../../data/layouts";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { templateFontsOf } from "../../layout-templates/build";
import { createFromTemplate } from "../../layout-templates/create";
import { libraryFont, templateFonts } from "../../layout-templates/fonts";
import { templatePreview } from "../../layout-templates/previews";
import type {
  TemplateDesign,
  TemplateOrientation,
} from "../../layout-templates/types";
import { newUuid } from "../../lib/uuid";
import { LayoutThumbnail } from "../PresentationPreview";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Field, FieldLabel } from "../ui/field";
import { Input } from "../ui/input";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { toast } from "../ui/toast";

export type ChosenTemplate =
  | {
      kind: "design";
      design: TemplateDesign;
      orientation: TemplateOrientation;
    }
  | { kind: "saved"; layout: LayoutSummary };

/** Mount it with a key for each template, so the fields start over. */
export function UseTemplateDialog({
  template,
  onClose,
}: {
  template: ChosenTemplate;
  onClose: () => void;
}) {
  const { t } = useTranslation(["layouts", "common"]);
  const auth = useAuth();
  const csrf = auth.status?.csrfToken ?? "";
  const canUpload = hasCapability(auth.status, "media.upload");
  const locale = useFormatLocale();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const design = template.kind === "design" ? template.design : undefined;
  const title = design
    ? t(`templates.names.${design.id}`)
    : (template as { layout: LayoutSummary }).layout.name;
  const [name, setName] = useState(title);
  const [orientation, setOrientation] = useState<TemplateOrientation>(
    template.kind === "design" ? template.orientation : "landscape",
  );
  // A second try after a lost answer gets the same Layout.
  const [layoutIds] = useState(() => ({
    landscape: newUuid(),
    portrait: newUuid(),
  }));
  const library = useQuery({ ...fontQueries.library(), enabled: !!design });
  const newFonts =
    design && library.data
      ? templateFontsOf(design, orientation).flatMap((font) =>
          libraryFont(font, library.data) ? [] : [templateFonts[font].family],
        )
      : [];
  const list = useMemo(() => new Intl.ListFormat(locale), [locale]);

  const create = useMutation({
    mutationFn: async () => {
      if (template.kind === "saved")
        return {
          layout: await api.duplicateLayout(template.layout.id, csrf, {
            name: name.trim(),
            template: false,
          }),
          missingFonts: [],
          missingPhotos: 0,
        };
      return createFromTemplate({
        design: template.design,
        orientation,
        layoutId: layoutIds[orientation],
        name: name.trim(),
        csrf,
        canUpload,
      });
    },
    onSuccess: ({ layout, missingFonts, missingPhotos }) => {
      const missing = [
        ...(missingFonts.length
          ? [
              t("templates.fontsMissing", {
                count: missingFonts.length,
                fonts: list.format(missingFonts),
              }),
            ]
          : []),
        ...(missingPhotos ? [t("templates.photosMissing")] : []),
      ];
      toast.add(
        missing.length
          ? {
              title: t("templates.partialTitle"),
              description: missing.join(" "),
              type: "warning",
            }
          : { title: t("library.toastCreated"), type: "success" },
      );
      void navigate(`/layouts/${layout.id}`);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: layoutKeys.all });
      void queryClient.invalidateQueries({ queryKey: fontKeys.library });
    },
  });
  const submit = () => {
    if (name.trim() && !create.isPending) create.mutate();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        // Closing while fonts and photos are on their way would hide the end.
        if (!open && !create.isPending) onClose();
      }}
    >
      <DialogContent className="max-w-2xl" scrollable>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t("templates.useDescription")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="-mx-1 grid content-start gap-4 px-1">
          <div className="grid h-56 sm:h-[min(45vh,22rem)] place-items-center overflow-hidden rounded-lg bg-muted p-3">
            {design ? (
              <img
                src={templatePreview(design, orientation)}
                alt={t("templates.previewAlt", { name: title })}
                className={cn(
                  "max-h-full min-h-0 max-w-full rounded-md object-contain shadow-sm",
                  orientation === "portrait" ? "aspect-[9/16]" : "aspect-video",
                )}
              />
            ) : (
              <LayoutThumbnail
                layout={(template as { layout: LayoutSummary }).layout}
                className="h-full max-w-full"
              />
            )}
          </div>
          {design?.portrait && (
            <RadioGroup
              className="grid-cols-2"
              aria-label={t("templates.orientationLabel")}
              value={orientation}
              disabled={create.isPending}
              onValueChange={(value) =>
                setOrientation(value as TemplateOrientation)
              }
            >
              {(["landscape", "portrait"] as const).map((value) => (
                <FieldLabel key={value} className="w-full min-w-0">
                  <Field orientation="horizontal" className="items-center">
                    <RadioGroupItem value={value} />
                    <span
                      aria-hidden="true"
                      className="grid size-8 shrink-0 place-items-center"
                    >
                      <span
                        className={cn(
                          "rounded-sm border-2 border-current",
                          value === "landscape" ? "h-5 w-8" : "h-8 w-5",
                        )}
                      />
                    </span>
                    {t(`orientation.${value}`)}
                  </Field>
                </FieldLabel>
              ))}
            </RadioGroup>
          )}
          <Field>
            <FieldLabel htmlFor="template-layout-name">
              {t("templates.nameLabel")}
            </FieldLabel>
            <Input
              id="template-layout-name"
              value={name}
              maxLength={120}
              disabled={create.isPending}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing)
                  submit();
              }}
            />
          </Field>
          {newFonts.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {t("templates.fontsAdd", {
                count: newFonts.length,
                fonts: list.format(newFonts),
              })}
            </p>
          )}
          {create.error && (
            <Alert variant="destructive">
              <AlertDescription>
                <p>{t("templates.createFailed")}</p>
                <p>{apiErrorMessage(create.error)}</p>
              </AlertDescription>
            </Alert>
          )}
        </DialogBody>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={create.isPending}
            onClick={onClose}
          >
            {t("common:actions.cancel")}
          </Button>
          <Button
            type="button"
            disabled={!name.trim() || create.isPending}
            aria-busy={create.isPending || undefined}
            onClick={submit}
          >
            {create.isPending && <Spinner aria-hidden="true" />}
            {create.isPending
              ? t("library.creating")
              : t("library.createLayout")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
