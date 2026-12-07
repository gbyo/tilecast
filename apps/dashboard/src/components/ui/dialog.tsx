import * as React from "react";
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
  ...props
}: React.ComponentProps<typeof SharedDialogContent>) {
  return (
    <SharedDialogContent {...props}>
      <GrowNativePresentation />
      {children}
    </SharedDialogContent>
  );
}
