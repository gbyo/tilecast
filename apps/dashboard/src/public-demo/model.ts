import type { components } from "@tilecast/api-schema/generated/openapi";
import seed from "../../demo/seed.json";

export type Schema = components["schemas"];
export type Assignment = {
  screenId: string;
  playlistId?: string;
  layoutId?: string;
};
export type State = {
  screens: Schema["Screen"][];
  groups: Schema["ScreenGroup"][];
  assignments: Assignment[];
  locations: Schema["Location"][];
  schedules: Schema["Schedule"][];
  overrides: Schema["PresentationOverride"][];
  playlists: Schema["Playlist"][];
  layouts: Schema["Layout"][];
  published: Schema["Playlist"][];
  publishedLayouts: Schema["Layout"][];
  assets: Schema["Asset"][];
  sources: Schema["DataSource"][];
  fonts: Schema["FontFamily"][];
  tags: Schema["ContentTag"][];
  collections: Schema["ContentCollection"][];
  folders: Schema["ContentFolder"][];
  uploads: Record<
    string,
    { session: Schema["UploadSession"]; chunks: ArrayBuffer[] }
  >;
  blobs: Record<string, ArrayBuffer>;
  thumbnails: Record<string, ArrayBuffer>;
  user: Schema["User"];
  settings: Schema["SettingsDocument"];
  preferences: Schema["SettingsDocument"];
  version: number;
  events: { id: string; screenId: string; name: string; at: string }[];
};
export const uid = () => crypto.randomUUID();
export function initial(now = new Date()): State {
  const delta =
    Date.parse(
      new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(
        now,
      ),
    ) - Date.parse(seed.epoch);
  const data: State = JSON.parse(JSON.stringify(seed), (_, value: unknown) => {
    if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d(T.*Z)?$/.test(value))
      return value;
    return new Date(Date.parse(value) + delta)
      .toISOString()
      .slice(0, value.length);
  }) as State;
  for (const a of data.assets)
    a.thumbnailUrl = "/demo/samples/" + a.sha256 + ".jpg";
  for (const p of data.playlists) {
    for (const item of p.items) {
      const asset = data.assets.find((a) => a.id === item.assetId);
      if (asset?.thumbnailUrl) item.thumbnailUrl = asset.thumbnailUrl;
    }
    p.previewItems = p.items.slice(0, 4).map((i) => ({
      id: i.id,
      name: i.assetName,
      type: i.assetType,
      thumbnailUrl: i.thumbnailUrl,
    }));
  }
  // The exported content is older than saved templates.
  for (const layout of data.layouts) layout.isTemplate ??= false;
  return {
    ...data,
    published: structuredClone(data.playlists),
    publishedLayouts: structuredClone(data.layouts),
    version: 1,
    events: [],
    uploads: {},
    blobs: {},
    thumbnails: {},
    sources: [],
    overrides: [],
  };
}
export class DemoError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
  response() {
    return Response.json(
      { error: { code: this.code, message: this.message } },
      { status: this.status },
    );
  }
}
export function fail(status: number, code: string, message: string): never {
  throw new DemoError(status, code, message);
}
export const unsupported = () =>
  fail(
    501,
    "demo_unsupported",
    "This operation requires an installed Tilecast Server.",
  );
export function check(
  value: unknown,
  message = "Invalid demo request.",
): asserts value {
  if (!value) fail(422, "invalid_request", message);
}
export function found<T>(value: T | undefined): T {
  if (!value) fail(404, "not_found", "This item is unavailable.");
  return value;
}
export function find<T extends { id: string }>(items: T[], id?: string) {
  return found(items.find((item) => item.id === id));
}
export function remove<T extends { id: string }>(items: T[], id: string) {
  items.splice(items.indexOf(find(items, id)), 1);
  return new Response(null, { status: 204 });
}
export function ok(data: unknown, status = 200) {
  return Response.json({ data }, { status });
}
export function page<T extends { name?: string }>(
  rows: T[],
  q: URLSearchParams,
  extra = {},
) {
  const search = q.get("search")?.toLowerCase();
  const items = search
    ? rows.filter((r) => r.name?.toLowerCase().includes(search))
    : rows;
  const page = Number(q.get("page") || 1),
    pageSize = Number(q.get("pageSize") || 100);
  check(
    Number.isSafeInteger(page) &&
      page >= 1 &&
      Number.isSafeInteger(pageSize) &&
      pageSize >= 1 &&
      pageSize <= 500,
  );
  return ok({
    items: items.slice((page - 1) * pageSize, page * pageSize),
    total: items.length,
    page,
    pageSize,
    ...extra,
  });
}
export async function digest(data: BufferSource) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
export type Context = {
  s: State;
  request: Request;
  method: string;
  domain: string;
  id: string;
  action: string;
  child: string;
  q: URLSearchParams;
  now: string;
  body: Record<string, unknown>;
};
export function name(value: unknown) {
  check(
    typeof value === "string" && value.trim() && value.length <= 160,
    "Enter a name.",
  );
  return value.trim();
}
export const text = (value: unknown) =>
  typeof value === "string" ? value : "";
export function inUse() {
  return fail(
    409,
    "in_use",
    "Remove references to this item before deleting it.",
  );
}
