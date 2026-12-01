import { cn } from "cn";
import mosaicLogo from "@/assets/mosaic-logo.svg";

/** Official Mosaic wordmark; callers provide an accessible text label. */
export function MosaicLogo({ className }: { className?: string }) {
  return (
    <img
      src={mosaicLogo}
      alt=""
      aria-hidden="true"
      className={cn(
        "h-auto w-32 shrink-0 object-contain brightness-0 dark:invert",
        className,
      )}
      width={779}
      height={248}
    />
  );
}
