import { z } from "zod";
import seed from "../../demo/seed.json";
import {
  check,
  digest,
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
  type Context,
  type Schema,
  type State,
} from "./model";
import { referenced } from "./presentations";
const maxFile = 32 * 1024 * 1024;
const maxTotal = 96 * 1024 * 1024;
const allowed = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "video/mp4",
  "video/webm",
];
const reject = () =>
  fail(
    415,
    "unsupported_media",
    "Use a browser-playable PNG, JPEG, WebP, MP4 or WebM file.",
  );

async function metadata(blob: Blob) {
  const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const magic = String.fromCharCode(...bytes);
  const type = magic.startsWith("\x89PNG\r\n\x1a\n")
    ? "image/png"
    : magic.startsWith("\xff\xd8\xff")
      ? "image/jpeg"
      : magic.startsWith("RIFF") && magic.slice(8, 12) === "WEBP"
        ? "image/webp"
        : magic.slice(4, 8) === "ftyp"
          ? "video/mp4"
          : magic.startsWith("\x1a\x45\xdf\xa3")
            ? "video/webm"
            : "";
  if (!type || type !== blob.type) return reject();
  const url = URL.createObjectURL(blob);
  try {
    if (type.startsWith("image")) {
      const image = new Image();
      image.src = url;
      await image.decode();
      return { width: image.naturalWidth, height: image.naturalHeight };
    }
    const video = document.createElement("video");
    video.preload = "metadata";
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(reject, 8000);
      video.onloadedmetadata = () => {
        clearTimeout(timeout);
        resolve();
      };
      video.onerror = () => {
        clearTimeout(timeout);
        reject(new Error("Unsupported video"));
      };
      video.src = url;
    });
    if (!video.videoWidth || !Number.isFinite(video.duration)) return reject();
    return {
      width: video.videoWidth,
      height: video.videoHeight,
      durationSeconds: video.duration,
    };
  } catch {
    return reject();
  } finally {
    URL.revokeObjectURL(url);
  }
}
export async function thumbnail({
  s,
  id,
  domain,
  method,
  q,
  request,
}: Context) {
  const layout = domain === "layouts" ? find(s.layouts, id) : undefined;
  const widget = layout ? undefined : find(s.assets, id);
  if (widget) check(widget.type === "widget");
  if (method === "GET")
    return new Response(found(s.thumbnails[id]), {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  if (method !== "PUT") return unsupported();
  if (
    (layout && Number(q.get("draftRevision")) !== layout.draftRevision) ||
    (widget &&
      q.has("renderedUpdatedAt") &&
      q.get("renderedUpdatedAt") !== widget.updatedAt)
  )
    fail(409, "stale_preview", "The content changed.");
  const blob = await request.blob();
  check(blob.type === "image/jpeg" && blob.size <= 512 * 1024);
  await metadata(blob);
  s.thumbnails[id] = await blob.arrayBuffer();
  if (
    Object.values(s.thumbnails).reduce((n, b) => n + b.byteLength, 0) >
    4 * 1024 * 1024
  )
    fail(507, "demo_quota", "The thumbnail limit was reached.");
  const path = new URL(request.url).pathname;
  if (layout) layout.previewImageUrl = path;
  if (widget) widget.thumbnailUrl = path;
  return new Response(null, { status: 204 });
}
function records(provider: string, configuration: unknown) {
  const definition = seed.definitions.dataSources.find(
    (d) => d.id === provider,
  );
  if (!definition) return unsupported();
  const fields = definition.outputSchema.fields.map(({ key, label, type }) => ({
    key,
    label,
    type,
  }));
  const input = z
    .object({ records: z.array(z.record(z.string(), z.unknown())).max(100) })
    .parse(configuration);
  return {
    fields,
    records: input.records.map((row, index) => ({
      id: String(index + 1),
      values: Object.fromEntries(
        fields.map(({ key }) => [key, text(row[key])]),
      ),
    })),
    usingCachedData: false,
    unavailable: false,
  } satisfies Schema["TypedRecordData"];
}
function asset(
  now: string,
  kind: Schema["Asset"]["type"],
  input: Record<string, unknown>,
): Schema["Asset"] {
  const id = uid();
  return {
    id,
    name: name(input.name),
    description: text(input.description),
    createdAt: now,
    updatedAt: now,
    type: kind,
    processingStatus: "ready",
    processingProgress: 1,
    declaredMimeType: "",
    detectedMimeType: "",
    sha256: "",
    originalSize: 0,
    originalFilename: "",
    metadata: {},
    variants: [],
    tags: [],
    collectionIds: [],
    playlistUsage: 0,
    layoutUsage: [],
    folderId: text(input.folderId) || undefined,
    thumbnailUrl:
      kind === "image" ? "/api/v1/assets/" + id + "/thumbnail" : undefined,
  };
}
async function uploads({ s, id, method, body, action, request, now }: Context) {
  for (const [key, value] of Object.entries(s.uploads))
    if (value.session.expiresAt <= now) delete s.uploads[key];
  if (!id && method === "POST") {
    const { sizeBytes, mimeType, filename, folderId } =
      body as Schema["UploadSession"];
    if (!allowed.includes(mimeType)) return reject();
    check(Number.isSafeInteger(sizeBytes) && sizeBytes > 0 && filename);
    if (sizeBytes > maxFile)
      fail(413, "file_too_large", "The demo limit is 32 MiB per file.");
    if (
      Object.values(s.blobs).reduce((n, b) => n + b.byteLength, 0) +
        Object.values(s.uploads).reduce((n, u) => n + u.session.sizeBytes, 0) +
        sizeBytes >
      maxTotal
    )
      fail(
        507,
        "demo_quota",
        "The demo limit is 96 MiB. Delete uploads or reset.",
      );
    if (folderId) find(s.folders, folderId);
    const key = uid();
    const session: Schema["UploadSession"] = {
      id: key,
      sizeBytes,
      mimeType,
      filename,
      folderId: folderId || undefined,
      offset: 0,
      status: "uploading",
      expiresAt: new Date(Date.parse(now) + 3600000).toISOString(),
      maximumSizeBytes: maxFile,
      uploadEndpoint: "/api/v1/uploads/" + key,
    };
    s.uploads[key] = { session, chunks: [] };
    return ok(session, 201);
  }
  const upload = found(
    Object.hasOwn(s.uploads, id) ? s.uploads[id] : undefined,
  );
  const { session } = upload;
  if (!action && (method === "PATCH" || method === "HEAD")) {
    if (method === "PATCH") {
      if (request.headers.get("Upload-Offset") !== String(session.offset))
        fail(409, "offset_mismatch", "Resume at the saved offset.");
      const chunk = await request.arrayBuffer();
      check(
        chunk.byteLength > 0 &&
          chunk.byteLength + session.offset <= session.sizeBytes,
      );
      upload.chunks.push(chunk);
      session.offset += chunk.byteLength;
    }
    return new Response(null, {
      status: 204,
      headers: {
        "Upload-Offset": String(session.offset),
        "Upload-Length": String(session.sizeBytes),
        "Upload-Status": session.status,
        "Upload-Expires": session.expiresAt,
      },
    });
  }
  if (!action && method === "DELETE") {
    delete s.uploads[id];
    return new Response(null, { status: 204 });
  }
  if (action === "complete" && method === "POST") {
    if (session.sizeBytes !== session.offset)
      fail(409, "upload_incomplete", "Finish uploading the file.");
    const file = new Blob(upload.chunks, { type: session.mimeType });
    const details = await metadata(file);
    const bytes = await file.arrayBuffer();
    const a = asset(
      now,
      session.mimeType.startsWith("image") ? "image" : "video",
      { name: session.filename, folderId: session.folderId },
    );
    Object.assign(a, details, {
      originalFilename: session.filename,
      originalSize: session.sizeBytes,
      sha256: await digest(bytes),
      declaredMimeType: session.mimeType,
      detectedMimeType: session.mimeType,
    });
    s.assets.unshift(a);
    s.blobs[a.id] = bytes;
    delete s.uploads[id];
    return ok(a);
  }
  return unsupported();
}
async function preview(s: State, id: string, request: Request) {
  const sample = seed.assets.find((a) => a.id === id);
  if (sample) return fetch("/demo/samples/" + sample.sha256 + ".jpg");
  const bytes = found(Object.hasOwn(s.blobs, id) ? s.blobs[id] : undefined);
  const type = find(s.assets, id).detectedMimeType;
  if (!allowed.includes(type)) return reject();
  const blob = new Blob([bytes], { type });
  const headers = new Headers({
    "Content-Type": blob.type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
  });
  const range = request.headers.get("Range");
  if (!range) return new Response(blob, { headers });
  const match = /^bytes=(\d+)-(\d*)$/.exec(range);
  const start = Number(match?.[1]),
    end = Math.min(Number(match?.[2] || blob.size - 1), blob.size - 1);
  if (!match || start > end) return new Response(null, { status: 416 });
  headers.set("Content-Range", "bytes " + start + "-" + end + "/" + blob.size);
  return new Response(blob.slice(start, end + 1), { status: 206, headers });
}
function organize({ s, domain, id, method, body, now }: Context) {
  const rows =
    domain === "content-tags"
      ? s.tags
      : domain === "content-collections"
        ? s.collections
        : s.folders;
  const list: { id: string; name: string }[] = rows;
  const uses = (a: Schema["Asset"], key: string) =>
    rows === s.tags
      ? a.tags.some((t) => t.id === key)
      : rows === s.collections
        ? a.collectionIds.includes(key)
        : a.folderId === key;
  if (method === "GET" && !id)
    return ok(
      rows.map((r) => ({
        ...r,
        assetCount: s.assets.filter((a) => uses(a, r.id)).length,
      })),
    );
  if (method === "DELETE" && id) {
    if (
      s.assets.some((a) => uses(a, id)) ||
      s.folders.some((f) => f.parentId === id)
    )
      inUse();
    return remove(list, id);
  }
  if ((!id && method === "POST") || (id && method === "PATCH")) {
    const row = id ? find(list, id) : { id: uid(), name: "", assetCount: 0 };
    row.name = name(body.name);
    if (rows === s.tags) {
      const color = text(body.color) || "#64748B";
      check(/^#[a-f0-9]{6}$/i.test(color));
      Object.assign(row, { color, assignable: true });
    } else {
      if (rows === s.folders) {
        const parentId = text(body.parentId) || undefined;
        for (
          let ancestor = parentId;
          ancestor;
          ancestor = find(s.folders, ancestor).parentId
        )
          check(ancestor !== id, "A folder cannot contain itself.");
        Object.assign(row, { parentId });
      }
      Object.assign(row, {
        updatedAt: now,
        description: text(body.description),
        ...(!id && { createdAt: now }),
      });
    }
    if (!id) list.push(row);
    if (rows === s.tags)
      for (const a of s.assets)
        a.tags = a.tags.map((t) => (t.id === id ? find(s.tags, id) : t));
    return ok(row, id ? 200 : 201);
  }
  return unsupported();
}
const ids = z.array(z.string()).max(250).default([]);
export async function media(c: Context) {
  const { s, domain, id, method, action, body, request, q, now } = c;
  if (domain === "uploads") return uploads(c);
  if (
    ["content-tags", "content-folders", "content-collections"].includes(
      domain,
    ) &&
    !action
  )
    return organize(c);
  if (domain === "data-sources" && action === "preview") {
    if (method === "POST") return ok(records(id, body.configuration));
    if (method === "GET") {
      const r = find(s.sources, id);
      return ok(records(r.provider, r.configuration));
    }
    return unsupported();
  }
  if (domain === "data-sources" && !action) {
    if (method === "GET") {
      const rows = s.sources
        .filter((r) => !q.get("provider") || r.provider === q.get("provider"))
        .map((r) => {
          const data = records(r.provider, r.configuration);
          const count = data.records.length;
          return {
            ...r,
            status: "ready",
            cachedRecordCount: count,
            diagnostics: {
              dataSourceId: r.id,
              parseStatus: "ok",
              availableEventCount: 0,
              availableItemCount: count,
              usingCachedData: false,
            },
            fields: data.fields,
            datasets: [],
            widgetUsage: [],
            bindingUsage: [],
          };
        });
      if (id) return ok(find(rows, id));
      return page(
        rows.map(
          ({
            id,
            provider,
            name,
            description,
            configVersion,
            configuration,
            createdAt,
            updatedAt,
            status,
            cachedRecordCount,
          }) => ({
            id,
            provider,
            name,
            description,
            configVersion,
            configuration,
            createdAt,
            updatedAt,
            status,
            cachedRecordCount,
          }),
        ),
        q,
      );
    }
    if (method === "DELETE") {
      if (
        [...s.layouts, ...s.publishedLayouts].some((l) =>
          l.draft.placements.some(
            (p) => p.primitive?.binding?.dataSourceId === id,
          ),
        )
      )
        inUse();
      return remove(s.sources, id);
    }
    if ((id && method === "PATCH") || (!id && method === "POST")) {
      if (!seed.definitions.dataSources.some((d) => d.id === body.provider))
        return unsupported();
      const source = {
        id: id || uid(),
        name: name(body.name),
        description: text(body.description),
        configuration: z
          .record(z.string(), z.unknown())
          .parse(body.configuration),
        provider: text(body.provider),
        configVersion: 1,
        createdAt: now,
        updatedAt: now,
      };
      records(source.provider, source.configuration);
      if (id) Object.assign(find(s.sources, id), source);
      else s.sources.push(source);
      return ok(source, id ? 200 : 201);
    }
  }
  if (
    domain === "widgets" &&
    !action &&
    ((!id && method === "POST") || (id && method === "PATCH"))
  ) {
    if (body.provider !== "clock" && body.provider !== "text")
      return unsupported();
    const a = id ? find(s.assets, id) : asset(now, "widget", body);
    check(a.type === "widget");
    a.name = name(body.name);
    a.description = text(body.description);
    a.updatedAt = now;
    delete s.thumbnails[a.id];
    a.thumbnailUrl = undefined;
    a.widget = {
      provider: body.provider,
      configuration: z
        .record(z.string(), z.unknown())
        .parse(body.configuration),
      configVersion: 1,
    };
    if (!id) s.assets.unshift(a);
    return ok(a, id ? 200 : 201);
  }
  if (domain !== "assets") return unsupported();
  if (!id && method === "GET") {
    const rows = s.assets.filter(
      (a) =>
        Boolean(a.archivedAt) === (q.get("archived") === "true") &&
        (!q.get("type") ||
          (q.get("type") === "media"
            ? a.type !== "widget"
            : a.type === q.get("type"))) &&
        (!q.get("status") || a.processingStatus === q.get("status")) &&
        (!q.get("provider") || a.widget?.provider === q.get("provider")) &&
        (!q.get("tagId") || a.tags.some((t) => t.id === q.get("tagId"))) &&
        (!q.get("collectionId") ||
          a.collectionIds.includes(q.get("collectionId")!)) &&
        (!q.get("folderId") || a.folderId === q.get("folderId")),
    );
    if (q.get("sort") === "name")
      rows.sort((a, b) => a.name.localeCompare(b.name));
    if (q.get("sort") === "oldest") rows.reverse();
    return page(rows, q);
  }
  if (
    method === "POST" &&
    ["bulk-organize", "archive", "restore"].includes(id)
  ) {
    const targets = ids.parse(body.assetIds).map((key) => find(s.assets, key));
    check(targets.length);
    for (const a of targets) {
      if (id !== "bulk-organize") {
        a.archivedAt = id === "archive" ? now : undefined;
        continue;
      }
      if (body.setFolder)
        a.folderId = body.folderId
          ? find(s.folders, text(body.folderId)).id
          : undefined;
      const tags = new Set(a.tags.map((t) => t.id)),
        collections = new Set(a.collectionIds);
      for (const key of ids.parse(body.addTagIds)) tags.add(key);
      for (const key of ids.parse(body.removeTagIds)) tags.delete(key);
      for (const key of ids.parse(body.addCollectionIds))
        collections.add(find(s.collections, key).id);
      for (const key of ids.parse(body.removeCollectionIds))
        collections.delete(key);
      a.tags = [...tags].map((key) => find(s.tags, key));
      a.collectionIds = [...collections];
    }
    return ok({ updated: targets.length });
  }
  const a = find(s.assets, id);
  if (method === "GET" && ["preview", "thumbnail"].includes(action))
    return preview(s, id, request);
  if (action) return unsupported();
  if (method === "GET") return ok(a);
  if (method === "PATCH") {
    if (body.name !== undefined) a.name = name(body.name);
    if (body.description !== undefined) a.description = text(body.description);
    if (body.availabilitySet) {
      a.availableFrom = text(body.availableFrom) || undefined;
      a.expiresAt = text(body.expiresAt) || undefined;
    }
    for (const p of s.playlists)
      for (const i of p.items) if (i.assetId === id) i.assetName = a.name;
    a.updatedAt = now;
    return ok(a);
  }
  if (method === "DELETE") {
    if (referenced(s, id)) inUse();
    delete s.thumbnails[id];
    delete s.blobs[id];
    return remove(s.assets, id);
  }
  return unsupported();
}
