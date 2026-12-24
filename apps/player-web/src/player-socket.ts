/**
 * The Player socket (`/api/v1/player/socket`). The Browser Host opens one for
 * its valid binding, whether or not capture is on: the open socket is what
 * makes the Screen online, and the Server's nudges shorten the Host's polls.
 * Watch Live sends its frames on it but does not own it. The Browser session
 * authenticates it: the cookie, with the slot in the query because a
 * WebSocket cannot send headers. One socket at a time; it never queues
 * without bound.
 *
 * A browser cannot read why an upgrade failed. After a few attempts that
 * never open, or a close that says the credential is no longer valid, the
 * socket waits for the Host to confirm the session over HTTP (`start`)
 * before it tries again, so a revoked session is not retried forever.
 */

/** Binary bytes that may wait in the socket before a frame is dropped. */
export const MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
export const RETRY_MS = [1_000, 2_000, 5_000, 15_000, 30_000] as const;
/** Attempts in a row that never open before the socket waits for the Host. */
export const MAX_UNOPENED = 3;
/** The Server closes with this when the credential is revoked or disabled. */
const POLICY_VIOLATION = 1008;

export type SocketNudge = "commands" | "preview" | "live";

export interface SocketDeps {
  url: () => string;
  playerVersion: string;
  nudge: (kind: SocketNudge) => void;
  /** The socket opened, or an open socket closed. */
  connectivity?: (connected: boolean) => void;
  open?: (url: string) => WebSocket;
  setTimer?: (run: () => void, delay: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  /** A number in [0, 1) for retry jitter. */
  random?: () => number;
}

export class PlayerSocket {
  private socket: WebSocket | undefined;
  private connected = false;
  private wanted = false;
  /** Waiting for the Host to confirm the session before trying again. */
  private parked = false;
  private failures = 0;
  private unopened = 0;
  private timer: unknown;
  private readonly open: (url: string) => WebSocket;
  private readonly setTimer: (run: () => void, delay: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;
  private readonly random: () => number;

  constructor(private readonly deps: SocketDeps) {
    this.open = deps.open ?? ((url) => new WebSocket(url));
    this.setTimer = deps.setTimer ?? ((run, delay) => setTimeout(run, delay));
    this.clearTimer =
      deps.clearTimer ??
      ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
    this.random = deps.random ?? Math.random;
  }

  /** True when a frame can go out now: the Screen is online. */
  get ready(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  /**
   * The Host confirmed its session. Connects if it is not connected, and
   * ends a wait after refused attempts, after the current backoff.
   */
  start(): void {
    if (!this.wanted) {
      this.wanted = true;
      this.connect();
      return;
    }
    if (this.parked) {
      this.parked = false;
      this.unopened = 0;
      this.retry();
    }
  }

  /** A different binding: the old socket must not stay authenticated. */
  restart(): void {
    this.stop("binding replaced");
    this.failures = 0;
    this.start();
  }

  /**
   * The page came back (resume, online): reconnect now instead of waiting
   * out a backoff that started while it was frozen or offline.
   */
  resume(): void {
    if (!this.wanted || this.parked || this.socket) return;
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
    this.connect();
  }

  /** The session ended or the page is going away. */
  stop(reason = "player stopped"): void {
    this.wanted = false;
    this.parked = false;
    this.unopened = 0;
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return;
    socket.onclose = null;
    socket.close(1000, reason);
    this.setConnected(false);
  }

  /**
   * Sends one binary frame, or refuses it when the socket is not open or is
   * already holding too much. `maxQueuedBytes` lowers the limit for frames
   * that must not outlive their capture authority in the browser's buffer.
   * A refused frame is the caller's to drop.
   */
  send(
    frame: Uint8Array<ArrayBuffer>,
    maxQueuedBytes: number = MAX_BUFFERED_BYTES,
  ): boolean {
    const socket = this.socket;
    if (socket?.readyState !== WebSocket.OPEN) return false;
    if (socket.bufferedAmount > Math.min(maxQueuedBytes, MAX_BUFFERED_BYTES))
      return false;
    if (socket.bufferedAmount + frame.byteLength > MAX_BUFFERED_BYTES) {
      return false;
    }
    socket.send(frame);
    return true;
  }

  private connect(): void {
    if (!this.wanted || this.parked) return;
    let socket: WebSocket;
    try {
      socket = this.open(this.deps.url());
    } catch {
      this.lost(undefined);
      return;
    }
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.failures = 0;
      this.unopened = 0;
      this.text(socket, {
        type: "player.hello",
        protocolVersion: 1,
        playerVersion: this.deps.playerVersion,
      });
      this.setConnected(true);
    };
    socket.onmessage = (event) => this.onMessage(socket, event.data);
    socket.onclose = (event: CloseEvent) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.lost(event?.code);
    };
  }

  private lost(code: number | undefined): void {
    if (!this.connected) this.unopened += 1;
    this.setConnected(false);
    // A refused credential, or an upgrade that keeps failing, waits for the
    // Host to confirm the session over HTTP, where a 401 can be read.
    if (code === POLICY_VIOLATION || this.unopened >= MAX_UNOPENED) {
      this.parked = true;
    }
    this.retry();
  }

  private setConnected(connected: boolean): void {
    if (this.connected === connected) return;
    this.connected = connected;
    this.deps.connectivity?.(connected);
  }

  private retry(): void {
    if (!this.wanted || this.parked || this.timer !== undefined) return;
    const base = RETRY_MS[Math.min(this.failures, RETRY_MS.length - 1)]!;
    this.failures += 1;
    // ±20 % so a Server restart is not met by every Player at once.
    const delay = Math.round(base * (0.8 + 0.4 * this.random()));
    this.timer = this.setTimer(() => {
      this.timer = undefined;
      this.connect();
    }, delay);
  }

  private onMessage(socket: WebSocket, data: unknown): void {
    if (typeof data !== "string" || data.length > 4096) return;
    let message: { type?: unknown; timestamp?: unknown };
    try {
      message = JSON.parse(data) as typeof message;
    } catch {
      return;
    }
    switch (message.type) {
      case "server.ping":
        this.text(socket, {
          type: "player.pong",
          ...(typeof message.timestamp === "string"
            ? { timestamp: message.timestamp.slice(0, 64) }
            : {}),
        });
        break;
      case "commands.available":
        this.deps.nudge("commands");
        break;
      case "preview.session_changed":
        this.deps.nudge("preview");
        break;
      case "live_stream.session_changed":
        this.deps.nudge("live");
        break;
      default:
        break;
    }
  }

  private text(socket: WebSocket, message: object): void {
    if (socket.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify(message));
  }
}
