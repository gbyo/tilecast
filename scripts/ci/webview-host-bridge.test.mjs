import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function fixture() {
  const source = (name) =>
    readFileSync(
      new URL(`../../crates/webview-host/src/${name}.js`, import.meta.url),
      "utf8",
    );
  const requests = [];
  const timers = new Map();
  let nextTimer = 0;
  let reply;
  let transmit = () => Promise.resolve();
  const context = vm.createContext({
    crypto: globalThis.crypto,
    location: { href: "tilecast://runtime/index.html" },
    setTimeout(callback) {
      const id = ++nextTimer;
      timers.set(id, () => {
        timers.delete(id);
        callback();
      });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    webkit: {
      messageHandlers: {
        tilecastRuntime: {
          postMessage(message) {
            requests.push(JSON.parse(message));
            return transmit();
          },
        },
        tilecastHostMessages: {
          postMessage: () =>
            new Promise((resolve) => {
              reply = resolve;
            }),
        },
      },
    },
  });
  vm.runInContext(
    "globalThis.window = globalThis; window.parent = window;",
    context,
  );
  vm.runInContext(
    source("runtime_host")
      .replace(
        "__TILECAST_HOST_TRANSPORT__",
        source("runtime_host_webkit").trim().replace(/;$/, ""),
      )
      .replace("__TILECAST_HOST_INFO__", "{}")
      .replace("__TILECAST_HOST_CAPABILITIES__", '{"setup":true}'),
    context,
  );
  return {
    submit: () =>
      context.tilecastRuntimeHost.setup.submitServerUrl(
        "https://tilecast.test",
      ),
    refuse: () => {
      transmit = () => Promise.reject(new Error("refused"));
    },
    accept: () => {
      transmit = () => Promise.resolve();
    },
    respond: () =>
      reply(
        JSON.stringify([
          { kind: "response", id: requests.at(-1).id, result: { ok: true } },
        ]),
      ),
    timers,
  };
}

test("a refused WebKit request rejects and a retry waits for the response", async () => {
  const bridge = fixture();
  bridge.refuse();
  await assert.rejects(bridge.submit(), /refused/);
  assert.equal(bridge.timers.size, 0);

  bridge.accept();
  const retry = bridge.submit();
  assert.equal(bridge.timers.size, 1);
  bridge.respond();
  assert.equal((await retry).ok, true);
  assert.equal(bridge.timers.size, 0);
});

test("a WebKit acknowledgement without a response times out", async () => {
  const bridge = fixture();
  const request = bridge.submit();
  bridge.timers.values().next().value();
  await assert.rejects(request, /host request timed out/);
});
