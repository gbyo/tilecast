import { EXTERNAL_PLUGIN_FRAME_POLICY } from "@tilecast/package-sdk/player-frame";
import type { MediaGrant } from "./storage/activation";
import { mediaResponse } from "./storage/range";

export interface MediaServiceDependencies {
  /** The live owning Host authorizes this client to read local media. */
  authorized(request: Request): Promise<boolean>;
  /** The grant for this URI, only while its activation and binding are active. */
  grant(uri: string): Promise<MediaGrant | undefined>;
  /** The stored bytes for a granted object. Never hashes the whole object. */
  read(grant: MediaGrant): Promise<Blob | undefined>;
}

const notFound = () =>
  new Response(null, {
    status: 404,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });

/**
 * Serves one activation-bound media request. The object was hashed when it
 * was committed or restored; a request authorized against a current grant
 * reads only the bytes it asks for. Frame grants of either kind never serve
 * media.
 */
export async function serveLocalMedia(
  request: Request,
  dependencies: MediaServiceDependencies,
): Promise<Response> {
  const uri = new URL(request.url).pathname;
  if (!(await dependencies.authorized(request))) return notFound();
  const grant = await dependencies.grant(uri);
  if (!grant || (grant.kind ?? "media") !== "media") return notFound();
  const file = await dependencies.read(grant);
  if (!file) return notFound();
  // Activation replacement and revocation can race with the read.
  const again = await dependencies.grant(uri);
  if (!again || (again.kind ?? "media") !== "media") return notFound();
  return mediaResponse(request, file, grant.mimeType);
}

/**
 * The response policy for served sandbox frames. A service worker never
 * controls a sandboxed (opaque-origin) document, so the frame's own
 * requests would reach the network, not the verified store. The Runtime
 * therefore hands the frame its granted media as bytes, and passive
 * subresources load only from data: and the frame's own blob: URLs. No
 * network source remains for the frame to exfiltrate through.
 */
export function frameResponsePolicy(): string {
  return [
    "sandbox allow-scripts",
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "media-src data: blob:",
    "font-src data: blob:",
    "connect-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/**
 * Serves one activation-bound sandbox frame. Like media, the object was
 * hashed at commit or restore and the grant must still be current after
 * the read; unlike media, the response carries the frame policy and an
 * HTML MIME, media grants never serve this route, and any Range answers
 * 416: a partial frame can never execute, so frames serve whole
 * documents only, on every host.
 *
 * The path names the frame kind and the grant must have the same kind:
 * a Widget frame grant never serves the Plugin route and a Plugin frame
 * grant never serves the Widget route. Plugin frames get the stricter
 * external Plugin policy, which denies every image, media, and font
 * source (docs/external-player-plugins.md).
 */
export async function serveLocalFrame(
  request: Request,
  dependencies: MediaServiceDependencies,
): Promise<Response> {
  const uri = new URL(request.url).pathname;
  const kind = frameRouteKind(uri);
  if (!kind) return notFound();
  if (!(await dependencies.authorized(request))) return notFound();
  const grant = await dependencies.grant(uri);
  if (!grant || grant.kind !== kind) return notFound();
  const file = await dependencies.read(grant);
  if (!file) return notFound();
  // Activation replacement and revocation can race with the read.
  const again = await dependencies.grant(uri);
  if (!again || again.kind !== kind) return notFound();
  const headers = new Headers({
    "Accept-Ranges": "none",
    "Content-Type": "text/html",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy":
      kind === "plugin-frame"
        ? EXTERNAL_PLUGIN_FRAME_POLICY
        : frameResponsePolicy(),
    "X-Frame-Options": "SAMEORIGIN",
  });
  if (request.method !== "GET" && request.method !== "HEAD") {
    headers.set("Allow", "GET, HEAD");
    return new Response(null, { status: 405, headers });
  }
  if (request.method === "GET" && request.headers.get("Range") !== null) {
    headers.set("Content-Range", `bytes */${file.size}`);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }
  headers.set("Content-Length", String(file.size));
  return new Response(request.method === "HEAD" ? null : file, {
    status: 200,
    headers,
  });
}

/** The activation-bound sandbox-frame routes, shared with the worker. */
export const FRAME_ROUTE_PATTERN =
  /^\/player\/(widget|plugin)-frame\/\d+\/[a-f0-9-]{36}$/;

/** The grant kind a frame route serves, or null for any other path. */
export function frameRouteKind(path: string): "frame" | "plugin-frame" | null {
  const match = FRAME_ROUTE_PATTERN.exec(path);
  if (!match) return null;
  return match[1] === "plugin" ? "plugin-frame" : "frame";
}
