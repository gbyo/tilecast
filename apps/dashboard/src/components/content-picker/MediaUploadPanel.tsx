import { newUuid } from "../../lib/uuid";
import { formatDurationClock } from "../../lib/formatDuration";
import { formatBytes } from "../../lib/formatBytes";
import { FileUp, RotateCcw, Upload, X } from "lucide-react";
import { cn } from "cn";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { contentQueries } from "../../data/content";
import {
  uploadDestination,
  uploadFolders,
  useMediaPermissions,
} from "../../content/mediaPermissions";
import type { Asset, AssetStatus } from "../../api/types";
import { apiErrorMessage, useFormatLocale } from "../../i18n";
import { useNativeHaptic } from "../../native-host/useNativeSystem";
import {
  carriesExternalFiles,
  useNativeMediaIntake,
} from "../../native-host/useNativeMediaIntake";
import type { MediaIntakeCompletedPayload } from "../../native-host/protocol";
import { droppedFiles } from "../content/dragDrop";
import { AttachmentAction } from "../ui/attachment";
import { UploadAttachment } from "./UploadAttachment";
import { Button } from "../ui/button";
import { Field, FieldLabel } from "../ui/field";
import { NativeSelect, NativeSelectOption } from "../ui/native-select";

export type MediaUploadState =
  "waiting" | "uploading" | "processing" | "failed" | "ready";

export type MediaUpload = {
  id: string;
  file: File;
  uploaded: number;
  state: MediaUploadState;
  /** Set once the server accepts the upload and creates the library asset. */
  asset?: Asset;
  error?: string;
};

const accepted =
  "image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm,video/x-matroska";
const chunkSize = 4 * 1024 * 1024;
const pollIntervalMs = 1500;
const pollAttempts = 400;
const settled = new Set<AssetStatus>(["ready", "failed", "deleted"]);

// Upload rows map Tilecast's lifecycle onto the generated Attachment states.
// Server-side inspection and encoding stay "processing" until the asset is
// actually ready, so a row never claims completion early.
export function attachmentState(state: MediaUploadState) {
  return (
    {
      waiting: "idle",
      uploading: "uploading",
      processing: "processing",
      failed: "error",
      ready: "done",
    } as const
  )[state];
}

type UploadT = TFunction<["content", "common"]>;

function processingLabel(t: UploadT, asset?: Asset) {
  const status = asset?.processingStatus;
  const stage =
    status === "inspecting"
      ? t("media.status.inspecting")
      : status === "queued" || status === "uploaded"
        ? t("picker.upload.waitingForProcessing")
        : t("media.status.processing");
  return asset?.processingProgress != null
    ? t("picker.upload.stageProgress", {
        stage,
        percent: Math.round(asset.processingProgress),
      })
    : stage;
}

function readyLabel(t: UploadT, asset?: Asset) {
  if (!asset) return t("media.status.ready");
  const parts = [
    t("media.status.ready"),
    asset.type === "video" ? t("media.type.video") : t("media.type.image"),
  ];
  if (asset.width && asset.height) parts.push(`${asset.width}×${asset.height}`);
  if (asset.durationSeconds != null) {
    const seconds = Math.round(asset.durationSeconds);
    parts.push(formatDurationClock(seconds));
  }
  return parts.join(" · ");
}

/**
 * MediaUploadPanel uploads images and videos into the library and follows
 * each new asset until the server finishes processing it. It is surface-free:
 * the Content Picker shows it in its Upload tab and the global Upload media
 * command shows it inside a Dialog.
 */
