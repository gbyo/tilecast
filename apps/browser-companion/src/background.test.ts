import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkerState } from "./background";
import type { CompanionProvider } from "./providers";

const ORIGIN = "https://signage.example.org";
const PLAYER_URL = `${ORIGIN}/player/lobby`;

/** Test-only fake provider proving the worker bridge. */
function fakeProvider(): CompanionProvider & {
  calls: { operation: string; input: Record<string, unknown> }[];
} {
  const calls: { operation: string; input: Record<string, unknown> }[] = [];
  return {
    id: "fake-display",
    calls,
    describe: () => ({
      "display.power": { version: 1, provider: "fake" },
    }),
    invoke: async (operation, input) => {
      calls.push({ operation, input });
      return { success: true, code: "fake_ok" };
    },
  };
}

function stateWith(provider: CompanionProvider): WorkerState {
  return {
    origins: [ORIGIN],
    connections: [],
    providers: [provider],
    capture: { grants: [], ended: [] },
  };
}

let background!: typeof import("./background");

beforeEach(async () => {
  vi.resetModules();
  const store: Record<string, unknown> = {};
  const session: Record<string, unknown> = {};
  const listeners: ((...args: never[]) => unknown)[] = [];
  (globalThis as Record<string, unknown>).chrome = {
    storage: {
      session: {
        get: async (keys: string[]) =>
          Object.fromEntries(keys.map((key) => [key, session[key]])),
        set: async (items: Record<string, unknown>) => {
          Object.assign(session, items);
        },
        remove: async (keys: string[]) => {
          for (const key of keys) delete session[key];
        },
      },
      local: {
        get: async (keys: string[]) =>
          Object.fromEntries(keys.map((key) => [key, store[key]])),
        set: async (items: Record<string, unknown>) => {
          Object.assign(store, items);
        },
        remove: async (keys: string[]) => {
          for (const key of keys) delete store[key];
        },
      },
    },
    tabs: {
      onRemoved: { addListener: () => undefined },
      onUpdated: { addListener: () => undefined },
      sendMessage: async () => undefined,
    },
    runtime: {
      id: "companion-test",
      getURL: (path: string) => `chrome-extension://companion-test/${path}`,
      onMessage: {
        addListener: (listener: (...args: never[]) => unknown) => {
          listeners.push(listener);
        },
      },
    },
  };
  background = await import("./background");
  expect(listeners).toHaveLength(1);
});

