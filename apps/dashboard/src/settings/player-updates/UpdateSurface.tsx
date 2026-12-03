import {
  WorkflowDialog,
  WorkflowContent,
  WorkflowDescription,
  WorkflowFooter,
  WorkflowHeader,
  WorkflowTitle,
} from "@/native-presentation/WorkflowDialog";
import type { ReactNode } from "react";
import { usePhoneLayout } from "../../hooks/use-phone-layout";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetFooter,
} from "../../components/ui/sheet";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "../../components/ui/dialog";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerDescription,
  DrawerFooter,
} from "../../components/ui/drawer";

export function UpdateSurface({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  presentation = "sheet",
  embeddedTitle,
  busy = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  presentation?: "sheet" | "dialog";
  embeddedTitle?: string;
  busy?: boolean;
}) {
  const phone = usePhoneLayout();
  const body = (
    <div className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto px-4 pb-4 sm:px-6">
      {children}
    </div>
  );

  if (embeddedTitle !== undefined) {
    return (
      <WorkflowDialog
        embedded
        open={open}
        title={embeddedTitle}
        busy={busy}
        onOpenChange={onOpenChange}
      >
        <WorkflowContent>
          <WorkflowHeader>
            <WorkflowTitle>{title}</WorkflowTitle>
            <WorkflowDescription>{description}</WorkflowDescription>
          </WorkflowHeader>
          <div className="grid flex-1 content-start gap-5">{children}</div>
          {footer && <WorkflowFooter>{footer}</WorkflowFooter>}
        </WorkflowContent>
      </WorkflowDialog>
    );
  }

  if (phone) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange} showSwipeHandle>
        <DrawerContent className="flex max-h-[calc(100dvh-1rem)] flex-col">
          <DrawerHeader className="shrink-0 text-left">
            <DrawerTitle>{title}</DrawerTitle>
            <DrawerDescription>{description}</DrawerDescription>
          </DrawerHeader>
          {body}
          {footer && (
            <DrawerFooter className="shrink-0 border-t bg-background">
              {footer}
            </DrawerFooter>
          )}
        </DrawerContent>
      </Drawer>
    );
  }

  if (presentation === "dialog") {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[min(860px,calc(100dvh-3rem))] max-w-4xl flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="shrink-0 px-6 pt-6 pb-4">
            <DialogTitle className="text-lg">{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {body}
          {footer && (
            <DialogFooter className="m-0 shrink-0 rounded-none border-t px-4 py-3">
              {footer}
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-4 sm:max-w-lg lg:max-w-2xl"
      >
        <SheetHeader className="shrink-0">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        {body}
        {footer && (
          <SheetFooter className="shrink-0 border-t bg-background">
            {footer}
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}
