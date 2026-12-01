import { cn } from "cn";

/** Four pieces form the Mosaic mark, shared by the prompt and settings. */
export function MosaicMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 40 40"
      className={cn("shrink-0 text-violet-700 dark:text-violet-300", className)}
    >
      <rect width="40" height="40" rx="12" fill="currentColor" opacity=".12" />
      <rect x="9" y="9" width="10" height="10" rx="3" fill="currentColor" />
      <rect
        x="21"
        y="9"
        width="10"
        height="10"
        rx="3"
        fill="currentColor"
        opacity=".48"
      />
      <rect
        x="9"
        y="21"
        width="10"
        height="10"
        rx="3"
        fill="currentColor"
        opacity=".68"
      />
      <rect
        x="21"
        y="21"
        width="10"
        height="10"
        rx="3"
        fill="currentColor"
        opacity=".86"
      />
    </svg>
  );
}
