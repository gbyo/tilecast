import { instantToWall, wallToInstant } from "../schedules/scheduleEditorModel";
import {
  check,
  find,
  name,
  ok,
  page,
  remove,
  text,
  uid,
  unsupported,
  type State,
  type Schema,
  type Context,
} from "./model";

type Schedule = Schema["Schedule"];
type Screen = Schema["Screen"];

export function applies(s: State, r: Schedule, screen: Screen) {
  const members = screen.syncGroupId
    ? s.screens.filter((m) => m.syncGroupId === screen.syncGroupId)
    : [screen];
  return r.targets.some((t) =>
    t.type === "group"
      ? t.id === screen.syncGroupId
      : members.some(
          (m) => t.id === (t.type === "location" ? m.locationId : m.id),
        ),
  );
}
function occurrence(r: Schedule, at: string) {
  if (r.type === "one_time")
    return { start: r.oneTimeStart!, end: r.oneTimeEnd! };
  const zone = r.timezone;
  const date = instantToWall(at, zone).slice(0, 10);
  const anchor = date < (r.startDate ?? "") ? r.startDate! : date;
  for (let i = -1; i <= 7; i++) {
    const day = new Date(Date.parse(anchor) + 86400000 * i);
    const d = day.toISOString().slice(0, 10);
    if (
      !(r.daysOfWeek ?? []).includes(day.getUTCDay()) ||
      d < (r.startDate ?? "") ||
      d > (r.endDate ?? "9999")
    )
      continue;
    const start = wallToInstant(d + "T" + r.dailyStart, zone);
    if (r.dailyEnd! <= r.dailyStart!) day.setUTCDate(day.getUTCDate() + 1);
    const end = wallToInstant(
      day.toISOString().slice(0, 10) + "T" + r.dailyEnd,
      zone,
      { after: Date.parse(start) },
    );
    if (Date.parse(end) > Date.parse(at)) return { start, end };
  }
}
export function ranked(s: State, screen: Screen, at: string) {
  return s.schedules
    .filter((r) => r.enabled && applies(s, r, screen))
    .flatMap((r) => {
      const interval = occurrence(r, at);
      if (
        !interval ||
        Date.parse(interval.start) > Date.parse(at) ||
        Date.parse(at) >= Date.parse(interval.end)
      )
        return [];
      return [
        {
          ...r,
          specificity: r.targets.some(
            (t) => t.type === "screen" && t.id === screen.id,
          )
            ? 2
            : 1,
          ...interval,
        },
      ];
    })
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        b.specificity - a.specificity ||
        Date.parse(b.start) - Date.parse(a.start) ||
        a.id.localeCompare(b.id),
    );
}
export function reference(
  s: State,
  input: { playlistId?: unknown; layoutId?: unknown },
) {
  check(
    Boolean(input.playlistId) !== Boolean(input.layoutId),
    "Select one published presentation.",
  );
  const playlist = input.playlistId
    ? find(s.published, text(input.playlistId))
    : undefined;
  const layout = input.layoutId
    ? find(s.publishedLayouts, text(input.layoutId))
    : undefined;
  return {
    playlistId: playlist?.id,
    playlistName: playlist?.name,
    layoutId: layout?.id,
    layoutName: layout?.name,
    presentationType: playlist ? ("playlist" as const) : ("layout" as const),
  };
}
function parseSchedule(
  s: State,
  input: unknown,
  id: string,
  now: string,
): Schedule {
  const b = input as Schema["ScheduleInput"];
  if (b.displayAction) unsupported();
  const ref = reference(s, b);
  check(b.type === "one_time" || b.type === "weekly");
  new Intl.DateTimeFormat("en", { timeZone: b.timezone });
  check(
    b.timezone &&
      Number.isInteger(b.priority) &&
      Math.abs(b.priority) <= 999 &&
      typeof b.enabled === "boolean" &&
      b.targets?.length,
  );
  if (b.type === "weekly") {
    check(
      b.daysOfWeek?.length &&
        b.daysOfWeek.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) &&
        [b.dailyStart, b.dailyEnd].every((t) =>
          /^([01]\d|2[0-3]):[0-5]\d$/.test(t ?? ""),
        ),
    );
    check(!b.startDate || !b.endDate || b.startDate <= b.endDate);
  } else check(Date.parse(b.oneTimeStart!) < Date.parse(b.oneTimeEnd!));
  const targets = b.targets.map(({ type, id }) => {
    check(["screen", "group", "location"].includes(type));
    const item =
      type === "location"
        ? find(s.locations, id)
        : type === "group"
          ? find(s.groups, id)
          : find(s.screens, id);
    return { type, id, name: item.name };
  });
  return {
    id,
    name: name(b.name),
    description: text(b.description),
    ...ref,
    playlistName: ref.playlistName ?? ref.layoutName!,
    type: b.type,
    enabled: b.enabled,
    priority: b.priority,
    timezone: b.timezone,
    daysOfWeek: b.daysOfWeek ?? [],
    startDate: b.startDate ?? undefined,
    endDate: b.endDate ?? undefined,
    dailyStart: b.dailyStart ?? undefined,
    dailyEnd: b.dailyEnd ?? undefined,
    oneTimeStart: b.oneTimeStart ?? undefined,
    oneTimeEnd: b.oneTimeEnd ?? undefined,
    specificity: 0,
    targets,
    createdAt: now,
    updatedAt: now,
  };
}
export function schedules({ s, id, action, method, now, q, body }: Context) {
  if (!id && method === "GET") {
    const rows = s.schedules.filter((r) =>
      (["type", "presentationType", "enabled"] as const).every(
        (key) => !q.has(key) || String(r[key]) === q.get(key),
      ),
    );
    if (q.get("sort") === "priority")
      rows.sort((a, b) => b.priority - a.priority);
    if (q.get("sort") === "name")
      rows.sort((a, b) => a.name.localeCompare(b.name));
    return page(rows, q, {
      defaultTimezone: s.settings.values["organization.timezone"],
    });
  }
  if (method === "POST" && (id === "preflight" || id === "preview")) {
    const proposed = body.proposedSchedule
      ? parseSchedule(
          s,
          body.proposedSchedule,
          text(body.scheduleId) || uid(),
          now,
        )
      : undefined;
    const draft = proposed
      ? {
          ...s,
          schedules: [
            ...s.schedules.filter((r) => r.id !== proposed.id),
            { ...proposed, enabled: true },
          ],
        }
      : s;
    if (id === "preview") {
      const screen = find(s.screens, text(body.screenId)),
        at = text(body.timestamp);
      const active = ranked(draft, screen, at);
      return ok({
        screenId: screen.id,
        at,
        winningSchedule: active[0],
        winningPlaylistId: active[0]?.playlistId,
        applicableSchedules: active,
        conflicts: active.slice(1),
      });
    }
    check(proposed);
    const interval = occurrence(proposed, now);
    const running =
      !!interval &&
      Date.parse(interval.start) <= Date.parse(now) &&
      Date.parse(now) < Date.parse(interval.end);
    const checkedAt = running
      ? now
      : interval && Date.parse(interval.end) > Date.parse(now)
        ? interval.start
        : undefined;
    const targets = s.screens.filter((screen) => applies(s, proposed, screen));
    const screens = targets.flatMap((screen) => {
      const winner = checkedAt && ranked(draft, screen, checkedAt)[0];
      return winner && winner.id !== proposed.id
        ? [
            {
              screenId: screen.id,
              name: screen.name,
              outcome: "superseded" as const,
              winnerName: winner.name,
              winnerScheduleId: winner.id,
            },
          ]
        : [];
    });
    return ok({
      draftEnabled: proposed.enabled,
      running,
      checkedAt,
      targetScreenCount: targets.length,
      winningScreenCount: checkedAt ? targets.length - screens.length : 0,
      losingScreenCount: screens.length,
      unsupportedScreenCount: 0,
      competitors: [],
      competitorsTruncated: false,
      screens,
      screensTruncated: false,
      issues: [],
    } satisfies Schema["SchedulePreflight"]);
  }
  if (!id && method === "POST") {
    s.schedules.unshift(parseSchedule(s, body, uid(), now));
    return ok(s.schedules[0], 201);
  }
  const row = find(s.schedules, id);
  if (method === "DELETE" && !action) return remove(s.schedules, id);
  if (method === "PATCH" && !action)
    Object.assign(row, parseSchedule(s, body, id, now), {
      createdAt: row.createdAt,
    });
  else if (method === "POST" && ["enable", "disable"].includes(action))
    row.enabled = action === "enable";
  else if (method !== "GET" || action) unsupported();
  return ok(row);
}
