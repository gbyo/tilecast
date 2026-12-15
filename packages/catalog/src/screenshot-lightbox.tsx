import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Button } from "@tilecast/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@tilecast/ui/dialog";
import type { PluginScreenshot } from "./plugin-model";

type Direction = "previous" | "next";

/**
 * One screenshot at full size, with the rest a step away. Previous and Next
 * and the arrow keys move through the listing without closing the dialog,
 * and stop at the ends, as the carousel does. The arrow keys follow the
 * reading direction. They work wherever the engine leaves focus while the
 * dialog is open, as Escape does: mobile WebKit can open the dialog without
 * moving focus into it. Escape and the close button leave through the
 * Dialog, which hands focus back to the slide that opened it.
 */
export function ScreenshotLightbox({
  screenshots,
  index,
  onIndexChange,
  onClose,
}: {
  screenshots: PluginScreenshot[];
  /** The open screenshot, or null while the dialog is closed. */
  index: number | null;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("plugins");
  const contentRef = useRef<HTMLDivElement>(null);
  const previousRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const [last, setLast] = useState<Direction | null>(null);
  const selected = index === null ? undefined : screenshots[index];
  const total = screenshots.length;
  const many = total > 1;
  const atStart = index === 0;
  const atEnd = index === total - 1;

  // A button that reaches an end disables itself while it holds focus. Hand
  // focus to the opposite button so the dialog never loses its place.
  useEffect(() => {
    if (last === "previous" && atStart) nextRef.current?.focus();
    if (last === "next" && atEnd) previousRef.current?.focus();
  }, [last, atStart, atEnd, index]);

  const step = (direction: Direction) => {
    if (index === null) return;
    const target = direction === "next" ? index + 1 : index - 1;
    if (target < 0 || target >= total) return;
    setLast(direction);
    onIndexChange(target);
  };

  /** Moves for an arrow key; returns whether the key was one. */
  const arrow = (event: {
    key: string;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
  }) => {
    if (!many || event.altKey || event.ctrlKey || event.metaKey) return false;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return false;
    const direction = getComputedStyle(
      contentRef.current ?? document.documentElement,
    ).direction;
    const backKey = direction === "rtl" ? "ArrowRight" : "ArrowLeft";
    step(event.key === backKey ? "previous" : "next");
    return true;
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (arrow(event)) event.preventDefault();
  };

  // Keys whose target is outside the dialog: the engine left focus behind.
  const arrowRef = useRef(arrow);
  arrowRef.current = arrow;
  const open = index !== null;
  useEffect(() => {
    if (!open) return;
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof Node && contentRef.current?.contains(target))
        return;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName))
      )
        return;
      if (arrowRef.current(event)) event.preventDefault();
    };
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => document.removeEventListener("keydown", onDocumentKeyDown);
  }, [open]);

  return (
    <Dialog
      open={selected !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          setLast(null);
          onClose();
        }
      }}
    >
      <DialogContent
        ref={contentRef}
        className="gap-3 p-3 sm:max-w-5xl"
        onKeyDown={onKeyDown}
      >
        <DialogHeader className="px-1 pr-8">
          <DialogTitle className="sr-only">
            {t("storeDetail.screenshots.lightboxTitle", {
              current: (index ?? 0) + 1,
              total,
            })}
          </DialogTitle>
          <DialogDescription>{selected?.alt}</DialogDescription>
        </DialogHeader>
        {selected && (
          <img
            src={selected.url}
            alt={selected.alt}
            decoding="async"
            referrerPolicy="no-referrer"
            className="max-h-[75vh] w-full rounded-lg bg-muted object-contain"
          />
        )}
        {many && index !== null && (
          <div className="flex items-center justify-center gap-3">
            <Button
              ref={previousRef}
              variant="outline"
              size="icon-sm"
              disabled={atStart}
              onClick={() => step("previous")}
            >
              <ArrowLeft aria-hidden="true" className="rtl:rotate-180" />
              <span className="sr-only">
                {t("storeDetail.screenshots.previous")}
              </span>
            </Button>
            <p
              aria-live="polite"
              className="min-w-16 text-center text-sm text-muted-foreground tabular-nums"
            >
              {t("storeDetail.screenshots.position", {
                current: index + 1,
                total,
              })}
            </p>
            <Button
              ref={nextRef}
              variant="outline"
              size="icon-sm"
              disabled={atEnd}
              onClick={() => step("next")}
            >
              <ArrowRight aria-hidden="true" className="rtl:rotate-180" />
              <span className="sr-only">
                {t("storeDetail.screenshots.next")}
              </span>
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