export function MediaUploadPanel({
  csrf,
  onAsset,
  onActiveChange,
  needsAssets = false,
  className,
}: {
  csrf: string;
  /** Called when an upload creates an asset and whenever its status changes. */
  onAsset?: (asset: Asset) => void;
  /**
   * The caller uses each uploaded asset. The native host's intake reports
   * only an outcome, so these uploads use the browser file input, which
   * also opens the system pickers in a native host.
   */
  needsAssets?: boolean;
  /** Reports whether a file is still transferring, for close protection. */
  onActiveChange?: (active: boolean) => void;
  className?: string;
}) {
  const { t } = useTranslation(["content", "common"]);
  const [uploads, setUploads] = useState<MediaUpload[]>([]);
  const [dragging, setDragging] = useState(false);
  const media = useMediaPermissions();
  const [chosenFolder, setChosenFolder] = useState<string>();
  // An account with the whole library uploads to the root as before. A
  // restricted account must name one of its folders, so the file never
  // exists outside them; the server checks the folder again on completion.
  const folders = useQuery({
    ...contentQueries.folders(),
    enabled: !media.libraryAll,
  });
  const destinationFolders = uploadFolders(media, folders.data ?? []);
  const destination = uploadDestination(media, {
    chosen: chosenFolder,
    folders: folders.data ?? [],
  });
  const destinationRef = useRef(destination);
  useEffect(() => {
    destinationRef.current = destination;
  }, [destination]);
  const [nativeResult, setNativeResult] = useState<
    MediaIntakeCompletedPayload["outcome"] | null
  >(null);
  const input = useRef<HTMLInputElement>(null);
  const haptic = useNativeHaptic();
  // In a native host, "Choose files" opens the system Photos and Files
  // pickers, and the host uploads with its own credential. The browser file
  // input below stays the path everywhere else.
  const nativeIntake = useNativeMediaIntake((result) => {
    setNativeResult(result.outcome);
    if (result.outcome === "completed") haptic("success");
    else if (result.outcome !== "cancelled") haptic("error");
  });
  const mounted = useRef(true);
  const onAssetRef = useRef(onAsset);
  useEffect(() => {
    onAssetRef.current = onAsset;
  }, [onAsset]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const active = uploads.some(
    (upload) => upload.state === "waiting" || upload.state === "uploading",
  );
  useEffect(() => {
    onActiveChange?.(active);
  }, [active, onActiveChange]);

  const update = useCallback((id: string, value: Partial<MediaUpload>) => {
    if (!mounted.current) return;
    setUploads((current) =>
      current.map((upload) =>
        upload.id === id ? { ...upload, ...value } : upload,
      ),
    );
  }, []);

  const follow = useCallback(
    async (id: string, asset: Asset) => {
      let latest = asset;
      for (
        let attempt = 0;
        attempt < pollAttempts && !settled.has(latest.processingStatus);
        attempt += 1
      ) {
        await new Promise((resolve) =>
          window.setTimeout(resolve, pollIntervalMs),
        );
        if (!mounted.current) return;
        const next = await api.asset(asset.id).catch(() => undefined);
        if (!mounted.current) return;
        if (!next) continue;
        latest = next;
        update(id, { asset: latest });
        onAssetRef.current?.(latest);
      }
      if (latest.processingStatus === "ready") {
        haptic("success");
        update(id, { state: "ready", asset: latest });
      } else if (settled.has(latest.processingStatus)) {
        haptic("error");
        update(id, {
          state: "failed",
          asset: latest,
          error: latest.errorMessage || t("picker.upload.processingFailed"),
        });
      }
    },
    [haptic, t, update],
  );

  const upload = useCallback(
    async (file: File, id: string = newUuid()) => {
      const mimeType = file.type || "application/octet-stream";
      setUploads((current) => {
        const next: MediaUpload = { id, file, uploaded: 0, state: "waiting" };
        return current.some((item) => item.id === id)
          ? current.map((item) => (item.id === id ? next : item))
          : [...current, next];
      });
      try {
        if (destinationRef.current === null)
          throw new Error(t("media.upload.chooseFolderFirst"));
        const session = await api.createUpload(
          {
            filename: file.name,
            mimeType,
            sizeBytes: file.size,
            ...(destinationRef.current
              ? { folderId: destinationRef.current }
              : {}),
          },
          csrf,
        );
        if (!mounted.current) return;
        let offset = session.offset;
        update(id, { state: "uploading", uploaded: offset });
        while (offset < file.size) {
          const next = Math.min(file.size, offset + chunkSize);
          offset = await api.uploadChunk(
            session.id,
            offset,
            file.slice(offset, next),
            csrf,
          );
          if (!mounted.current) return;
          update(id, { uploaded: offset });
        }
        const asset = await api.completeUpload(session.id, csrf);
        if (!mounted.current) return;
        update(id, { state: "processing", uploaded: file.size, asset });
        onAssetRef.current?.(asset);
        await follow(id, asset);
      } catch (error) {
        haptic("error");
        update(id, {
          state: "failed",
          error:
            error instanceof Error
              ? apiErrorMessage(error)
              : t("picker.upload.uploadFailed"),
        });
      }
    },
    [csrf, follow, haptic, t, update],
  );

  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    for (const file of Array.from(event.target.files ?? [])) void upload(file);
    event.target.value = "";
  };
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    // The native overlay and WebKit are exclusive drop targets. If WebKit
    // actually receives the drop, it owns it even if a native acknowledgement
    // or cancellation is still in flight.
    if (destination === null) return;
    for (const file of droppedFiles(event.dataTransfer)) void upload(file);
  };
  // In a native host, a drag from another app hands the zone to the host's
  // own drop target, which uploads into the same destination.
  const armNativeDrop = (event: DragEvent<HTMLDivElement>) => {
    if (
      event.relatedTarget instanceof Node &&
      event.currentTarget.contains(event.relatedTarget)
    )
      return;
    if (destination === null || needsAssets || !nativeIntake.available) return;
    if (!carriesExternalFiles(event.dataTransfer)) return;
    setNativeResult(null);
    void nativeIntake.armDrop(event.currentTarget, {
      accept: ["image", "video"],
      ...(destination ? { folderId: destination } : {}),
    });
  };
  const dismiss = (id: string) =>
    setUploads((current) => current.filter((upload) => upload.id !== id));

  return (
    <div className={cn("grid content-start gap-4", className)}>
      {!media.libraryAll && destinationFolders.length > 1 && (
        <Field className="max-w-sm">
          <FieldLabel htmlFor="media-upload-folder">
            {t("media.upload.destinationLabel")}
          </FieldLabel>
          <NativeSelect
            id="media-upload-folder"
            className="w-full"
            value={destination ?? ""}
            onChange={(event) =>
              setChosenFolder(event.target.value || undefined)
            }
          >
            {destination === null && (
              <NativeSelectOption value="">
                {t("media.upload.chooseFolder")}
              </NativeSelectOption>
            )}
            {destinationFolders.map((folder) => (
              <NativeSelectOption key={folder.id} value={folder.id}>
                {folder.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      )}
      {!media.libraryAll &&
        folders.isSuccess &&
        destinationFolders.length === 0 && (
          <p role="status" className="text-sm text-muted-foreground">
            {t("media.upload.noWritableFolder")}
          </p>
        )}
      <div
        data-dragging={dragging || undefined}
        className={cn(
          "flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 text-center transition-colors data-dragging:border-primary data-dragging:bg-muted",
          uploads.length ? "py-6" : "py-12",
        )}
        onDragEnter={armNativeDrop}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
      >
        <div className="flex size-10 items-center justify-center rounded-lg bg-muted text-foreground">
          <Upload className="size-5" aria-hidden="true" />
        </div>
        <div className="grid gap-1">
          <p className="text-sm font-medium">{t("picker.upload.dropTitle")}</p>
          <p className="text-sm text-muted-foreground">
            {t("picker.upload.formatsHint")}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={destination === null || nativeIntake.busy}
          aria-busy={nativeIntake.busy || undefined}
          onClick={() => {
            if (!nativeIntake.available || needsAssets) {
              input.current?.click();
              return;
            }
            setNativeResult(null);
            void nativeIntake
              .request({
                accept: ["image", "video"],
                multiple: true,
                ...(destination ? { folderId: destination } : {}),
              })
              .then((started) => {
                // The host could not begin. Its next status reports the
                // browser path, so the next click opens the file input.
                if (!started) setNativeResult("failed");
              });
          }}
        >
          <FileUp aria-hidden="true" />
          {t("media.empty.chooseFiles")}
        </Button>
        {nativeResult && nativeResult !== "cancelled" && (
          <p role="status" className="text-sm text-muted-foreground">
            {nativeResult === "completed"
              ? t("picker.upload.nativeCompleted")
              : nativeResult === "partial"
                ? t("picker.upload.nativePartial")
                : t("picker.upload.nativeFailed")}
          </p>
        )}
        {/* The native file input is the browser primitive for file choice; the
            visible button above opens it. */}
        <input
          ref={input}
          className="sr-only"
          tabIndex={-1}
          type="file"
          multiple
          accept={accepted}
          aria-label={t("media.upload.chooseFiles")}
          onChange={choose}
        />
      </div>

      {uploads.length > 0 && (
        <section aria-label={t("media.upload.title")} className="grid gap-2">
          {uploads.map((item) => (
            <MediaUploadRow
              key={item.id}
              item={item}
              onRetry={() => void upload(item.file, item.id)}
              onDismiss={() => dismiss(item.id)}
            />
          ))}
        </section>
      )}
    </div>
  );
}

function MediaUploadRow({
  item,
  onRetry,
  onDismiss,
}: {
  item: MediaUpload;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  const locale = useFormatLocale();
  const percent = item.file.size
    ? Math.round((item.uploaded / item.file.size) * 100)
    : 100;
  const name = item.file.name;
  // A failure before the server created an asset can be retried from the
  // same file; a processing failure needs a different file.
  const retryable = item.state === "failed" && !item.asset;
  const settledRow = item.state === "failed" || item.state === "ready";

  return (
    <UploadAttachment
      name={name}
      state={attachmentState(item.state)}
      thumbnailUrl={item.asset?.thumbnailUrl}
      description={
        item.state === "waiting"
          ? t("picker.upload.rowWaiting", {
              size: formatBytes(item.file.size, locale),
            })
          : item.state === "uploading"
            ? t("picker.upload.rowUploading", {
                percent,
                uploaded: formatBytes(item.uploaded, locale),
                total: formatBytes(item.file.size, locale),
              })
            : item.state === "processing"
              ? processingLabel(t, item.asset)
              : item.state === "failed"
                ? item.error
                : readyLabel(t, item.asset)
      }
      progress={
        item.state === "uploading"
          ? { label: t("media.upload.progressLabel", { name }), value: percent }
          : item.state === "processing" &&
              item.asset?.processingProgress != null
            ? {
                label: t("picker.upload.processingProgressLabel", { name }),
                value: Math.round(item.asset.processingProgress),
              }
            : undefined
      }
      actions={
        settledRow && (
          <>
            {retryable && (
              <AttachmentAction
                aria-label={t("picker.upload.retryUpload", { name })}
                onClick={onRetry}
              >
                <RotateCcw aria-hidden="true" />
              </AttachmentAction>
            )}
            <AttachmentAction
              aria-label={t("picker.upload.dismiss", { name })}
              onClick={onDismiss}
            >
              <X aria-hidden="true" />
            </AttachmentAction>
          </>
        )
      }
    />
  );
}
