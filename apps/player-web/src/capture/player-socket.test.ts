import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_BUFFERED_BYTES,
  PlayerSocket,
  type SocketNudge,
} from "./player-socket";

class FakeSocket {
  static readonly OPEN = 1;
  readyState = 0;
  bufferedAmount = 0;
  binaryType = "blob";
  sent: unknown[] = [];
  closed: number | undefined;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {}
  send(data: unknown) {
    this.sent.push(data);
  }
  close(code: number) {
    this.closed = code;
    this.readyState = 3;
    this.onclose?.();
  }
  accept() {
    this.readyState = 1;
    this.onopen?.();
  }
  drop() {
    this.readyState = 3;
    this.onclose?.();
  }
}

let sockets: FakeSocket[];
let timers: { run: () => void; delay: number }[];
let nudges: SocketNudge[];

function socket() {
  return new PlayerSocket({
    url: () => "wss://signage.test/api/v1/player/socket?browserSlot=slot",
    playerVersion: "0.1.0",
    nudge: (kind) => nudges.push(kind),
    open: (url) => {
      const next = new FakeSocket(url);
      sockets.push(next);
      return next as unknown as WebSocket;
    },
    setTimer: (run, delay) => timers.push({ run, delay }),
    clearTimer: () => (timers = []),
  });
}

beforeEach(() => {
  sockets = [];
  timers = [];
  nudges = [];
  vi.stubGlobal("WebSocket", FakeSocket);
});

afterEach(() => vi.unstubAllGlobals());

describe("PlayerSocket", () => {
  it("says hello, answers pings, and passes nudges on", () => {
    const player = socket();
    player.start();
    sockets[0]!.accept();
    expect(JSON.parse(sockets[0]!.sent[0] as string)).toEqual({
      type: "player.hello",
      protocolVersion: 1,
      playerVersion: "0.1.0",
    });
    sockets[0]!.onmessage?.({
      data: JSON.stringify({ type: "server.ping", timestamp: "t" }),
    });
    expect(JSON.parse(sockets[0]!.sent[1] as string)).toEqual({
      type: "player.pong",
      timestamp: "t",
    });
    for (const type of [
      "commands.available",
      "preview.session_changed",
      "live_stream.session_changed",
      "server.hello",
    ]) {
      sockets[0]!.onmessage?.({ data: JSON.stringify({ type }) });
    }
    sockets[0]!.onmessage?.({ data: "not json" });
    expect(nudges).toEqual(["commands", "preview", "live"]);
  });

  it("refuses a frame it cannot send now, without queueing it", () => {
    const player = socket();
    expect(player.send(new Uint8Array(4))).toBe(false);
    player.start();
    expect(player.send(new Uint8Array(4))).toBe(false);
    sockets[0]!.accept();
    expect(player.send(new Uint8Array(4))).toBe(true);
    sockets[0]!.bufferedAmount = MAX_BUFFERED_BYTES - 2;
    expect(player.send(new Uint8Array(4))).toBe(false);
    expect(sockets[0]!.sent).toHaveLength(2);
  });

  it("reconnects with backoff while wanted, and not after stop", () => {
    const player = socket();
    player.start();
    sockets[0]!.drop();
    expect(timers.map((timer) => timer.delay)).toEqual([1_000]);
    timers.shift()!.run();
    sockets[1]!.drop();
    expect(timers.map((timer) => timer.delay)).toEqual([2_000]);
    timers.shift()!.run();
    sockets[2]!.accept();
    player.stop();
    expect(sockets[2]!.closed).toBe(1000);
    expect(timers).toEqual([]);
    expect(player.ready).toBe(false);
  });
});
