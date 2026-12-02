import { CircleCheck, Clock, FileWarning } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import {
  Attachment,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentMedia,
  AttachmentTitle,
} from "../ui/attachment";
import { Progress } from "../ui/progress";
import { Spinner } from "../ui/spinner";

/** Shared visual language for resumable library uploads and picker uploads.
 * Transfer behavior and retry policy remain with each caller. */
export function UploadAttachment({
  name,
  state,
  description,
  error,
  progress,
  thumbnailUrl,
  actions,
}: {
  name: string;
  state: NonNullable<ComponentProps<typeof Attachment>["state"]>;
  description?: ReactNode;
  error?: string;
  progress?: { label: string; value: number };
  thumbnailUrl?: string | null;
  actions?: ReactNode;
}) {
  const showThumbnail = state === "done" && thumbnailUrl;
  return (
    <Attachment state={state} className="w-full" aria-label={name}>
      <AttachmentMedia variant={showThumbnail ? "image" : "icon"}>
        {state === "idle" ? (
          <Clock aria-hidden="true" />
        ) : state === "uploading" || state === "processing" ? (
          <Spinner aria-hidden="true" />
        ) : state === "error" ? (
          <FileWarning aria-hidden="true" />
        ) : showThumbnail ? (
          <img src={thumbnailUrl} alt="" />
        ) : (
          <CircleCheck aria-hidden="true" />
        )}
      </AttachmentMedia>
      <AttachmentContent>
        <AttachmentTitle>{name}</AttachmentTitle>
        <AttachmentDescription role="status">
          {description}
        </AttachmentDescription>
        {error && (
          <p className="text-sm text-destructive wrap-anywhere">{error}</p>
        )}
        {progress && (state === "uploading" || state === "processing") && (
          <Progress
            className="mt-2"
            aria-label={progress.label}
            value={progress.value}
          />
        )}
      </AttachmentContent>
      {actions && <AttachmentActions>{actions}</AttachmentActions>}
    </Attachment>
  );
}
