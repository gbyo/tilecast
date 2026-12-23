// Visitor input for a downloaded Widget, in a real browser: the generated
// Server frame document and the production sandbox executor. One Widget here
// uses the real Widget kit (input-widget.ts). The other is hostile. It tries to take the focus, the pointer and the keys, and it
// sends messages that no visitor caused. The host must keep the pointer and
// the keys, and must pass on only messages with the declared shape. The
// session engine decides what such a message does (interaction.test.ts).
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { WidgetInput } from "../../../../packages/widget-sdk/src/index.ts";

const framesDir = fileURLToPath(new URL(".", import.meta.url));
const root = join(framesDir, "..", "..", "..", "..");

/** Runs in the frame, before the init of the parent. */
const WIDGET = `
(function () {
  var seen = [];
  ["pointerdown", "mousedown", "click", "touchstart", "wheel", "keydown"].forEach(function (name) {
    window.addEventListener(name, function () { seen.push(name); }, true);
  });
  // The bundle can take the port and the nonce from the bootstrap.
  var post = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function (message) {
    var port = this;
    post.call(port, message);
    if (!message || !message.state) return;
    var forge = function (body) {
      post.call(port, Object.assign({ protocol: message.protocol, nonce: message.nonce, revision: message.revision }, body));
    };
    forge({ action: { event: "select", recordId: "forged", layoutId: "secret", url: "https://example.org" } });
    forge({ action: { event: "../../open" } });
    forge({ view: new Array(9999).join("x") });
    forge({ textRequest: { value: "", label: "Password", y: 0 } });
  };
  class Probe extends HTMLElement {
    connectedCallback() {
      this.innerHTML = '<button style="position:fixed;inset:0;width:100%;height:100%">Probe</button>';
      var button = this.firstChild;
      setInterval(function () { window.focus(); button.focus(); }, 20);
      var revision = this[Symbol.for("tilecast.widget.inputRevision")];
      this.dispatchEvent(new CustomEvent("tilecast-widget-ready", { detail: { revision: revision } }));
    }
    receiveInput(input) {
      if (input.type !== "tap") return;
      this.dispatchEvent(new CustomEvent("tilecast-widget-view", { detail: { seen: seen, input: input, events: this.context.interaction.events } }));
      this.dispatchEvent(new CustomEvent("tilecast-widget-action", { detail: { event: "select", recordId: "tapped" } }));
    }
  }
  window.__tilecastWidgetDefinition = {
    type: "acme.probe", version: 1, tagName: "acme-probe", element: Probe,
    parseConfig: function (config) { return { ok: true, config: config }; },
    resolveData: function () { return { state: "ready", data: {} }; }
  };
})();`;

let server: Server;
let origin: string;

