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

    it("withdraws capture on disconnect, a reload without a stream, or a page end", async () => {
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
        ended: "disconnected",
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
    const handshake = (
      state: WorkerState,
      connectionId: string,
      streamFor?: (tabId: number) => Promise<string>,
    ) =>
      background.handleBridgeMessage(
        state,
        PLAYER_URL,
        7,
        {
          connectionId,
          message: {
            source: "tilecast-companion",
            kind: "companion-handshake",
            protocol: 1,
            connectionId,
            player: "tilecast-browser-player",
            hostVersion: "1",
          },
        },
        streamFor,
      );

    it("turns capture on when the page connects, and after a reload", async () => {
      const asked: number[] = [];
      const streamFor = async (tabId: number) => {
        asked.push(tabId);
        return STREAM;
      };
      const first = await background.loadState();
      first.origins = [ORIGIN];
      const answer = (await handshake(first, "c1", streamFor)) as {
        message: { capabilities: Record<string, unknown> };
      };
      expect(asked).toEqual([7]);
      // The handshake answer already describes capture.
      expect(answer.message.capabilities).toEqual({
        "capture.tab": { version: 1, provider: "tab_capture" },
      });
      expect((await background.loadState()).capture.grants).toMatchObject([
        { tabId: 7, connectionId: "c1", stage: "granted", attempt: 1 },
      ]);

      // A reload: the old document's grant ends, and the new one gets a
      // fresh stream ID of its own.
      await background.forgetGrantOnNavigation(7);
      const reloaded = await background.loadState();
      reloaded.origins = [ORIGIN];
      await handshake(reloaded, "c2", streamFor);
      expect(asked).toEqual([7, 7]);
      expect((await background.loadState()).capture.grants).toMatchObject([
        { tabId: 7, connectionId: "c2", streamId: STREAM },
      ]);
    });

    it("keeps a running or claimable grant when the popup grants again", async () => {
      await background.grantOrigin(ORIGIN);
      const state = await background.loadState();
      await handshake(state, "c1", async () => STREAM);
      const OTHER = "AAAAAAAAAAAAAAAAAAAAAA==";
      const again = (at: number) =>
        background.handleCaptureControl(
          // A worker that woke for the popup reads storage again.
          state,
          {
            type: "tilecast-capture-control",
            action: "grant",
            tabId: 7,
            streamId: OTHER,
          },
          async () => undefined,
          at,
        );
      const issuedAt = (await background.loadState()).capture.grants[0]!
        .issuedAt;
      await again(issuedAt + 1_000);
      expect((await background.loadState()).capture.grants[0]!.streamId).toBe(
        STREAM,
      );
      // Once the grant could have expired unclaimed, the popup replaces it.
      await again(issuedAt + 60_000);
      expect((await background.loadState()).capture.grants[0]!.streamId).toBe(
        OTHER,
      );
    });

    it("leaves capture off when Chrome refuses the stream", async () => {
      await background.grantOrigin(ORIGIN);
      const state = await background.loadState();
      state.origins = [ORIGIN];
      const answer = (await handshake(state, "c1", async () => {
        throw new Error("Extension has not been invoked for the current page");
      })) as { message: { capabilities: Record<string, unknown> } };
      expect(answer.message.capabilities).toEqual({});
      expect(
        await background.handleCaptureControl(
          await background.loadState(),
          { type: "tilecast-capture-control", action: "status", tabId: 7 },
          async () => undefined,
        ),
      ).toEqual({ connected: true, stage: "off" });
      // A malformed stream ID is refused the same way.
      const odd = await background.loadState();
      odd.origins = [ORIGIN];
      await handshake(odd, "c2", async () => "<script>");
      expect((await background.loadState()).capture.grants).toEqual([]);
    });

    it("retries a failed capture a bounded number of times, and not a decided end", async () => {
      await background.grantOrigin(ORIGIN);
      let streams = 0;
      const streamFor = async () => {
        streams += 1;
        return STREAM;
      };
      const pushes: unknown[] = [];
      const push = async (_t: number, _c: string, message: unknown) => {
        pushes.push(message);
      };
      const state = await background.loadState();
      state.origins = [ORIGIN];
      await handshake(state, "c1", streamFor);
      const end = async (reason: string, id: string) => {
        const live = await background.loadState();
        return background.handleBridgeMessage(
          live,
          PLAYER_URL,
          7,
          {
            connectionId: "c1",
            message: {
              source: "tilecast-companion",
              kind: "companion-invoke",
              protocol: 1,
              connectionId: "c1",
              id,
              operation: "capture.tab",
              input: { action: "ended", reason },
            },
          },
          streamFor,
          push,
        );
      };
      await end("capture_failed", "e1");
      await end("track_ended", "e2");
      expect(streams).toBe(3);
      expect(pushes).toHaveLength(2);
      expect((await background.loadState()).capture.grants).toMatchObject([
        { attempt: 3 },
      ]);
      // The third grant is the last one this connection gets by itself.
      await end("capture_failed", "e3");
      expect(streams).toBe(3);
      expect((await background.loadState()).capture.grants).toEqual([]);

      const fresh = await background.loadState();
      fresh.origins = [ORIGIN];
      await handshake(fresh, "c9", streamFor);
      expect(streams).toBe(4);
      const decided = await background.loadState();
      await background.handleBridgeMessage(
        decided,
        PLAYER_URL,
        7,
        {
          connectionId: "c9",
          message: {
            source: "tilecast-companion",
            kind: "companion-invoke",
            protocol: 1,
            connectionId: "c9",
            id: "e4",
            operation: "capture.tab",
            input: { action: "ended", reason: "binding_replaced" },
          },
        },
        streamFor,
        push,
      );
      expect(streams).toBe(4);
      expect((await background.loadState()).capture.ended).toMatchObject([
        { tabId: 7, reason: "binding_replaced" },
      ]);
    });

    it("serializes simultaneous tab handshakes without losing grants", async () => {
      await background.grantOrigin(ORIGIN);
      let release!: (stream: string) => void;
      let started!: () => void;
      const acquiring = new Promise<void>((resolve) => {
        started = resolve;
      });
      const first = background.withWorkerState((state) =>
        handshake(state, "c1", () => {
          started();
          return new Promise<string>((resolve) => {
            release = resolve;
          });
        }),
      );
      await acquiring;
      const second = background.withWorkerState((state) =>
        background.handleBridgeMessage(
          state,
          PLAYER_URL,
          8,
          {
            connectionId: "c2",
            message: {
              source: "tilecast-companion",
              kind: "companion-handshake",
              protocol: 1,
              connectionId: "c2",
              player: "tilecast-browser-player",
              hostVersion: "1.0",
            },
          },
          async () => STREAM,
        ),
      );
      release(STREAM);
      await Promise.all([first, second]);
      const state = await background.loadState();
      expect(state.connections.map((entry) => entry.tabId)).toEqual([7, 8]);
      expect(state.capture.grants.map((entry) => entry.tabId)).toEqual([7, 8]);
    });

    it("returns a replacement stream in the original expired claim", async () => {
      await background.grantOrigin(ORIGIN);
      let streams = 0;
      const streamFor = async () => {
        streams += 1;
        return STREAM;
      };
      const state = await background.loadState();
      state.origins = [ORIGIN];
      await handshake(state, "c1", streamFor);
      const stale = await background.loadState();
      stale.capture.grants[0]!.issuedAt = 0;
      const claimed = await background.handleBridgeMessage(
        stale,
        PLAYER_URL,
        7,
        {
          connectionId: "c1",
          message: {
            source: "tilecast-companion",
            kind: "companion-invoke",
            protocol: 1,
            connectionId: "c1",
            id: "late",
            operation: "capture.tab",
            input: { action: "claim" },
          },
        },
        streamFor,
        async () => undefined,
      );
      expect(claimed).toMatchObject({
        message: {
          result: {
            success: true,
            code: "granted",
            data: { streamId: STREAM },
          },
        },
      });
      expect(streams).toBe(2);
      expect((await background.loadState()).capture.grants).toMatchObject([
        { connectionId: "c1", attempt: 2, streamId: undefined },
      ]);
    });
  });
});
