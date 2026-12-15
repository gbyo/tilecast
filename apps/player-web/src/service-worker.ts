/// <reference lib="webworker" />
import { openDatabase } from "./storage/database";
import { activeGrant } from "./storage/activation";
import { OPFSFiles } from "./storage/opfs";
import { IndexedObjects } from "./storage/index";
import { VerifiedStore } from "./storage/verified-store";
import {
  FRAME_ROUTE_PATTERN,
  serveLocalFrame,
  serveLocalMedia,
} from "./media-service";
import { slotShell } from "./slot-shell";
import { RemoteWebContainers } from "./remote-web/containers";
import { REMOTE_WEB_ROUTE_PATTERN } from "./remote-web/plan";

declare const __SHELL_VERSION__: string;
declare const __SHELL_FILES__: string[];
const worker = globalThis as unknown as ServiceWorkerGlobalScope;
const CACHE = `tilecast-player-shell:${__SHELL_VERSION__}`;
const files = new Set(__SHELL_FILES__);
const authorizations = new Map<
  string,
  { clientId: string; resolve(value: boolean): void }
>();
const remoteWeb = new RemoteWebContainers(() => Date.now());

worker.addEventListener("install", (event) => {
  // Updates wait while the old Host plays. No unconditional skipWaiting.
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll([...files])));
});
worker.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith("tilecast-player-shell:") && name !== CACHE)
          await caches.delete(name);
      }
      await worker.clients.claim();
    })(),
  );
});
worker.addEventListener("message", (event) => {
  const message = event.data as {
    type?: string;
    requestId?: string;
    allowed?: boolean;
  };
  // The Host asks for a waiting update only while its screen rests, and
  // reloads when the new worker takes over.
  if (message?.type === "skip-waiting") void worker.skipWaiting();
  // The page asks which shell it runs under, for diagnostics. The answer is
  // this worker's own build identifier and nothing else.
  if (message?.type === "version" && event.ports[0]) {
    event.ports[0].postMessage({ shell: __SHELL_VERSION__ });
  }
  if (message?.type === "remote-web-register" && event.ports[0]) {
    const port = event.ports[0];
    port.postMessage({
      ok: isPlayerWindow(event.source) && remoteWeb.register(event.data),
    });
  }
  if (message?.type === "media-authorization" && message.requestId) {
    const pending = authorizations.get(message.requestId);
    if (
      pending &&
      event.source &&
      "id" in event.source &&
      event.source.id === pending.clientId
    )
      pending.resolve(message.allowed === true);
  }
});

/** The Player page itself: a window of this origin outside the frame routes. */
function isPlayerWindow(source: ExtendableMessageEvent["source"]): boolean {
  if (!source || !("type" in source) || source.type !== "window") return false;
  const url = new URL(source.url);
  return (
    url.origin === worker.location.origin &&
    /^\/player(?:\/|$)/.test(url.pathname) &&
    !FRAME_ROUTE_PATTERN.test(url.pathname) &&
    !REMOTE_WEB_ROUTE_PATTERN.test(url.pathname)
  );
}

async function authorized(
  event: FetchEvent,
  database: IDBDatabase,
): Promise<boolean> {
  // A subframe navigation names no client: the navigating frame does
  // not exist yet. Sandbox frames navigate bare so the worker sees
  // them (an attributed navigation would bypass it), and the grant's
  // unguessable capability plus its active-trusted state authorize
  // the navigation; the serve call below still checks the grant.
  if (
    event.request.mode === "navigate" &&
    event.request.destination === "iframe"
  ) {
    return true;
  }
  if (!event.clientId) return false;
  const client = await worker.clients.get(event.clientId);
  if (!client) return false;
  const url = new URL(client.url);
  if (
    url.origin !== worker.location.origin ||
    !/^\/player(?:\/|$)/.test(url.pathname)
  )
    return false;
  // An untrusted sandbox frame never authorizes a read: asking it would
  // hand the decision to the frame. Frames receive their granted media as
  // bytes from the Runtime (externalFrameMedia), so nothing on this route
  // reads through the worker.
  if (FRAME_ROUTE_PATTERN.test(url.pathname)) return false;
  const requestId = crypto.randomUUID();
  return new Promise((resolve) => {
    const finish = (allowed: boolean) => {
      clearTimeout(timer);
      authorizations.delete(requestId);
      resolve(allowed);
    };
    const timer = setTimeout(() => finish(false), 5000);
    authorizations.set(requestId, {
      clientId: event.clientId,
      resolve: finish,
    });
    client.postMessage({
      type: "authorize-media",
      requestId,
      uri: new URL(event.request.url).pathname,
    });
  });
}

