import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert, CircleCheck, Upload, X } from "lucide-react";
import { uploadFont } from "../../api/fonts";
import { useAuth } from "../../auth/AuthProvider";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  WorkflowDialog,
  WorkflowContent,
  WorkflowDescription,
  WorkflowFooter,
  WorkflowHeader,
  WorkflowTitle,
} from "@/native-presentation/WorkflowDialog";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Spinner } from "../../components/ui/spinner";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { formatBytes } from "../../lib/formatBytes";
import { newUuid } from "../../lib/uuid";

type UploadOutcome = {
  name: string;
  ok: boolean;
  message: string;
};

/**
 * Upload TTF or OTF faces. Each file is one request; a face joins the
 * uploaded family whose name its own name table declares.
 */
export function UploadFontDialog({
  embedded = false,
  onClose,
  onUploaded,
}: {
  embedded?: boolean;
  onClose: () => void;
  onUploaded: () => Promise<void>;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const auth = useAuth();
  const [files, setFiles] = useState<File[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [outcomes, setOutcomes] = useState<UploadOutcome[]>([]);
  const choose = (chosen: FileList | null) => {
    const known = new Set(files.map((file) => file.name + file.size));
    setFiles([
      ...files,
      ...Array.from(chosen ?? []).filter(
        (file) => !known.has(file.name + file.size),
      ),
    ]);
    setOutcomes([]);
  };
  const upload = async () => {
    setBusy(true);
    const results: UploadOutcome[] = [];
    for (const file of files) {
      try {
        // One at a time: faces of a new family must not race to create it.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        const result = await uploadFont(
          file,
          confirmed,
          auth.status?.csrfToken ?? "",
        );
        results.push({
          name: file.name,
          ok: true,
          message: result.embeddingRestricted
            ? t("fonts.uploadDialog.restricted", {
                family: result.family.family,
              })
            : t("fonts.uploadDialog.stored", { family: result.family.family }),
        });
      } catch (error) {
        results.push({
          name: file.name,
          ok: false,
          message: apiErrorMessage(error),
        });
      }
      setOutcomes([...results]);
    }
    setBusy(false);
    setFiles([]);
    if (results.some((result) => result.ok)) await onUploaded();
  };
  return (
    <WorkflowDialog
      embedded={embedded}
      title={t("fonts.uploadDialog.title")}
      busy={busy}
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <WorkflowContent className="max-h-[calc(100dvh-2rem)] max-w-lg overflow-y-auto">
        <WorkflowHeader>
          <WorkflowTitle>{t("fonts.uploadDialog.title")}</WorkflowTitle>
          <WorkflowDescription>
            {t("fonts.uploadDialog.description")}
          </WorkflowDescription>
        </WorkflowHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void upload();
          }}
        >
          <Field>
            <FieldLabel htmlFor="font-upload-files">
              {t("fonts.uploadDialog.filesLabel")}
            </FieldLabel>
            {/* The whole area takes a drop. The button and the input stay for
                a keyboard and for touch. */}
            <div
              data-dragging={dragging || undefined}
              className="grid justify-items-center gap-3 rounded-lg border border-dashed border-input p-5 text-center data-dragging:border-ring data-dragging:bg-muted"
              onDragOver={(event) => {
                event.preventDefault();
                if (!busy) setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                if (!busy) choose(event.dataTransfer.files);
              }}
            >
              <p className="text-sm text-muted-foreground">
                {t("fonts.uploadDialog.drop")}
              </p>
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => fileInput.current?.click()}
              >
                <Upload size={16} aria-hidden="true" />
                {t("fonts.uploadDialog.choose")}
              </Button>
              <Input
                ref={fileInput}
                id="font-upload-files"
                className="visually-hidden"
                tabIndex={-1}
                type="file"
                multiple
                accept=".ttf,.otf,font/ttf,font/otf"
                disabled={busy}
                onChange={(event) => {
                  choose(event.target.files);
                  // The same file can be chosen again after a correction.
                  event.target.value = "";
                }}
              />
            </div>
            <FieldDescription>
              {t("fonts.uploadDialog.filesHint")}
            </FieldDescription>
          </Field>
          {files.length > 0 && (
            <ul className="grid gap-2">
              {files.map((file) => (
                <li
                  key={file.name + file.size}
                  className="flex items-center gap-3 rounded-lg border border-border px-3 py-1.5"
                >
                  <FilePreview file={file} />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={busy}
                    aria-label={t("fonts.uploadDialog.removeFile", {
                      name: file.name,
                    })}
                    onClick={() =>
                      setFiles((current) =>
                        current.filter((entry) => entry !== file),
                      )
                    }
                  >
                    <X size={16} aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <Field orientation="horizontal" className="items-start">
            <Checkbox
              id="font-upload-rights"
              checked={confirmed}
              disabled={busy}
              onCheckedChange={(checked) => setConfirmed(checked === true)}
            />
            <FieldLabel htmlFor="font-upload-rights" className="font-normal">
              {t("fonts.uploadDialog.rights")}
            </FieldLabel>
          </Field>
          {outcomes.length > 0 && (
            <ul className="grid gap-2" aria-live="polite">
              {outcomes.map((outcome, index) => (
                <li key={outcome.name + index}>
                  <Alert variant={outcome.ok ? "default" : "destructive"}>
                    {outcome.ok ? (
                      <CircleCheck aria-hidden="true" />
                    ) : (
                      <CircleAlert aria-hidden="true" />
                    )}
                    <AlertDescription>
                      <span className="font-medium">{outcome.name}</span>
                      {": "}
                      {outcome.message}
                    </AlertDescription>
                  </Alert>
                </li>
              ))}
            </ul>
          )}
          <WorkflowFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              {t("common:actions.close")}
            </Button>
            <Button
              type="submit"
              disabled={busy || files.length === 0 || !confirmed}
            >
              {busy && <Spinner aria-hidden="true" />}
              {busy
                ? t("fonts.uploadDialog.uploading")
                : files.length > 0
                  ? t("fonts.uploadDialog.submit", { count: files.length })
                  : t("fonts.upload")}
            </Button>
          </WorkflowFooter>
        </form>
      </WorkflowContent>
    </WorkflowDialog>
  );
}

/** A chosen file, with its name drawn in the font itself. */
function FilePreview({ file }: { file: File }) {
  const locale = useFormatLocale();
  const [family, setFamily] = useState<string>();
  useEffect(() => {
    if (typeof FontFace === "undefined") return;
    let face: FontFace | undefined;
    let active = true;
    // The Server checks the file again. A file the browser cannot read
    // only stays without a preview here.
    void file
      .arrayBuffer()
      .then((data) => {
        // randomUUID exists only in secure contexts; Studio also runs on HTTP.
        const name = `tcu-${newUuid()}`;
        return new FontFace(name, data).load();
      })
      .then((loaded) => {
        if (!active) return;
        face = loaded;
        (document.fonts as unknown as { add(face: FontFace): void }).add(face);
        setFamily(face.family);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (face)
        (document.fonts as unknown as { delete(face: FontFace): void }).delete(
          face,
        );
    };
  }, [file]);
  return (
    <div className="grid min-w-0 flex-1">
      <p
        className="truncate text-xl leading-tight"
        aria-hidden="true"
        style={
          family ? { fontFamily: `"${family}", var(--font-sans)` } : undefined
        }
      >
        {/* i18n-ignore: a type specimen, hidden from assistive technology */}
        Aa Bb 0123
      </p>
      <p className="truncate text-sm">
        {file.name}{" "}
        <span className="text-muted-foreground">
          {formatBytes(file.size, locale)}
        </span>
      </p>
    </div>
  );
}
