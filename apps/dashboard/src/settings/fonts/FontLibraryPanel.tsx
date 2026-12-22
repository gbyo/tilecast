import {
  presentationPath,
  useOpenNativeWorkflow,
} from "@/native-presentation/openNativePresentation";
import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { CloudDownload, Trash2, Type, Upload } from "lucide-react";
import { deleteFont } from "../../api/fonts";
import type { FontFamily } from "../../api/types";
import { useAuth } from "../../auth/AuthProvider";
import { useConfirm } from "../../components/ConfirmDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { Field, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Spinner } from "../../components/ui/spinner";
import { toast } from "../../components/ui/toast";
import { fontKeys } from "../../data/fonts";
import { fontStyles, subsetName, weightName } from "../../fonts/fontText";
import { libraryFamilyName, useLibraryFonts } from "../../fonts/libraryFonts";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { formatBytes } from "../../lib/formatBytes";
import { FontSpecimen } from "./FontSpecimen";
import { GoogleFontDialog } from "./GoogleFontDialog";
import { UploadFontDialog } from "./UploadFontDialog";

/**
 * The organization font library: families copied from Google Fonts or
 * uploaded. A role that can read screens or manage settings can see it;
 * settings.manage can change it. Players receive a family only when published
 * content uses it.
 */
export function FontLibraryPanel({ canManage }: { canManage: boolean }) {
  const { t } = useTranslation(["settings", "common"]);
  const auth = useAuth();
  const client = useQueryClient();
  const [sample, setSample] = useState("");
  const { confirm, dialog: confirmDialog } = useConfirm();
  const library = useLibraryFonts();
  const [dialog, setDialog] = useState<"google" | "upload">();
  const openNativeWorkflow = useOpenNativeWorkflow();
  const openFont = (kind: "google" | "upload") => {
    openNativeWorkflow(
      {
        path: presentationPath(
          kind === "google" ? "font-google" : "font-upload",
        ),
        title: t(
          kind === "google" ? "fonts.google.title" : "fonts.uploadDialog.title",
        ),
        size: "full",
      },
      () => setDialog(kind),
    );
  };
  const [notice, setNotice] = useState<string>();
  const remove = useMutation({
    mutationFn: (family: FontFamily) =>
      deleteFont(family.id, auth.status?.csrfToken ?? ""),
    onSuccess: async (_, family) => {
      setNotice(undefined);
      toast.add({
        title: t("fonts.deleted", { family: family.family }),
        type: "success",
      });
      await client.invalidateQueries({ queryKey: fontKeys.library });
    },
    onError: (error) => setNotice(apiErrorMessage(error)),
  });
  const added = (family: FontFamily) => {
    setDialog(undefined);
    toast.add({
      title: t("fonts.added", { family: family.family }),
      type: "success",
    });
  };
  return (
    <>
      {confirmDialog}
      <section className="grid gap-4 pt-6">
        {canManage && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="default" onClick={() => void openFont("google")}>
              <CloudDownload size={16} aria-hidden="true" />
              {t("fonts.addGoogle")}
            </Button>
            <Button variant="outline" onClick={() => void openFont("upload")}>
              <Upload size={16} aria-hidden="true" />
              {t("fonts.upload")}
            </Button>
          </div>
        )}
        {notice && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        )}
        {library.isError && (
          <Alert variant="destructive">
            <AlertDescription>
              {apiErrorMessage(library.error)}
            </AlertDescription>
          </Alert>
        )}
        {library.isLoading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner aria-hidden="true" />
            {t("fonts.loading")}
          </p>
        ) : library.families.length === 0 && !library.isError ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Type size={24} aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>{t("fonts.empty")}</EmptyTitle>
              <EmptyDescription>{t("fonts.emptyHint")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <Field className="max-w-md">
              <FieldLabel htmlFor="font-library-sample">
                {t("fonts.sampleLabel")}
              </FieldLabel>
              <Input
                id="font-library-sample"
                value={sample}
                maxLength={120}
                placeholder={t("fonts.sample")}
                onChange={(event) => setSample(event.target.value)}
              />
            </Field>
            <ul className="grid gap-3 lg:grid-cols-2">
              {library.families.map((family) => (
                <li key={family.id} className="min-w-0">
                  <FamilyCard
                    family={family}
                    sample={sample.trim() || t("fonts.sample")}
                    onRemove={
                      canManage
                        ? () =>
                            void confirm({
                              title: t("fonts.deleteTitle", {
                                family: family.family,
                              }),
                              body: t("fonts.deleteDescription"),
                              action: t("common:actions.delete"),
                              destructive: true,
                            }).then((ok) => {
                              if (ok) remove.mutate(family);
                            })
                        : undefined
                    }
                    removing={remove.isPending}
                  />
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="max-w-[760px] text-sm text-muted-foreground">
          {t("fonts.offlineNote")}
        </p>
      </section>
      {dialog === "google" && (
        <GoogleFontDialog
          onClose={() => setDialog(undefined)}
          onAdded={added}
        />
      )}
      {dialog === "upload" && (
        <UploadFontDialog
          onClose={() => setDialog(undefined)}
          onUploaded={async () => {
            await client.invalidateQueries({ queryKey: fontKeys.library });
          }}
        />
      )}
    </>
  );
}

function FamilyCard({
  family,
  sample,
  onRemove,
  removing,
}: {
  family: FontFamily;
  sample: string;
  /** Absent for a person who cannot change the library. */
  onRemove: (() => void) | undefined;
  removing: boolean;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const locale = useFormatLocale();
  const headingId = useId();
  const styles = fontStyles(family.faces);
  const styleNames = [
    ...(styles.range
      ? [
          t("fonts.weightRange", {
            min: styles.range[0],
            max: styles.range[1],
          }),
        ]
      : styles.weights.map((weight) => weightName(t, weight))),
    ...(styles.italic ? [t("fonts.google.style.italic")] : []),
  ];
  return (
    <article
      aria-labelledby={headingId}
      className="grid h-full content-start gap-4 rounded-xl border border-border bg-card p-4"
    >
      <header className="flex min-h-9 items-center gap-2">
        <h3 id={headingId} className="min-w-0 truncate font-medium">
          {family.family}
        </h3>
        <Badge variant="secondary">
          {family.source === "google"
            ? t("fonts.sourceGoogle")
            : t("fonts.sourceUpload")}
        </Badge>
        {onRemove && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="ml-auto shrink-0"
            aria-label={t("fonts.deleteFamily", { family: family.family })}
            disabled={removing}
            onClick={onRemove}
          >
            <Trash2 size={16} aria-hidden="true" />
          </Button>
        )}
      </header>
      <FontSpecimen fontFamily={libraryFamilyName(family.id)} text={sample} />
      <div className="mt-auto grid gap-1 text-sm">
        <p>{styleNames.join(", ")}</p>
        {styles.lacksBold && (
          <p className="text-muted-foreground">{t("fonts.noBold")}</p>
        )}
        <p className="text-muted-foreground">
          {[
            family.subsets
              .map((subset) => subsetName(t, subset, locale))
              .join(", "),
            formatBytes(family.totalBytes, locale),
            family.license || t("fonts.licenseAttested"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
    </article>
  );
}
