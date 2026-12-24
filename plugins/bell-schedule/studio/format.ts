/** Dates and times of a schedule, in its own time zone. */

/** A calendar date, which has no time zone, as a UTC instant for Intl. */
const dateOf = (date: string) => new Date(`${date}T00:00:00Z`);

export function formatDay(
  date: string,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    ...options,
  }).format(dateOf(date));
}

export function formatClock(
  instant: string | number,
  locale: string,
  timeZone: string,
): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(instant));
}

/** Weekday names with the Server's numbers, Monday first. */
export function weekdays(locale: string) {
  // 4 January 2027 is a Monday.
  return [1, 2, 3, 4, 5, 6, 0].map((value, index) => {
    const date = `2027-01-${String(4 + index).padStart(2, "0")}`;
    return {
      value,
      short: formatDay(date, locale, { weekday: "short" }),
      long: formatDay(date, locale, { weekday: "long" }),
    };
  });
}

export function timezones(current: string): string[] {
  const all = Intl.supportedValuesOf("timeZone");
  return all.includes(current) || !current ? all : [current, ...all];
}
