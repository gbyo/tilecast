import * as React from "react";
import { cn } from "cn";
import { DialogContent as SharedDialogContent } from "@tilecast/ui/dialog";
import { GrowNativePresentation } from "@/native-presentation/presentationContext";

export {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
} from "@tilecast/ui/dialog";

/** The shared dialog, which also grows a native sheet that presents it. */
export function DialogContent({
  children,
  className,
  scrollable = false,
  ...props
}: React.ComponentProps<typeof SharedDialogContent> & {
  /** For long forms with a header, scrollable body, and persistent footer. */
  scrollable?: boolean;
}) {
  return (
    <SharedDialogContent
      className={cn(
        scrollable && "grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden",
        className,
      )}
      {...props}
    >
      <GrowNativePresentation />
      {children}
    </SharedDialogContent>
  );
}

export function DialogBody({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-body"
      className={cn(
        "min-h-0 min-w-0 overflow-y-auto overscroll-contain pr-1",
        className,
      )}
      {...props}
    />
  );
}