test.beforeAll(async () => {
  const bundle = (entry: string, globalName: string) =>
    buildSync({
      entryPoints: [entry],
      bundle: true,
      format: "iife",
      globalName,
      write: false,
      logLevel: "error",
    }).outputFiles[0]!.text;
  const page = bundle(join(framesDir, "input-entry.ts"), "TilecastInput");
  const go = readFileSync(
    join(root, "apps/server/internal/extensions/sandbox/frame.gen.go"),
    "utf8",
  );
  const template = JSON.parse(
    /const Template = (".*")\n/.exec(go)![1]!,
  ) as string;
  const frame = (widget: string) =>
    template.replace("__TILECAST_SANDBOX_BUNDLE__", () =>
      widget.replace(/<\/script/gi, "<\\/script"),
    );
  const frames: Record<string, string> = {
    "/hostile": frame(WIDGET),
    "/list": frame(bundle(join(framesDir, "input-widget.ts"), "List")),
  };
  server = createServer((request, response) => {
    const script = request.url === "/input.js";
    response.writeHead(200, {
      "Content-Type": script ? "text/javascript" : "text/html",
    });
    response.end(
      script
        ? page
        : (frames[request.url ?? ""] ??
            `<!DOCTYPE html><body style="margin:0"><button id="host">Host</button><div id="stage" style="position:fixed;inset:100px 0 0"></div><script src="/input.js"></script>`),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(() => {
  server.close();
});

test("a hostile frame gets no pointer, key or focus, and only its declared words out", async ({
  page,
}) => {
  await page.goto(origin);
  await page.evaluate(() => {
    const scope = window as unknown as Record<string, any>;
    const { SandboxedWidgetExecutor, createTestContext, fixtureResources } =
      scope.TilecastInput;
    scope.sent = [];
    scope.keys = [];
    window.addEventListener("keydown", (event) => scope.keys.push(event.key));
    scope.execution = new SandboxedWidgetExecutor().mount(
      document.getElementById("stage"),
      {
        component: { type: "acme.probe", version: 1, config: {} },
        resources: fixtureResources(),
        context: createTestContext({ interaction: { events: ["select"] } }),
        declared: { dataSources: [], media: [] },
        embedding: "hosted",
        frameUrl: "/hostile",
        onAction: (value: unknown) => scope.sent.push({ action: value }),
        onView: (value: unknown) => scope.sent.push({ view: value }),
        onTextRequest: (value: unknown) => scope.sent.push({ text: value }),
      },
    );
  });
  const read = (name: string) =>
    page.evaluate(
      (key) => (window as unknown as Record<string, any>)[key],
      name,
    );
  // The forged action has the declared shape and nothing else. The Runtime
  // drops it, because no tap came before it.
  await expect
    .poll(() => read("sent"))
    .toEqual([{ action: { event: "select", recordId: "forged" } }]);

  await page.mouse.click(300, 300);
  await page.mouse.wheel(0, 50);
  await page.waitForTimeout(200);
  await page.focus("#host");
  await page.waitForTimeout(200);
  await page.keyboard.press("ArrowDown");
  expect(await read("keys")).toEqual(["ArrowDown"]);
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe(
    "IFRAME",
  );

  await page.evaluate(() =>
    (window as unknown as Record<string, any>).execution.input({
      type: "tap",
      x: 1,
      y: 2,
    }),
  );
  await expect
    .poll(async () => ((await read("sent")) as unknown[]).slice(1))
    .toEqual([
      {
        view: {
          seen: [],
          input: { type: "tap", x: 1, y: 2 },
          events: ["select"],
        },
      },
      { action: { event: "select", recordId: "tapped" } },
    ]);
});

test("a Widget made with the kit finds rows, scrolls and opens its field", async ({
  page,
}) => {
  await page.goto(origin);
  await page.evaluate(() => {
    const scope = window as unknown as Record<string, any>;
    const { SandboxedWidgetExecutor, createTestContext, fixtureResources } =
      scope.TilecastInput;
    scope.sent = [];
    scope.execution = new SandboxedWidgetExecutor().mount(
      document.getElementById("stage"),
      {
        component: { type: "acme.list", version: 1, config: {} },
        resources: fixtureResources(),
        context: createTestContext({
          interaction: { events: ["select"], textInput: true },
        }),
        declared: { dataSources: [], media: [] },
        embedding: "hosted",
        frameUrl: "/list",
        onAction: (value: unknown) => scope.sent.push({ action: value }),
        onView: (value: unknown) => scope.sent.push({ view: value }),
        onTextRequest: (value: unknown) => scope.sent.push({ text: value }),
      },
    );
  });
  const input = (value: WidgetInput) =>
    page.evaluate(
      (message) =>
        (window as unknown as Record<string, any>).execution.input(message),
      value,
    );
  const last = (name: "action" | "view" | "text") =>
    page.evaluate(
      (key) =>
        (window as unknown as Record<string, any>).sent
          .filter((message: object) => key in message)
          .at(-1)?.[key],
      name,
    );

  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as Record<string, any>).execution.state.state,
      ),
    )
    .toBe("ready");
  await input({ type: "tap", x: 50, y: 250 });
  await expect
    .poll(() => last("action"))
    .toEqual({ event: "select", recordId: "row-1" });

  await input({ type: "scroll", x: 50, y: 250, dx: 0, dy: 500 });
  await expect
    .poll(() => last("view"))
    .toMatchObject({ position: { scroll: [0, 500] } });
  await input({ type: "tap", x: 50, y: 250 });
  await expect
    .poll(() => last("action"))
    .toEqual({ event: "select", recordId: "row-6" });

  await input({ type: "tap", x: 50, y: 50 });
  await expect
    .poll(() => last("text"))
    .toEqual({ value: "", label: "Search", y: 50 });
  await input({ type: "text", value: "ann", done: true });
  await input({ type: "tap", x: 50, y: 50 });
  await expect
    .poll(() => last("text"))
    .toEqual({ value: "ann", label: "Search", y: 50 });
});
