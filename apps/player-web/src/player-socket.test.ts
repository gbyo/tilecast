import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_BUFFERED_BYTES,
  MAX_UNOPENED,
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
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: unknown) {
    this.sent.push(data);
  }
  close(code: number) {
    this.closed = code;
    this.readyState = 3;
    this.onclose?.({ code });
  }
  accept() {
    this.readyState = 1;
    this.onopen?.();
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

let sockets: FakeSocket[];
let timers: { run: () => void; delay: number }[];
let nudges: SocketNudge[];
let connectivity: boolean[];

function socket() {
  return new PlayerSocket({
    url: () => "wss://signage.test/api/v1/player/socket?browserSlot=slot",
    playerVersion: "0.1.0",
    nudge: (kind) => nudges.push(kind),
    connectivity: (connected) => connectivity.push(connected),
    open: (url) => {
      const next = new FakeSocket(url);
      sockets.push(next);
      return next as unknown as WebSocket;
    },
    setTimer: (run, delay) => timers.push({ run, delay }),
    clearTimer: () => (timers = []),
    random: () => 0.5,
  });
}

beforeEach(() => {
  sockets = [];
  timers = [];
  nudges = [];
  connectivity = [];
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

  it("keeps at most one frame waiting when the caller asks", () => {
    const player = socket();
    player.start();
    sockets[0]!.accept();
    sockets[0]!.bufferedAmount = 1_000;
    expect(player.send(new Uint8Array(4), 999)).toBe(false);
    expect(player.send(new Uint8Array(4), 1_000)).toBe(true);
    expect(player.send(new Uint8Array(4))).toBe(true);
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

  it("reports connectivity only for a socket that opened", () => {
    const player = socket();
    player.start();
    sockets[0]!.drop();
    expect(connectivity).toEqual([]);
    timers.shift()!.run();
    sockets[1]!.accept();
    sockets[1]!.drop();
    timers.shift()!.run();
    sockets[2]!.accept();
    player.stop();
    expect(connectivity).toEqual([true, false, true, false]);
    // stop() closes without a second report or a reconnect.
    expect(timers).toEqual([]);
  });

  it("jitters the backoff so Players do not reconnect together", () => {
    const delays: number[] = [];
    for (const random of [0, 0.999]) {
      const player = new PlayerSocket({
        url: () => "wss://signage.test/socket",
        playerVersion: "0.1.0",
        nudge: () => {},
        open: (url) => {
          const next = new FakeSocket(url);
          sockets.push(next);
          return next as unknown as WebSocket;
        },
        setTimer: (_run, delay) => delays.push(delay),
        clearTimer: () => {},
        random: () => random,
      });
      player.start();
      sockets.at(-1)!.drop();
    }
    expect(delays).toEqual([800, 1_200]);
  });

  it("waits for the Host after attempts that never open, then resumes", () => {
    const player = socket();
    player.start();
    for (let attempt = 1; attempt < MAX_UNOPENED; attempt++) {
      sockets.at(-1)!.drop();
      timers.shift()!.run();
    }
    sockets.at(-1)!.drop();
    // The upgrade keeps failing, perhaps because the session is revoked:
    // nothing is scheduled until the Host confirms the session over HTTP.
    expect(timers).toEqual([]);
    expect(sockets).toHaveLength(MAX_UNOPENED);
    player.resume();
    expect(sockets).toHaveLength(MAX_UNOPENED);
    player.start();
    expect(timers).toHaveLength(1);
    timers.shift()!.run();
    sockets.at(-1)!.accept();
    expect(player.ready).toBe(true);
  });

  it("waits for the Host when the Server closes for a revoked credential", () => {
    const player = socket();
    player.start();
    sockets[0]!.accept();
    sockets[0]!.drop(1008);
    expect(timers).toEqual([]);
    expect(connectivity).toEqual([true, false]);
    player.start();
    expect(timers).toHaveLength(1);
  });

  it("reconnects at once when the page resumes", () => {
    const player = socket();
    player.start();
    sockets[0]!.accept();
    sockets[0]!.drop();
    expect(timers).toHaveLength(1);
    player.resume();
    expect(timers).toEqual([]);
    expect(sockets).toHaveLength(2);
    // An open or opening socket is left alone.
    player.resume();
    expect(sockets).toHaveLength(2);
  });

  it("replaces the socket for a new binding", () => {
    let slot = "old";
    const player = new PlayerSocket({
      url: () => `wss://signage.test/socket?browserSlot=${slot}`,
      playerVersion: "0.1.0",
      nudge: () => {},
      open: (url) => {
        const next = new FakeSocket(url);
        sockets.push(next);
        return next as unknown as WebSocket;
      },
      setTimer: (run, delay) => timers.push({ run, delay }),
      clearTimer: () => (timers = []),
      random: () => 0.5,
    });
    player.start();
    sockets[0]!.accept();
    slot = "new";
    player.restart();
    expect(sockets[0]!.closed).toBe(1000);
    expect(sockets[1]!.url).toContain("browserSlot=new");
  });
});
