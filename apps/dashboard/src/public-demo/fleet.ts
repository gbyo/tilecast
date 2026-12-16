import {
  check,
  fail,
  find,
  found,
  inUse,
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
import { applies, ranked, reference } from "./schedules";
type Screen = Schema["Screen"];
type Group = Schema["ScreenGroup"];
const active = (s: State, at: string) =>
  s.overrides.filter(
    (o) =>
      !o.stoppedAt &&
      (!o.expiresAt || Date.parse(o.expiresAt) > Date.parse(at)),
  );
const assignment = (s: State, id: string) =>
  found(s.assignments.find((a) => a.screenId === id));
export function selected(
  s: State,
  screen: Screen,
  at: string,
): Schema["PlaybackPlanSelection"] | undefined {
  if (!screen.enabled) return;
  const override = active(s, at).find(
    (o) => o.targetId === screen.id || o.targetId === screen.syncGroupId,
  );
  const schedule = override ? undefined : ranked(s, screen, at)[0];
  const source = override
    ? "quick_present"
    : schedule
      ? "schedule"
      : "assignment";
  const ref = schedule ?? assignment(s, screen.id);
  const contentId = override?.contentId ?? ref.layoutId ?? ref.playlistId;
  if (!contentId) return;
  const contentType =
    override?.contentType ?? (ref.layoutId ? "layout" : "playlist");
  const row =
    contentType === "asset"
      ? find(s.assets, contentId)
      : contentType === "playlist"
        ? find(s.published, contentId)
        : find(s.publishedLayouts, contentId);
  return {
    source,
    contentType,
    contentId,
    name: row.name,
    revision: "publishedRevision" in row ? row.publishedRevision : undefined,
    selectionId: override?.id ?? schedule?.id,
    scheduleName: schedule?.name,
    reason: override
      ? "active_quick_present"
      : schedule
        ? "schedule_highest_precedence"
        : "assigned_fallback",
  };
}
function monitor(s: State, screen: Screen, now: string) {
  const current = selected(s, screen, now);
  const ref = assignment(s, screen.id);
  const group = screen.syncGroupId
    ? find(s.groups, screen.syncGroupId)
    : undefined;
  return {
    ...ref,
    playlistName: s.published.find((p) => p.id === ref.playlistId)?.name,
    playlistRevision: s.published.find((p) => p.id === ref.playlistId)
      ?.revision,
    layoutName: s.publishedLayouts.find((p) => p.id === ref.layoutId)?.name,
    layoutRevision: s.publishedLayouts.find((p) => p.id === ref.layoutId)
      ?.publishedRevision,
    presentationType: ref.playlistId
      ? "playlist"
      : ref.layoutId
        ? "layout"
        : undefined,
    manifestVersion: s.version,
    playerActiveManifestVersion: s.version,
    synchronizationStatus: "current",
    playbackDisabled: !screen.enabled,
    clockSkewWarningSeconds: 300,
    selectionSource:
      current?.source === "assignment"
        ? "direct_fallback"
        : (current?.source ?? "none"),
    currentPlaylistId:
      current?.contentType === "playlist" ? current.contentId : undefined,
    currentScheduleId:
      current?.source === "schedule" ? current.selectionId : undefined,
    playbackState: current ? "playing" : "idle",
    groups: group ? [{ id: group.id, name: group.name }] : [],
    relevantSchedules: s.schedules
      .filter((r) => applies(s, r, screen))
      .map(
        ({
          id,
          name,
          playlistName,
          layoutName,
          presentationType,
          priority,
          enabled,
        }) => ({
          id,
          name,
          playlistName,
          layoutName,
          presentationType,
          priority,
          enabled,
        }),
      ),
  };
}
function membership(s: State, g: Group, screen: Screen, add: boolean) {
  if (add && screen.syncGroupId)
    fail(
      409,
      "already_grouped",
      "Remove the screen from its current group first.",
    );
  if (!add) check(screen.syncGroupId === g.id);
  screen.syncGroupId = add ? g.id : undefined;
  screen.syncGroupName = add ? g.name : undefined;
  if (add) {
    g.screens.push({
      id: screen.id,
      name: screen.name,
      location: screen.location,
    });
    Object.assign(assignment(s, screen.id), {
      playlistId: g.playlistId,
      layoutId: g.layoutId,
    });
  } else g.screens = g.screens.filter((r) => r.id !== screen.id);
  g.membershipCount = g.screens.length;
}
export function fleet({
  s,
  id,
  domain,
  method,
  action,
  child,
  body,
  now,
  q,
}: Context) {
  const detail = (screen: Screen) => {
    const item = selected(s, screen, now);
    return {
      ...screen,
      nowPlayingName: item?.name,
      nowPlayingType: item?.contentType,
      lastContactAt: now,
      lastHeartbeatAt: now,
    };
  };
  if (domain === "presentation-overrides") {
    if (method === "GET" && !id) {
      const items = active(s, now);
      return ok({ items, total: items.length });
    }
    if (method === "POST" && !id) {
      const { contentType, contentId, targetType, targetId, durationMinutes } =
        body as Schema["PresentationOverrideInput"];
      check(
        ["screen", "group"].includes(targetType) &&
          ["asset", "playlist", "layout"].includes(contentType) &&
          [0, 5, 15, 30, 60].includes(durationMinutes) &&
          body.afterAction === "resume",
      );
      const target =
        targetType === "group"
          ? find(s.groups, targetId)
          : find(s.screens, targetId);
      const content =
        contentType === "asset"
          ? find(s.assets, contentId)
          : contentType === "layout"
            ? find(s.publishedLayouts, contentId)
            : find(s.published, contentId);
      s.overrides = active(s, now).filter((x) => x.targetId !== targetId);
      s.overrides.unshift({
        id: uid(),
        contentType,
        contentId,
        contentName: content.name,
        targetType,
        targetId,
        targetName: target.name,
        startedAt: now,
        expiresAt: durationMinutes
          ? new Date(Date.parse(now) + durationMinutes * 60000).toISOString()
          : undefined,
        durationSeconds: durationMinutes * 60,
        wakeDisplay: false,
        afterAction: "resume",
      });
      return ok(s.overrides[0], 201);
    }
    if (method === "POST" && action === "stop") {
      const o = find(s.overrides, id);
      remove(s.overrides, id);
      return ok({ ...o, stoppedAt: now, stopReason: text(body.reason) });
    }
    return unsupported();
  }
  const groupRoute = domain === "screen-groups";
  if (!id && method === "GET")
    return groupRoute
      ? page(s.groups, q)
      : ok({ items: s.screens.map(detail), total: s.screens.length });
  if (!id && method === "POST" && groupRoute) {
    const g: Group = {
      id: uid(),
      name: name(body.name),
      description: text(body.description),
      displayMode: "mirror",
      membershipCount: 0,
      screens: [],
      playbackEpoch: now,
      createdAt: now,
      updatedAt: now,
    };
    s.groups.unshift(g);
    for (const member of (body.screenIds ?? []) as string[])
      membership(s, g, find(s.screens, member), true);
    return ok(g, 201);
  }
  if (id === "simulated" && !groupRoute && method === "POST" && !action) {
    const row = {
      ...s.screens[0]!,
      id: uid(),
      name: name(body.name),
      description: "",
      syncGroupId: undefined,
      syncGroupName: undefined,
      location: "",
      locationId: undefined,
      locationDetails: undefined,
      roomName: "",
      roomNumber: "",
      createdAt: now,
      updatedAt: now,
      enabled: true,
      status: "online" as const,
    };
    s.screens.unshift(row);
    s.assignments.push({ screenId: row.id });
    return ok(row, 201);
  }
  const screen = groupRoute ? undefined : find(s.screens, id);
  const g = groupRoute
    ? find(s.groups, id)
    : screen?.syncGroupId
      ? find(s.groups, screen.syncGroupId)
      : undefined;
  if (action === "playlist-assignment") {
    if (method === "PUT" || method === "DELETE") {
      const ref =
        method === "PUT"
          ? reference(s, body)
          : {
              playlistId: undefined,
              layoutId: undefined,
              presentationType: undefined,
              playlistName: undefined,
              layoutName: undefined,
            };
      if (g) Object.assign(g, ref, { playbackEpoch: now });
      for (const member of g?.screens ?? [{ id }])
        Object.assign(assignment(s, member.id), {
          playlistId: ref.playlistId,
          layoutId: ref.layoutId,
        });
    } else if (method !== "GET") unsupported();
    return ok(screen ? monitor(s, screen, now) : g);
  }
  if (g && !screen) {
    if (action === "screens" && method === "POST")
      membership(s, g, find(s.screens, text(body.screenId)), true);
    else if (action === "screens" && method === "DELETE") {
      membership(s, g, find(s.screens, child), false);
      return new Response(null, { status: 204 });
    } else if (!action && method === "PATCH") {
      g.name = name(body.name);
      g.description = text(body.description);
      for (const m of g.screens) find(s.screens, m.id).syncGroupName = g.name;
    } else if (!action && method === "DELETE") {
      if (
        s.schedules.some((r) => r.targets.some((t) => t.id === id)) ||
        active(s, now).some((o) => o.targetId === id)
      )
        inUse();
      for (const m of g.screens) membership(s, g, find(s.screens, m.id), false);
      return remove(s.groups, id);
    } else if (method !== "GET" || action) unsupported();
    return ok(g);
  }
  if (!screen) return unsupported();
  if (method === "PATCH" && !action) {
    const location = body.locationId
      ? find(s.locations, text(body.locationId))
      : undefined;
    Object.assign(screen, {
      name: name(body.name),
      description: text(body.description),
      locationId: location?.id,
      location: location?.name ?? "",
      locationDetails: location,
      roomName: text(body.roomName),
      roomNumber: text(body.roomNumber),
      updatedAt: now,
    });
    if (g)
      Object.assign(find(g.screens, id), {
        name: screen.name,
        location: screen.location,
      });
    return ok(detail(screen));
  }
  if (method === "POST" && ["enable", "disable"].includes(action)) {
    screen.enabled = action === "enable";
    screen.status = screen.enabled ? "online" : "disabled";
    return new Response(null, { status: 204 });
  }
  if (method !== "GET") return unsupported();
  if (!action) return ok(detail(screen));
  if (action === "playback-plan") {
    const at = q.get("at") ?? now;
    const item = selected(s, screen, at);
    return ok({
      screenId: id,
      at,
      evaluatedAt: now,
      basis: "current_configuration",
      current: {
        selected: item,
        candidates: item
          ? [
              {
                source: item.source,
                id: item.selectionId,
                status: "selected",
                name: item.name,
                reason: item.reason,
              },
            ]
          : [],
        synchronization: {
          status: "current",
          manifestVersion: s.version,
          activeManifestVersion: s.version,
        },
        capabilities: { status: "not_applicable", reason: "simulation" },
      },
    } satisfies Schema["PlaybackPlan"]);
  }
  if (action === "reliability")
    return ok({
      foregroundState: screen.enabled ? "foreground" : "background",
      keepScreenOn: screen.enabled,
      safeMode: false,
      recoveryCount: 0,
    });
  if (action === "preview")
    return ok({
      screenId: id,
      status: "unavailable",
      imageAvailable: false,
      updatedAt: now,
    });
  if (
    action === "commands" ||
    action === "snapshots" ||
    action === "player-history"
  )
    return ok({ items: [], total: 0 });
  if (action === "policy") return ok({ ...s.settings, values: {} });
  return unsupported();
}
