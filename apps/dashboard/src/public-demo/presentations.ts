import { z } from "zod";
import {
  check,
  digest,
  fail,
  find,
  inUse,
  name,
  ok,
  page,
  remove,
  text,
  uid,
  unsupported,
  type Context,
  type Schema,
  type State,
} from "./model";

const transition = z.enum(["none", "fade", "crossfade"]);
const duration = z.number().int().min(1000).max(86400000);
const item = z
  .strictObject({
    assetId: z.string(),
    layoutId: z.string(),
    durationMs: duration,
    fitMode: z.enum(["contain", "cover", "stretch"]),
    transition,
    audioEnabled: z.boolean(),
    volume: z.number().min(0).max(1),
    videoStartOffsetMs: z.number().nonnegative(),
    videoEndOffsetMs: z.number().positive(),
    deliveryPolicy: z.enum(["download", "automatic", "stream"]),
    usePlayerDefaults: z.boolean(),
  })
  .partial();
function editItems(
  p: Schema["Playlist"],
  { s, body, method, child, now }: Context,
) {
  if (method === "PUT" && child === "order") {
    const ids = z.array(z.string()).parse(body.itemIds);
    check(ids.length === p.items.length && new Set(ids).size === ids.length);
    p.items = ids.map((id) => find(p.items, id));
  } else if (method === "PUT" && child === "bulk") {
    const ids = z.array(z.string()).parse(body.itemIds ?? []);
    for (const entry of ids.length
      ? ids.map((id) => find(p.items, id))
      : p.items) {
      if (body.transition !== undefined)
        entry.transition = transition.parse(body.transition);
      else if (entry.assetType === "image")
        entry.durationMs = duration.parse(body.durationMs);
    }
  } else if (method === "DELETE" && child) remove(p.items, child);
  else if ((method === "POST" && !child) || (method === "PATCH" && child)) {
    const input = item.parse(body);
    const old = child ? find(p.items, child) : undefined;
    const layoutId =
      input.layoutId ?? (input.assetId ? undefined : old?.layoutId);
    const asset = layoutId
      ? undefined
      : find(s.assets, input.assetId ?? old?.assetId);
    const ref = asset ?? find(s.publishedLayouts, layoutId);
    const next: Schema["PlaylistItem"] = {
      id: uid(),
      createdAt: now,
      position: p.items.length,
      transition: "none",
      fitMode: "contain",
      volume: 1,
      audioEnabled: true,
      usePlayerDefaults: false,
      deliveryPolicy: "download",
      dynamic: false,
      ...old,
      ...input,
      updatedAt: now,
      layoutId,
      assetId: asset?.id ?? "00000000-0000-0000-0000-000000000000",
      assetName: ref.name,
      assetType: asset?.type ?? "layout",
      assetStatus: "ready",
      assetDurationSeconds: asset?.durationSeconds,
      thumbnailUrl: asset?.thumbnailUrl ?? "",
      widgetProvider: asset?.widget?.provider,
    };
    if (old) p.items[p.items.indexOf(old)] = next;
    else p.items.push(next);
  } else unsupported();
  p.items.forEach((i, index) => (i.position = index));
  p.itemCount = p.items.length;
  p.previewItems = p.items.slice(0, 4).map((i) => ({
    id: i.id,
    name: i.assetName,
    type: i.assetType,
    thumbnailUrl: i.thumbnailUrl,
  }));
}
type Presentation = Schema["Layout"] | Schema["Playlist"];
function references(p: Presentation) {
  if ("items" in p) return p.items.map((i) => i.layoutId ?? i.assetId);
  return [
    p.draft.canvas.backgroundAssetId,
    ...p.draft.placements.flatMap((i) => [i.assetId, i.widgetId, i.playlistId]),
  ];
}
export function referenced(s: State, id: string) {
  return (
    [...s.published, ...s.publishedLayouts, ...s.playlists, ...s.layouts].some(
      (p) => references(p).includes(id),
    ) ||
    [...s.assignments, ...s.groups, ...s.schedules].some(
      (x) => x.playlistId === id || x.layoutId === id,
    ) ||
    s.overrides.some((x) => x.contentId === id)
  );
}
function validate(s: State, p: Presentation, seen = new Set<string>()) {
  check(!seen.has(p.id), "Circular presentation reference.");
  const next = new Set(seen).add(p.id);
  for (const id of references(p)) {
    if (!id || s.assets.some((a) => a.id === id)) continue;
    validate(
      s,
      find<Presentation>([...s.published, ...s.publishedLayouts], id),
      next,
    );
  }
}
function usage(s: State, id: string) {
  const assigned = (r: { playlistId?: string; layoutId?: string }) =>
    r.playlistId === id || r.layoutId === id;
  const summary = ({ name, id }: { name: string; id: string }) => ({
    name,
    id,
  });
  return {
    screens: s.assignments
      .filter(assigned)
      .map((a) => summary(find(s.screens, a.screenId))),
    schedules: s.schedules.filter(assigned).map(summary),
    campaigns: [],
    linkedFrom: s.layouts
      .filter((layout) =>
        layout.draft.placements
          .flatMap(linksOf)
          .some((action) => (action.layoutId ?? action.playlistId) === id),
      )
      .map(summary),
    startPageOf: s.playlists
      .filter((playlist) => playlist.interaction?.startLayoutId === id)
      .map(summary),
  };
}
type LayoutLink = Schema["LayoutWidgetAction"];
/** The actions of a placement that open another page. */
function linksOf({
  interaction,
  widgetInput,
}: State["layouts"][number]["draft"]["placements"][number]): LayoutLink[] {
  return [
    ...(interaction?.on.activate ? [interaction.on.activate] : []),
    ...Object.values(widgetInput?.on ?? {}),
  ].filter((action) => action.layoutId ?? action.playlistId);
}
/** The pages that visitors can reach from a Layout, as the Server lists them. */
function pageMap(s: State, start: string): Schema["LayoutPageMap"] {
  const pages: Schema["LayoutMapPage"][] = [];
  const layouts = new Map(s.layouts.map((layout) => [layout.id, layout]));
  const read = (type: "layout" | "playlist", id: string) => {
    const known = pages.find((page) => page.type === type && page.id === id);
    if (known) return known;
    const rows: Presentation[] = type === "layout" ? s.layouts : s.playlists;
    const row = rows.find((item) => item.id === id);
    const record =
      type === "layout"
        ? s.layouts.find((item) => item.id === id)?.draft.interaction?.record
        : null;
    const page: Schema["LayoutMapPage"] = {
      type,
      id,
      name: row?.name ?? "",
      state: !row
        ? "deleted"
        : !row.publishedRevision
          ? "unpublished"
          : row.hasUnpublishedChanges
            ? "changed"
            : "published",
      openedFrom: [],
      ...(record ? { recordDataSourceId: record.dataSourceId } : {}),
    };
    pages.push(page);
    return page;
  };
  read("layout", start);
  // The list grows while the loop follows the links.
  for (const page of pages) {
    if (page.type !== "layout") continue;
    const layout = layouts.get(page.id);
    for (const placement of layout?.draft.placements ?? []) {
      if (!placement.visible) continue;
      for (const { action, layoutId, playlistId } of linksOf(placement)) {
        read(
          layoutId ? "layout" : "playlist",
          (layoutId ?? playlistId)!,
        ).openedFrom.push({
          layoutId: page.id,
          label: (placement.interaction ?? placement.widgetInput)!.label,
          action:
            action as Schema["LayoutMapPage"]["openedFrom"][number]["action"],
        });
      }
    }
  }
  return { pages, exceeded: false };
}
export async function presentations(c: Context) {
  const { s, domain, id, method, action, body, now, q } = c;
  const playlist = domain === "playlists";
  const rows: Presentation[] = playlist ? s.playlists : s.layouts;
  const published: Presentation[] = playlist ? s.published : s.publishedLayouts;
  if (!id && method === "GET") {
    if (playlist) return page(s.playlists, q);
    const templates = q.get("templates") === "true";
    return page(
      s.layouts
        .filter((l) => Boolean(l.isTemplate) === templates)
        .map((l) => ({
          id: l.id,
          isTemplate: Boolean(l.isTemplate),
          name: l.name,
          description: l.description,
          orientation: l.orientation,
          canvasWidth: l.canvasWidth,
          canvasHeight: l.canvasHeight,
          draftRevision: l.draftRevision,
          publishedRevision: l.publishedRevision,
          publishedRevisionId: l.publishedRevisionId,
          publishedAt: l.publishedAt,
          hasUnpublishedChanges: l.hasUnpublishedChanges,
          previewImageUrl: l.previewImageUrl,
          createdAt: l.createdAt,
          updatedAt: l.updatedAt,
        })),
      q,
    );
  }
  if ((!id || action === "duplicate") && method === "POST") {
    const from = id ? structuredClone(find(rows, id)) : undefined;
    const meta = {
      id: uid(),
      name: !from
        ? name(body.name)
        : body.name
          ? name(body.name)
          : from.name + " (copy)",
      description: from?.description ?? text(body.description),
      draftRevision: 1,
      hasUnpublishedChanges: true,
      updatedAt: now,
      createdAt: now,
      usage: {
        screens: [],
        schedules: [],
        campaigns: [],
        linkedFrom: [],
        startPageOf: [],
      },
    };
    if (playlist) {
      if (body.sourceType && body.sourceType !== "static") unsupported();
      const items =
        from && "items" in from
          ? from.items.map((i) => ({ ...i, id: uid() }))
          : [];
      s.playlists.unshift({
        ...meta,
        revision: 0,
        items,
        itemCount: items.length,
        warnings: [],
        layoutUsage: [],
        dataSourceIds: [],
        sourceType: "static",
      });
    } else {
      const copy = from && "draft" in from ? from : undefined;
      const dim = z.number().int().min(1).max(8192);
      const canvas = copy?.draft.canvas ?? {
        width: dim.parse(body.canvasWidth),
        height: dim.parse(body.canvasHeight),
        orientation: z
          .enum(["landscape", "portrait", "custom"])
          .parse(body.orientation),
        backgroundColor: "#111827",
        safeAreaPercent: 5,
      };
      s.layouts.unshift({
        ...meta,
        isTemplate: from
          ? typeof body.template === "boolean"
            ? body.template
            : Boolean(copy?.isTemplate)
          : false,
        orientation: canvas.orientation,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        draft: copy?.draft ?? { schemaVersion: 2, canvas, placements: [] },
        dependencies: copy?.dependencies ?? [],
      });
    }
    return ok(rows[0], 201);
  }
  const p = find(rows, id);
  if (method === "GET" && !action) {
    const current = q.get("view") === "published" ? find(published, id) : p;
    return ok({ ...current, usage: usage(s, id) });
  }
  if (method === "GET" && action === "pages" && !playlist)
    return ok(pageMap(s, id));
  if (method === "GET" && action === "revisions") {
    const live = published.find((r) => r.id === id);
    const items = live
      ? [
          "items" in live
            ? {
                name: live.name,
                revision: live.revision,
                itemCount: live.itemCount,
                sourceType: "static",
                createdAt: live.updatedAt,
                isCurrent: true,
                restorable: false,
                missingReferences: 0,
              }
            : {
                id: live.publishedRevisionId,
                layoutId: id,
                revision: live.publishedRevision,
                document: live.draft,
                documentSha256: await digest(
                  new TextEncoder().encode(JSON.stringify(live.draft)),
                ),
                publishedByName: s.user.name,
                publishedAt: live.publishedAt,
              },
        ]
      : [];
    return playlist ? ok({ items, kept: 1 }) : page(items, q);
  }
  if (method === "PUT" && action === "interaction" && "items" in p) {
    const start = z.string().nullable().parse(body.startLayoutId);
    if (start) {
      const target = find(s.layouts, start);
      p.interaction = {
        startLayoutId: start,
        startLayoutName: target.name,
        published: Boolean(target.publishedRevision),
      };
    } else delete p.interaction;
    p.draftRevision = (p.draftRevision ?? 0) + 1;
    p.hasUnpublishedChanges = true;
    p.updatedAt = now;
    return ok({ ...p, usage: usage(s, id) });
  }
  if (method === "DELETE" && !action) {
    if (referenced(s, id)) inUse();
    if (published.some((r) => r.id === id)) remove(published, id);
    delete s.thumbnails[id];
    return remove(rows, id);
  }
  if (
    (action === "draft" || action === "publish") &&
    body.expectedDraftRevision !== p.draftRevision
  )
    fail(409, "revision_conflict", "Reload the latest draft.");
  if (action === "publish" && method === "POST") {
    if ("isTemplate" in p && p.isTemplate)
      fail(409, "layout_is_template", "A template cannot be published.");
    check(
      "items" in p
        ? p.items.length
        : p.draft.placements.length || p.draft.canvas.backgroundAssetId,
      "Add content before publishing.",
    );
    validate(s, p);
    p.hasUnpublishedChanges = false;
    p.publishedRevision = (p.publishedRevision ?? 0) + 1;
    if ("items" in p) p.revision = p.publishedRevision;
    else {
      p.publishedRevisionId = uid();
      p.publishedAt = now;
    }
    if (published.some((r) => r.id === id)) remove(published, id);
    published.push(structuredClone(p));
    const affected = usage(s, id).screens;
    return ok(
      {
        published: { ID: id, Revision: p.publishedRevision },
        submission: {
          id: uid(),
          contentType: playlist ? "playlist" : "layout",
          contentId: id,
          contentName: p.name,
          workingRevision: p.draftRevision!,
          snapshot: { ...p },
          snapshotSha256: await digest(
            new TextEncoder().encode(JSON.stringify(p)),
          ),
          submittedAt: now,
          publishedAt: now,
          status: "published",
          reviewRequired: false,
          allowSelfApproval: true,
          newerWorkingDraft: false,
          affectedScreenCount: affected.length,
          affectedLocationCount: new Set(
            affected
              .map((r) => find(s.screens, r.id).locationId)
              .filter(Boolean),
          ).size,
        },
      } satisfies Schema["ContentSubmissionPublication"],
      201,
    );
  }
  if (!action && method === "PATCH") {
    p.name = name(body.name);
    p.description = text(body.description);
  } else if (action === "items" && "items" in p) editItems(p, c);
  else if (action === "draft" && method === "PUT" && "draft" in p) {
    const doc = body.document as Schema["LayoutDocument"];
    check(
      doc?.schemaVersion === 2 &&
        doc.canvas?.width > 0 &&
        doc.canvas.height > 0 &&
        doc.canvas.width <= 8192 &&
        doc.canvas.height <= 8192 &&
        Array.isArray(doc.placements) &&
        doc.placements.length <= 200,
    );
    check(
      doc.placements.every(
        (r) =>
          ["primitive", "asset", "widget", "playlistZone"].includes(r.type) &&
          r.width > 0 &&
          r.height > 0,
      ),
    );
    delete s.thumbnails[id];
    p.previewImageUrl = undefined;
    p.draft = doc;
    p.canvasWidth = doc.canvas.width;
    p.canvasHeight = doc.canvas.height;
    p.orientation = doc.canvas.orientation;
    validate(s, p);
    p.dependencies = Array.from(new Set(references(p)))
      .filter((id): id is string => !!id)
      .map((id) => ({
        id,
        type: s.playlists.some((x) => x.id === id)
          ? "playlist"
          : find(s.assets, id).widget
            ? "widget"
            : "asset",
      }));
  } else unsupported();
  p.draftRevision = (p.draftRevision ?? 0) + 1;
  p.hasUnpublishedChanges = true;
  p.updatedAt = now;
  return ok(p, method === "POST" ? 201 : 200);
}
