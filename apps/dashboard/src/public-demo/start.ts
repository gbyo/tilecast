import { backend } from "./backend";
import { fontCdn } from "./fonts";
import { openStore, preferences } from "./storage";

async function start() {
  if (
    window.top !== window ||
    location.pathname !== "/demo/" ||
    !navigator.serviceWorker
  )
    throw Error();
  const { http, passthrough } = await import("msw");
  const { setupWorker } = await import("msw/browser");
  const scope = "/demo/";
  const url = scope + "mockServiceWorker.js";
  preferences();
  const store = await openStore();
  const worker = setupWorker(
    http.all(/.*/, ({ request }) => {
      const target = new URL(request.url);
      if (target.origin === location.origin) {
        if (target.pathname.startsWith("/api/"))
          return store.run(request, backend);
        if (request.method === "GET" && target.pathname.startsWith(scope))
          return passthrough();
      }
      // Template fonts come straight from the mirror.
      if (
        request.method === "GET" &&
        request.url.startsWith(fontCdn) &&
        !target.search
      )
        return passthrough();
      return Response.error();
    }),
  );
  const registration = await worker.start({
    quiet: true,
    serviceWorker: { url, options: { scope, updateViaCache: "none" } },
    onUnhandledFrame: "error",
  });
  if (
    registration?.scope !== location.origin + scope ||
    navigator.serviceWorker.controller?.scriptURL !== location.origin + url
  )
    throw Error();
  const controller = navigator.serviceWorker.controller;
  await new Promise<void>((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const timeout = setTimeout(() => {
      port1.close();
      reject(new Error("Demo build check timed out"));
    }, 4000);
    port1.onmessage = (event) => {
      clearTimeout(timeout);
      port1.close();
      if (event.data === true) resolve();
      else reject(new Error("Demo build mismatch"));
    };
    controller.postMessage(
      { type: "DEMO_BUILD", path: new URL(import.meta.url).pathname },
      [port2],
    );
  });
  // Reject requests during a worker transition, before they can go to Pages.
  const send = window.fetch.bind(window);
  window.fetch = (input, init) =>
    navigator.serviceWorker.controller === controller
      ? send(input, init)
      : Promise.reject(new Error("Demo worker unavailable"));
  await import("../main");
}
void start().catch(() => {
  const root = document.getElementById("root")!;
  root.role = "alert";
  void import("../i18n").then(async ({ i18n, initI18n }) => {
    await initI18n();
    root.textContent = i18n.t("demo.unavailable");
  });
});
