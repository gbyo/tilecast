import { useFormatLocale } from "@tilecast/studio";

const STEPS: { unit: Intl.RelativeTimeFormatUnit; ms: number }[] = [
  { unit: "day", ms: 86_400_000 },
  { unit: "hour", ms: 3_600_000 },
  { unit: "minute", ms: 60_000 },
];

const WEEK = 7 * 86_400_000;

/** How long ago, or the date once that reads better. Hover for the time. */
export function TimeAgo({
  iso,
  className,
}: {
  iso: string;
  className?: string;
}) {
  const locale = useFormatLocale();
  const at = new Date(iso);
  return (
    <time
      dateTime={iso}
      title={at.toLocaleString(locale)}
      className={className}
    >
      {timeAgo(at, locale)}
    </time>
  );
}

export function timeAgo(at: Date, locale: string, now = Date.now()): string {
  const delta = at.getTime() - now;
  if (Math.abs(delta) >= WEEK)
    return at.toLocaleDateString(locale, {
      month: "short",
      day: "numeric",
      ...(at.getFullYear() !== new Date(now).getFullYear() && {
        year: "numeric",
      }),
    });
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const step = STEPS.find(({ ms }) => Math.abs(delta) >= ms);
  return step
    ? formatter.format(Math.trunc(delta / step.ms), step.unit)
    : formatter.format(0, "second");
}
