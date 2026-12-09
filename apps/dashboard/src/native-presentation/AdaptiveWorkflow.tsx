import { useRef, type ReactNode, type RefObject } from "react";
import { cn } from "cn";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { usePhoneLayout } from "@/hooks/use-phone-layout";
import {
  WorkflowContent,
  WorkflowDescription,
  WorkflowDialog,
  WorkflowFooter,
  WorkflowHeader,
  WorkflowTitle,
} from "./WorkflowDialog";

/**
 * Where a wide viewport shows the workflow. dialog: a centered dialog for a
 * review or a short form. wide: a large dialog for a multi-step workflow.
 * side: a side sheet beside the page it serves.
 */
export type AdaptiveWorkflowFrame = "dialog" | "wide" | "side";

const desktopContent: Record<AdaptiveWorkflowFrame, string> = {
  dialog:
    "max-h-[min(90dvh,48rem)] grid-cols-1 grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-2xl",
  wide: "flex max-h-[min(860px,calc(100dvh-3rem))] max-w-4xl flex-col gap-0 overflow-hidden p-0",
  side: "flex w-full flex-col gap-4 sm:max-w-lg lg:max-w-2xl",
};

/**
 * One shape for a workflow in every frame: a header, a body that scrolls, and
 * a footer that stays in view. A native presentation shows it embedded under
 * native chrome. Otherwise a phone-width viewport gets a bottom drawer and a
 * wider one gets the desktop frame. The choice follows viewport width, never
 * device detection, and only one frame mounts, so the body's controls exist
 * once.
 */
export function AdaptiveWorkflow({
  embedded = false,
  nativeTitle,
  busy = false,
  open,
  onOpenChange,
  title,
  description,
  footer,
  frame = "dialog",
  focusBody = false,
  initialFocus,
  bodyClassName,
  children,
}: {
  /** Set only by a registered presentation route. */
  embedded?: boolean;
  /** The native header title, when it differs from title. */
  nativeTitle?: string;
  /** Locks dismissal while the workflow writes. */
  busy?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  footer?: ReactNode;
  frame?: AdaptiveWorkflowFrame;
  /**
   * Start focus on the scrolling body, so a long review is not scrolled past
   * its top by focus landing on a control inside it.
   */
  focusBody?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
  bodyClassName?: string;
  children: ReactNode;
}) {
  const phone = usePhoneLayout();
  const bodyRef = useRef<HTMLDivElement>(null);
  const focus = initialFocus ?? (focusBody ? bodyRef : undefined);
  // Focusable so a keyboard can scroll it.
  const body = (className: string) => (
    <div
      ref={bodyRef}
      tabIndex={0}
      role="region"
      aria-label={title}
      className={cn(
        "min-h-0 min-w-0 overflow-y-auto outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset",
        className,
        bodyClassName,
      )}
    >
      {children}
    </div>
  );

  if (embedded) {
    return (
      <WorkflowDialog
        embedded
        open={open}
        title={nativeTitle ?? title}
        busy={busy}
        onOpenChange={onOpenChange}
      >
        <WorkflowContent>
          <WorkflowHeader>
            <WorkflowTitle>{title}</WorkflowTitle>
            <WorkflowDescription>{description}</WorkflowDescription>
          </WorkflowHeader>
          <div className={cn("min-w-0 flex-1", bodyClassName)}>{children}</div>
          {footer && <WorkflowFooter>{footer}</WorkflowFooter>}
        </WorkflowContent>
      </WorkflowDialog>
    );
  }

  if (phone) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange} showSwipeHandle>
        <DrawerContent
          className="flex max-h-[calc(100dvh-1rem)] flex-col"
          initialFocus={focus}
        >
          <DrawerHeader className="shrink-0 text-left">
            <DrawerTitle>{title}</DrawerTitle>
            <DrawerDescription>{description}</DrawerDescription>
          </DrawerHeader>
          {body("flex-1 px-4 py-4")}
          {footer && (
            <DrawerFooter className="shrink-0 flex-col-reverse border-t bg-background pt-4">
              {footer}
            </DrawerFooter>
          )}
        </DrawerContent>
      </Drawer>
    );
  }

  if (frame === "side") {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          className={desktopContent.side}
          initialFocus={focus}
        >
          <SheetHeader className="shrink-0">
            <SheetTitle>{title}</SheetTitle>
            <SheetDescription>{description}</SheetDescription>
          </SheetHeader>
          {body("flex-1 px-4 pb-4 sm:px-6")}
          {footer && (
            <SheetFooter className="shrink-0 border-t bg-background">
              {footer}
            </SheetFooter>
          )}
        </SheetContent>
      </Sheet>
    );
  }

  const wide = frame === "wide";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={desktopContent[frame]} initialFocus={focus}>
        <DialogHeader
          className={wide ? "shrink-0 px-6 pt-6 pb-4" : "px-4 pt-4 pr-12 pb-3"}
        >
          <DialogTitle className={wide ? "text-lg" : "text-base"}>
            {title}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {body(wide ? "flex-1 px-4 pb-4 sm:px-6" : "px-4 py-4")}
        {footer && (
          <DialogFooter
            className={cn(
              "m-0 rounded-none px-4 py-3",
              wide && "shrink-0 border-t",
            )}
          >
            {footer}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
