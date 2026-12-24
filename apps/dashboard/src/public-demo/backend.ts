import seed from "../../demo/seed.json";
import {
  check,
  fail,
  initial,
  ok,
  uid,
  unsupported,
  type State,
  type Context,
  type Schema,
} from "./model";
import { fleet, selected } from "./fleet";
import { addTemplateFont } from "./fonts";
import { presentations } from "./presentations";
import { schedules } from "./schedules";
import { media, thumbnail } from "./media";

const capabilities = [
  "screen.read",
  "screen.manage",
  "screen.assign",
  "schedule.read",
  "schedule.edit",
  "playlist.read",
  "playlist.edit",
  "playlist.publish",
  "playlist.delete",
  "layout.read",
  "layout.edit",
  "layout.publish",
  "layout.delete",
  "media.read",
  "media.upload",
  "media.edit",
  "media.organize",
  "media.tags.assign",
  "media.delete",
  "media.archive",
  "media.folders.manage",
  "media.tags.manage",
  "media.collections.manage",
  "widget.read",
  "widget.edit",
  "widget.delete",
  "datasource.read",
  "datasource.edit",
];
function route(c: Context) {
  const { s, domain, id, method, action, now } = c;
  if (
    domain === "activity" &&
    method === "GET" &&
    id === "screens" &&
    action &&
    !c.child
  ) {
    const screen = s.screens.find((r) => r.id === action);
    check(screen);
    const recentEvents = s.events
      .filter((e) => e.screenId === action)
      .map((e) => ({
        id: e.id,
        screenId: action,
        screenName: screen.name,
        timestamp: e.at,
        receivedAt: e.at,
        sequence: null,
        eventType: "manifest.activated",
        category: "manifest" as const,
        severity: "info" as const,
        description: e.name,
        result: "success" as const,
        details: {},
      }));
    return ok({
      screenId: action,
      recentEvents,
      recentProofOfPlay: [],
      playbackGaps: 0,
      lastSuccessfulManifestActivation: recentEvents[0]?.timestamp,
    } satisfies Schema["ScreenActivity"]);
  }
  if (method === "GET" && !action) {
    switch (domain + "/" + id) {
      case "auth/status":
        return ok({
          user: s.user,
          authenticated: true,
          setupRequired: false,
          passkeysAvailable: false,
          demoMode: true,
          authMethod: "demo",
          csrfToken: "browser-local",
          capabilities,
        } satisfies Schema["AuthStatus"]);
      case "settings/":
        return ok(s.settings);
      case "me/preferences":
        return ok(s.preferences);
      case "locations/":
        return ok({
          items: s.locations.map((l) => ({
            ...l,
            screenCount: s.screens.filter((r) => r.locationId === l.id).length,
          })),
          total: s.locations.length,
        });
      case "fonts/":
        return ok({ items: s.fonts, total: s.fonts.length });
      case "provider-catalog/":
        return ok(seed.catalog);
      case "content-definitions/":
        return ok(seed.definitions);
      case "package-playlists/":
      case "takeovers/":
      case "plugins/":
        return ok({ items: [], total: 0 });
      case "me/access":
        return ok({
          role: { key: "owner", name: "Owner", builtin: true },
          capabilities,
          content: { libraryMode: "all", tagMode: "all" },
          screens: { mode: "all", locationIds: [], groupIds: [] },
        } satisfies Schema["MyAccess"]);
      case "update-deployments/":
        return ok({ items: [], total: 0 });
    }
  }
  if (domain === "demo" && method === "POST" && id === "reset" && !action) {
    Object.assign(s, initial(new Date(now)));
    return ok({ state: { scenario: seed.scenario } });
  }
  if (
    action === "preview-image" &&
    (domain === "layouts" || domain === "widgets")
  )
    return thumbnail(c);
  if (domain === "playlists" || domain === "layouts") return presentations(c);
  if (["screens", "screen-groups", "presentation-overrides"].includes(domain))
    return fleet(c);
  if (domain === "schedules") return schedules(c);
  if (domain === "fonts" && method === "POST" && id === "google" && !action)
    return addTemplateFont(c);
  if (domain === "fonts" && method === "GET" && action === "faces") {
    const font = s.fonts.find(
      (f) =>
        f.id === id &&
        f.faces.some(
          (face) => face.fileUrl === new URL(c.request.url).pathname,
        ),
    );
    if (font) return fetch("/demo/samples/" + font.family + "-Variable.ttf");
  }
  return media(c);
}
export async function backend(
  s: State,
  request: Request,
  now = new Date().toISOString(),
): Promise<Response> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/v1/")) return unsupported();
  const [domain = "", id = "", action = "", child = "", extra] = url.pathname
    .slice(8)
    .split("/");
  if (extra !== undefined && !(domain === "fonts" && extra === "file"))
    return unsupported();
  const method = request.method;
  let body: Record<string, unknown> = {};
  if (request.headers.get("content-type")?.includes("application/json")) {
    const raw = await request.text();
    if (raw.length > 1024 * 1024) fail(413, "too_large", "Request too large.");
    if (raw) body = JSON.parse(raw) as Record<string, unknown>;
    check(body && typeof body === "object" && !Array.isArray(body));
  }
  const changed =
    !["GET", "HEAD"].includes(method) &&
    [
      "playlists",
      "layouts",
      "screens",
      "screen-groups",
      "schedules",
      "presentation-overrides",
    ].includes(domain) &&
    !["preview", "preflight"].includes(id) &&
    action !== "preview-image";
  const before = changed
    ? s.screens.map((screen) => JSON.stringify(selected(s, screen, now)))
    : [];
  if (changed) s.version++;
  if (!["GET", "HEAD"].includes(method))
    s.overrides = s.overrides.filter(
      (o) => !o.expiresAt || Date.parse(o.expiresAt) > Date.parse(now),
    );
  const result = await route({
    s,
    request,
    method,
    domain,
    id,
    action,
    child,
    q: url.searchParams,
    now,
    body,
  });
  if (changed)
    s.screens.forEach((screen, i) => {
      const current = selected(s, screen, now);
      if (JSON.stringify(current) !== before[i])
        s.events.unshift({
          id: uid(),
          screenId: screen.id,
          name: current?.name ?? "",
          at: now,
        });
      s.events.length = Math.min(s.events.length, 60);
    });
  return result;
}