async function localMedia(event: FetchEvent): Promise<Response> {
  const database = await openDatabase();
  try {
    const files = await OPFSFiles.open(worker.navigator.storage);
    const store = new VerifiedStore(
      new IndexedObjects(database),
      files,
      Number.MAX_SAFE_INTEGER,
    );
    return await serveLocalMedia(event.request, {
      authorized: () => authorized(event, database),
      grant: (uri) => activeGrant(database, uri),
      // The page hashed this object when it committed or restored the
      // activation. A range request checks metadata and size, never the bytes.
      // Pinned objects are never evicted, so a read needs no CAS lock and
      // is not delayed behind a download in progress.
      read: (grant) => store.trusted(grant),
    });
  } finally {
    database.close();
  }
}

async function localFrame(event: FetchEvent): Promise<Response> {
  const database = await openDatabase();
  try {
    const files = await OPFSFiles.open(worker.navigator.storage);
    const store = new VerifiedStore(
      new IndexedObjects(database),
      files,
      Number.MAX_SAFE_INTEGER,
    );
    return await serveLocalFrame(event.request, {
      authorized: () => authorized(event, database),
      grant: (uri) => activeGrant(database, uri),
      read: (grant) => store.trusted(grant),
    });
  } finally {
    database.close();
  }
}

worker.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== worker.location.origin) return;
  if (/^\/player\/media\/\d+\/[a-f0-9-]{36}$/.test(url.pathname)) {
    event.respondWith(
      localMedia(event).catch(() => new Response(null, { status: 503 })),
    );
    return;
  }
  if (FRAME_ROUTE_PATTERN.test(url.pathname)) {
    event.respondWith(
      localFrame(event).catch(() => new Response(null, { status: 503 })),
    );
    return;
  }
  if (REMOTE_WEB_ROUTE_PATTERN.test(url.pathname)) {
    // A container exists once, for the frame navigation the Runtime makes.
    // Anything else, including a guessed or reused token, finds nothing.
    const response =
      event.request.mode === "navigate" &&
      event.request.destination === "iframe" &&
      !url.search
        ? remoteWeb.take(url.pathname)
        : null;
    event.respondWith(
      response ??
        new Response(null, {
          status: 404,
          headers: { "Content-Security-Policy": "default-src 'none'" },
        }),
    );
    return;
  }
  if (event.request.method !== "GET") return;
  if (files.has(url.pathname) && !url.search) {
    event.respondWith(
      caches
        .open(CACHE)
        .then(
          async (cache) =>
            (await cache.match(url.pathname)) ?? fetch(event.request),
        ),
    );
    return;
  }
  if (
    event.request.mode === "navigate" &&
    /^\/player(?:\/[a-f0-9-]{36})?\/?$/.test(url.pathname)
  ) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const shell = await cache.match("/player/");
        if (!shell) return fetch(event.request);
        // The cached shell links the generic install manifest. A managed slot
        // reopens offline with its own, so installing it keeps that identity.
        const slot = /^\/player\/([a-f0-9-]{36})\/?$/.exec(url.pathname)?.[1];
        return slot ? slotShell(shell, slot) : shell;
      }),
    );
  }
  // All API, Studio and unrelated requests use the normal network boundary.
});
