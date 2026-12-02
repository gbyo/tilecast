import { createContext, useContext, type ReactNode } from "react";
import { cn } from "cn";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { usePresentationChrome } from "./presentationContext";

const EmbeddedWorkflow = createContext(false);

/** Only explicitly registered presentation routes opt into the inline frame.
 * Nested web dialogs retain their own modal behavior. */
export function WorkflowDialog({
  embedded = false,
  title,
  busy = false,
  open,
  onOpenChange,
  onOpenChangeComplete,
  children,
}: {
  embedded?: boolean;
  title: string;
  busy?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenChangeComplete?: (open: boolean) => void;
  children: ReactNode;
}) {
  if (embedded) {
    return (
      <EmbeddedWorkflow.Provider value>
        <WorkflowChrome title={title} busy={busy} />
        {children}
      </EmbeddedWorkflow.Provider>
    );
  }
  return (
    <EmbeddedWorkflow.Provider value={false}>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        onOpenChangeComplete={onOpenChangeComplete}
      >
        {children}
      </Dialog>
    </EmbeddedWorkflow.Provider>
  );
}

function WorkflowChrome({ title, busy }: { title: string; busy: boolean }) {
  const { t } = useTranslation("common");
  usePresentationChrome({
    header: {
      title,
      navigation: "close",
      navigationLabel: t("actions.close"),
    },
    dismissible: !busy,
  });
  return null;
}

export function WorkflowContent({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const embedded = useContext(EmbeddedWorkflow);
  return embedded ? (
    <div className="mx-auto flex min-h-svh w-full max-w-3xl flex-col gap-4 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      {children}
    </div>
  ) : (
    <DialogContent className={className}>{children}</DialogContent>
  );
}

export function WorkflowHeader({ children }: { children: ReactNode }) {
  return useContext(EmbeddedWorkflow) ? (
    <header className="grid gap-2">{children}</header>
  ) : (
    <DialogHeader>{children}</DialogHeader>
  );
}

export function WorkflowTitle({ children }: { children: ReactNode }) {
  return useContext(EmbeddedWorkflow) ? (
    <h1 className="sr-only">{children}</h1>
  ) : (
    <DialogTitle>{children}</DialogTitle>
  );
}

export function WorkflowDescription({ children }: { children: ReactNode }) {
  return useContext(EmbeddedWorkflow) ? (
    <p className="text-sm text-muted-foreground">{children}</p>
  ) : (
    <DialogDescription>{children}</DialogDescription>
  );
}

export function WorkflowFooter({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return useContext(EmbeddedWorkflow) ? (
    <div
      className={cn(
        "mt-4 flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:justify-end",
        className,
      )}
    >
      {children}
    </div>
  ) : (
    <DialogFooter className={className}>{children}</DialogFooter>
  );
}
