import { initial, fail, DemoError, type State } from "./model";

const namespace = "tilecast.public-demo.";
// Studio preferences use getItem/setItem/removeItem. Scope them to this window.
const cleaners: Array<() => void> = [];
export function resetPreferences() {
  for (const clean of cleaners) clean();
}
export function preferences() {
  for (const kind of ["localStorage", "sessionStorage"] as const) {
    try {
      const storage = window[kind];
      cleaners.push(() => {
        for (const key of Object.keys(storage))
          if (key.startsWith(namespace)) storage.removeItem(key);
      });
      Object.defineProperty(window, kind, {
        configurable: true,
        value: {
          getItem: (key: string) => storage.getItem(namespace + key),
          setItem: (key: string, value: string) =>
            storage.setItem(namespace + key, value),
          removeItem: (key: string) => storage.removeItem(namespace + key),
        },
      });
    } catch {
      /* Studio handles blocked preference storage. */
    }
  }
}
const schema =
  "3-" + (typeof __DEMO_VERSION__ === "string" ? __DEMO_VERSION__ : "test");
type Snapshot = { schema: string; serial: string; state: State };
function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(namespace + "installation", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("demo");
    open.onerror = open.onblocked = () =>
      reject(new Error("Storage unavailable"));
    open.onsuccess = () => resolve(open.result);
  });
}
// A stale tab cannot overwrite an intervening change, even after a reset.
function transaction(db: IDBDatabase, next?: Snapshot, previous?: string) {
  return new Promise<Snapshot | undefined>((resolve, reject) => {
    const tx = db.transaction("demo", next ? "readwrite" : "readonly");
    const store = tx.objectStore("demo");
    const read = store.get("snapshot") as IDBRequest<Snapshot | undefined>;
    let conflict = false;
    read.onsuccess = () => {
      if (!next) return;
      if (read.result?.serial !== previous) {
        conflict = true;
        tx.abort();
        return;
      }
      store.put(next, "snapshot");
    };
    tx.oncomplete = () => resolve(next ?? read.result);
    tx.onabort = () =>
      reject(
        conflict
          ? new Error("conflict")
          : (tx.error ?? new Error("Transaction aborted")),
      );
  });
}
type Handler = (s: State, request: Request) => Promise<Response>;
export async function openStore() {
  let db: IDBDatabase | undefined, snapshot: Snapshot | undefined;
  try {
    db = await database();
    snapshot = await transaction(db);
    if (snapshot && snapshot.schema !== schema) {
      snapshot = await transaction(
        db,
        { schema, serial: crypto.randomUUID(), state: initial() },
        snapshot.serial,
      );
    }
  } catch {
    db?.close();
    db = undefined;
    snapshot = undefined;
  }
  document.documentElement.dataset.demoStorage = db ? "browser" : "memory";
  let state = snapshot?.state ?? initial();
  let queue = Promise.resolve();
  async function run(request: Request, handler: Handler) {
    const write = !["GET", "HEAD"].includes(request.method);
    // Files are immutable. Avoid copying every media buffer on each edit.
    const draft = write
      ? {
          ...structuredClone({
            ...state,
            blobs: {},
            uploads: {},
            thumbnails: {},
          }),
          blobs: { ...state.blobs },
          thumbnails: { ...state.thumbnails },
          uploads: Object.fromEntries(
            Object.entries(state.uploads).map(([id, u]) => [
              id,
              { session: { ...u.session }, chunks: [...u.chunks] },
            ]),
          ),
        }
      : state;
    const response = await handler(draft, request);
    if (write && response.ok) {
      const next = { schema, serial: crypto.randomUUID(), state: draft };
      if (new Blob([JSON.stringify(draft)]).size > 6 * 1024 * 1024)
        fail(
          507,
          "demo_quota",
          "Demo storage is full. Reset the demo to continue.",
        );
      if (db) {
        try {
          snapshot = await transaction(db, next, snapshot?.serial);
        } catch (error) {
          if (error instanceof Error && error.message === "conflict")
            fail(
              409,
              "demo_conflict",
              "Another tab changed the demo. Reload this page.",
            );
          fail(
            507,
            "demo_quota",
            "Browser storage is full. Free space or reset the demo.",
          );
        }
      }
      state = draft;
    }
    return response;
  }
  return {
    run(request: Request, handler: Handler) {
      const result = queue
        .then(() => run(request, handler))
        .catch((error) =>
          error instanceof DemoError
            ? error.response()
            : new DemoError(
                400,
                "invalid_request",
                "Invalid demo request.",
              ).response(),
        );
      queue = result.then(() => undefined);
      return result;
    },
  };
}