describe("companion worker", () => {
  it("registers listeners synchronously and loads empty state", async () => {
    const loaded = await background.loadState();
    expect(loaded.origins).toEqual([]);
    expect(loaded.connections).toEqual([]);
    expect(loaded.providers.map((provider) => provider.id)).toEqual([
      "tab-capture",
    ]);
    expect(loaded.capture).toEqual({ grants: [], ended: [] });
  });

  it("handshakes a player and answers describe from providers", async () => {
    const provider = fakeProvider();
    const state = stateWith(provider);
    const hello = await background.handleBridgeMessage(state, PLAYER_URL, 7, {
      connectionId: "c1",
      message: {
        source: "tilecast-companion",
        kind: "companion-handshake",
        protocol: 1,
        connectionId: "c1",
        player: "tilecast-browser-player",
        hostVersion: "1.0",
      },
    });
    expect(hello?.message).toMatchObject({
      kind: "companion-described",
      capabilities: { "display.power": { version: 1, provider: "fake" } },
    });
    const described = await background.handleBridgeMessage(
      state,
      PLAYER_URL,
      7,
      {
        connectionId: "c1",
        message: {
          source: "tilecast-companion",
          kind: "companion-describe",
          protocol: 1,
          connectionId: "c1",
          id: "r1",
        },
      },
    );
    expect(described?.message).toMatchObject({
      kind: "companion-described",
      id: "r1",
      capabilities: { "display.power": { version: 1, provider: "fake" } },
    });
  });

  it("invokes only described capabilities", async () => {
    const provider = fakeProvider();
    const state = stateWith(provider);
    state.connections.push({
      connectionId: "c1",
      origin: ORIGIN,
      tabId: 7,
      connectedAt: 0,
    });
    const good = await background.handleBridgeMessage(state, PLAYER_URL, 7, {
      connectionId: "c1",
      message: {
        source: "tilecast-companion",
        kind: "companion-invoke",
        protocol: 1,
        connectionId: "c1",
        id: "r1",
        operation: "display.power",
        input: { state: "off" },
      },
    });
    expect(good?.message).toMatchObject({
      kind: "companion-result",
      id: "r1",
      result: { success: true, code: "fake_ok" },
    });
    expect(provider.calls).toEqual([
      { operation: "display.power", input: { state: "off" } },
    ]);
    const undescribed = await background.handleBridgeMessage(
      state,
      PLAYER_URL,
      7,
      {
        connectionId: "c1",
        message: {
          source: "tilecast-companion",
          kind: "companion-invoke",
          protocol: 1,
          connectionId: "c1",
          id: "r2",
          operation: "display.volume",
          input: { volume: 3 },
        },
      },
    );
    expect(undescribed).toBeUndefined();
    expect(provider.calls).toHaveLength(1);
  });

  it("refuses ungranted origins, wrong tabs, and dead connections", async () => {
    const state = stateWith(fakeProvider());
    state.connections.push({
      connectionId: "c1",
      origin: ORIGIN,
      tabId: 7,
      connectedAt: 0,
    });
    const describe = {
      connectionId: "c1",
      message: {
        source: "tilecast-companion",
        kind: "companion-describe",
        protocol: 1,
        connectionId: "c1",
        id: "r1",
      },
    };
    expect(
      await background.handleBridgeMessage(
        state,
        "https://evil.example.org/player/",
        9,
        describe,
      ),
    ).toBeUndefined();
    expect(
      await background.handleBridgeMessage(state, PLAYER_URL, 8, describe),
    ).toBeUndefined();
    expect(
      await background.handleBridgeMessage(state, PLAYER_URL, 7, {
        connectionId: "nope",
        message: { ...describe.message, connectionId: "nope" },
      }),
    ).toBeUndefined();
    expect(
      await background.handleBridgeMessage(
        state,
        `${ORIGIN}/studio/`,
        7,
        describe,
      ),
    ).toBeUndefined();
  });

  it("drops connections on bye", async () => {
    const state = stateWith(fakeProvider());
    state.connections.push({
      connectionId: "c1",
      origin: ORIGIN,
      tabId: 7,
      connectedAt: 0,
    });
    await background.handleBridgeMessage(state, PLAYER_URL, 7, {
      connectionId: "c1",
      message: {
        source: "tilecast-companion",
        kind: "companion-bye",
        protocol: 1,
        connectionId: "c1",
      },
    });
    expect(state.connections).toEqual([]);
  });

  it("persists grants and revocations", async () => {
    expect(await background.grantOrigin(ORIGIN)).toEqual([ORIGIN]);
    expect(await background.grantOrigin(ORIGIN)).toEqual([ORIGIN]);
    const loaded = await background.loadState();
    expect(loaded.origins).toEqual([ORIGIN]);
    await background.revokeOrigin(ORIGIN);
    expect((await background.loadState()).origins).toEqual([]);
  });

  it("bounds provider answers and survives failures", async () => {
    const chatty: CompanionProvider = {
      id: "chatty",
      describe: () => ({
        "display.power": { version: 1, provider: "chatty" },
      }),
      invoke: async () => ({
        success: true,
        code: "x".repeat(200),
        message: "y".repeat(500),
      }),
    };
    const state: WorkerState = {
      origins: [ORIGIN],
      connections: [
        { connectionId: "c1", origin: ORIGIN, tabId: 7, connectedAt: 0 },
      ],
      providers: [chatty],
      capture: { grants: [], ended: [] },
    };
    const capped = await background.handleBridgeMessage(state, PLAYER_URL, 7, {
      connectionId: "c1",
      message: {
        source: "tilecast-companion",
        kind: "companion-invoke",
        protocol: 1,
        connectionId: "c1",
        id: "r1",
        operation: "display.power",
        input: {},
      },
    });
    expect(capped?.message).toMatchObject({
      result: { success: true, code: "x".repeat(80), message: "y".repeat(240) },
    });

    const failing: CompanionProvider = {
      id: "failing",
      describe: () => ({
        "display.power": { version: 1, provider: "failing" },
      }),
      invoke: async () => {
        throw new Error("boom");
      },
    };
    const failed = await background.handleBridgeMessage(
      { ...state, providers: [failing] },
      PLAYER_URL,
      7,
      {
        connectionId: "c1",
        message: {
          source: "tilecast-companion",
          kind: "companion-invoke",
          protocol: 1,
          connectionId: "c1",
          id: "r2",
          operation: "display.power",
          input: {},
        },
      },
    );
    expect(failed?.message).toMatchObject({
      result: { success: false, code: "provider_failed" },
    });
  });

  describe("capture control", () => {
    const POPUP = "chrome-extension://companion-test/popup.html";
    const STREAM = "3YopXp+FiUbMMa5RGwg5+g==";
    const connected = async () => {
      const state = await background.loadState();
      state.origins = [ORIGIN];
      state.connections = [
        { connectionId: "c1", origin: ORIGIN, tabId: 7, connectedAt: 1 },
      ];
      return state;
    };
    const invoke = (
      state: WorkerState,
      input: Record<string, unknown>,
      id = "r1",
    ) =>
      background.handleBridgeMessage(state, PLAYER_URL, 7, {
        connectionId: "c1",
        message: {
          source: "tilecast-companion",
          kind: "companion-invoke",
          protocol: 1,
          connectionId: "c1",
          id,
          operation: "capture.tab",
          input,
        },
      });
    const describeOf = async (state: WorkerState) =>
      (
        (await background.handleBridgeMessage(state, PLAYER_URL, 7, {
          connectionId: "c1",
          message: {
            source: "tilecast-companion",
            kind: "companion-describe",
            protocol: 1,
            connectionId: "c1",
            id: "d1",
          },
        })) as { message: { capabilities: Record<string, unknown> } }
      ).message.capabilities;

    it("accepts controls only from its own popup page", () => {
      expect(
        background.fromPopup(
          { id: "companion-test", url: POPUP },
          "companion-test",
          POPUP,
        ),
      ).toBe(true);
      expect(
        background.fromPopup(
          { id: "companion-test", url: POPUP, tab: { id: 7 } },
          "companion-test",
          POPUP,
        ),
      ).toBe(false);
      expect(
        background.fromPopup(
          { id: "other", url: POPUP },
          "companion-test",
          POPUP,
        ),
      ).toBe(false);
      expect(
        background.fromPopup(
          { id: "companion-test", url: PLAYER_URL },
          "companion-test",
          POPUP,
        ),
      ).toBe(false);
    });

    it("grants the connected tab, pushes the change, and hands the stream ID out once", async () => {
      const state = await connected();
      const pushes: { tabId: number; message: unknown }[] = [];
      const push = async (tabId: number, _c: string, message: unknown) => {
        pushes.push({ tabId, message });
      };
      expect(await describeOf(state)).toEqual({});
      const status = await background.handleCaptureControl(
        state,
        {
          type: "tilecast-capture-control",
          action: "grant",
          tabId: 7,
          streamId: STREAM,
        },
        push,
        1_000,
      );
      expect(status).toEqual({ connected: true, stage: "granted" });
      expect(pushes).toHaveLength(1);
      expect(pushes[0]).toMatchObject({
        tabId: 7,
        message: {
          kind: "companion-described",
          connectionId: "c1",
          capabilities: {
            "capture.tab": { version: 1, provider: "tab_capture" },
          },
        },
      });
      // A worker that woke again reads the grant from session storage.
      const woken = await connected();
      woken.capture.grants[0]!.issuedAt = Date.now();
      const claimed = await invoke(woken, { action: "claim" });
      expect(claimed).toMatchObject({
        message: {
          result: {
            success: true,
            code: "granted",
            data: { streamId: STREAM },
          },
        },
      });
      const again = await invoke(await connected(), { action: "claim" }, "r2");
      expect(again).toMatchObject({
        message: { result: { success: false, code: "capture_grant_used" } },
      });
      await invoke(await connected(), { action: "active" }, "r3");
      expect(
        await background.handleCaptureControl(
          await connected(),
          { type: "tilecast-capture-control", action: "status", tabId: 7 },
          push,
        ),
      ).toEqual({ connected: true, stage: "capturing" });
    });

    it("refuses a stale grant and a grant without a live connection", async () => {
      const state = await connected();
      await background.handleCaptureControl(
        state,
        {
          type: "tilecast-capture-control",
          action: "grant",
          tabId: 7,
          streamId: STREAM,
        },
        async () => undefined,
        0,
      );
      const late = await invoke(await connected(), { action: "claim" });
      expect(late).toMatchObject({
        message: { result: { success: false, code: "capture_grant_expired" } },
      });
      expect(await describeOf(await connected())).toEqual({});
      const lonely = await background.loadState();
      expect(
        await background.handleCaptureControl(
          lonely,
          {
            type: "tilecast-capture-control",
            action: "grant",
            tabId: 9,
            streamId: STREAM,
          },
          async () => undefined,
        ),
      ).toEqual({ connected: false, stage: "off" });
      expect(lonely.capture.grants).toEqual([]);
      for (const bad of [
        {
          type: "tilecast-capture-control",
          action: "grant",
          tabId: 7,
          streamId: "<script>",
        },
        {
          type: "tilecast-capture-control",
          action: "grant",
          tabId: "7",
          streamId: STREAM,
        },
        { type: "tilecast-capture-control", action: "exec", tabId: 7 },
      ]) {
        expect(
          await background.handleCaptureControl(
            state,
            bad,
            async () => undefined,
          ),
        ).toBeUndefined();
      }
    });

    it("withdraws capture when it is turned off, the page reloads, or the page ends it", async () => {
      const grant = async () => {
        const state = await connected();
        await background.handleCaptureControl(
          state,
          {
            type: "tilecast-capture-control",
            action: "grant",
            tabId: 7,
            streamId: STREAM,
          },
          async () => undefined,
        );
        return state;
      };
      const pushes: unknown[] = [];
      await grant();
      const off = await background.handleCaptureControl(
        await connected(),
        { type: "tilecast-capture-control", action: "revoke", tabId: 7 },
        async (_t, _c, message) => {
          pushes.push(message);
        },
      );
      expect(off).toEqual({
        connected: true,
        stage: "off",
        ended: "turned_off",
      });
      expect(pushes).toMatchObject([{ capabilities: {} }]);

      await grant();
      const reloaded = await background.loadState();
      reloaded.origins = [ORIGIN];
      await background.handleBridgeMessage(reloaded, PLAYER_URL, 7, {
        connectionId: "c2",
        message: {
          source: "tilecast-companion",
          kind: "companion-handshake",
          protocol: 1,
          connectionId: "c2",
          player: "tilecast-browser-player",
          hostVersion: "1",
        },
      });
      expect((await background.loadState()).capture.grants).toEqual([]);
      expect((await background.loadState()).capture.ended).toMatchObject([
        { tabId: 7, reason: "page_reloaded" },
      ]);

      await grant();
      await invoke(await connected(), {
        action: "ended",
        reason: "track_ended",
      });
      expect(await describeOf(await connected())).toEqual({});
      await invoke(
        await connected(),
        { action: "ended", reason: "<bad>" },
        "r9",
      );
      // A document that starts loading takes the grant with it, before the
      // next document's handshake, which a non-Player page never sends.
      await grant();
      expect((await background.loadState()).capture.grants).toHaveLength(1);
      await background.forgetGrantOnNavigation(8, 1);
      expect((await background.loadState()).capture.grants).toHaveLength(1);
      await background.forgetGrantOnNavigation(7, 2);
      expect((await background.loadState()).capture.grants).toEqual([]);
      expect((await background.loadState()).capture.ended).toMatchObject([
        { tabId: 7, reason: "page_changed" },
      ]);

      await background.forgetTab(7);
      expect((await background.loadState()).connections).toEqual([]);
    });
  });
});
