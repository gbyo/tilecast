import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { Button } from "../../components/ui/button";
import { usePhoneLayout } from "../../hooks/use-phone-layout";
import {
  Drawer,
  DrawerContent,
  DrawerClose,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "../../components/ui/drawer";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../../components/ui/sheet";

/**
 * Responsive secondary detail surface for Screen detail. Phone-sized content
 * uses a bottom Drawer; iPad and desktop use a side Sheet so the underlying
 * fleet stays visible. Opening and closing is owned by Back-able URL state.
 */
export function ScreenDetailPanel({
  open,
  onOpenChange,
  title,
  description,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: ReactNode;
  children: ReactNode;
}) {
  const phone = usePhoneLayout();
  const { t } = useTranslation("common");
  const header = !phone ? (
    <SheetHeader className="border-b border-border">
      <SheetTitle>{title}</SheetTitle>
      <SheetDescription>{description}</SheetDescription>
    </SheetHeader>
  ) : (
    <DrawerHeader className="relative pe-16 text-start">
      <DrawerTitle>{title}</DrawerTitle>
      <DrawerDescription>{description}</DrawerDescription>
      <DrawerClose
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="absolute end-4 top-4"
            aria-label={t("actions.close")}
          />
        }
      >
        <X aria-hidden="true" />
      </DrawerClose>
    </DrawerHeader>
  );
  const body = (
    <div
      className={
        !phone
          ? "min-h-0 flex-1 overflow-y-auto px-4 pb-6 sm:px-6"
          : "min-h-0 flex-1 overflow-y-auto px-4 pb-6"
      }
    >
      {children}
    </div>
  );

  return !phone ? (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full gap-4 overflow-hidden sm:max-w-lg lg:max-w-2xl"
      >
        {header}
        {body}
      </SheetContent>
    </Sheet>
  ) : (
    <Drawer open={open} onOpenChange={onOpenChange} showSwipeHandle>
      <DrawerContent className="max-h-[calc(100dvh-2rem)]">
        {header}
        {body}
      </DrawerContent>
    </Drawer>
  );
}
