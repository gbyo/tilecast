/**
 * The Player socket (`/api/v1/player/socket`) while capture is on. It
 * carries Watch Live frames to the server and the server's nudges back. The
 * Browser session authenticates it: the cookie, with the slot in the query
 * because a WebSocket cannot send headers. One socket at a time; it never
 * queues without bound.
 */

/** Binary bytes that may wait in the socket before a frame is dropped. */
export const MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
const RETRY_MS = [1_000, 2_000, 5_000, 15_000, 30_000] as const;

export type SocketNudge = "commands" | "preview" | "live";

export interface SocketDeps {
  url: () => string;
  playerVersion: string;
  nudge: (kind: SocketNudge) => void;
  open?: (url: string) => WebSocket;
  setTimer?: (run: () => void, delay: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

export class PlayerSocket {
  private socket: WebSocket | undefined;
  private wanted = false;
  private failures = 0;
  private timer: unknown;
  private readonly open: (url: string) => WebSocket;
  private readonly setTimer: (run: () => void, delay: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;

  constructor(private readonly deps: SocketDeps) {
    this.open = deps.open ?? ((url) => new WebSocket(url));
    this.setTimer = deps.setTimer ?? ((run, delay) => setTimeout(run, delay));
    this.clearTimer =
      deps.clearTimer ??
      ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }

  /** True when a frame can go out now. */
  get ready(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  start(): void {
    if (this.wanted) return;
    this.wanted = true;
    this.connect();
  }

  stop(): void {
    this.wanted = false;
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
    const socket = this.socket;
    this.socket = undefined;
    socket?.close(1000, "capture ended");
  }

  /**
   * Sends one binary frame, or refuses it when the socket is not open or is
   * already holding too much. A refused frame is the caller's to drop.
   */
  send(frame: Uint8Array<ArrayBuffer>): boolean {
    const socket = this.socket;
    if (socket?.readyState !== WebSocket.OPEN) return false;
    if (socket.bufferedAmount + frame.byteLength > MAX_BUFFERED_BYTES) {
      return false;
    }
    socket.send(frame);
    return true;
  }

  private connect(): void {
    if (!this.wanted) return;
    let socket: WebSocket;
    try {
      socket = this.open(this.deps.url());
    } catch {
      this.retry();
      return;
    }
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    socket.onopen = () => {
      this.failures = 0;
      this.text(socket, {
        type: "player.hello",
        protocolVersion: 1,
        playerVersion: this.deps.playerVersion,
      });
    };
    socket.onmessage = (event) => this.onMessage(socket, event.data);
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.retry();
    };
  }

  private retry(): void {
    if (!this.wanted || this.timer !== undefined) return;
    const delay = RETRY_MS[Math.min(this.failures, RETRY_MS.length - 1)]!;
    this.failures += 1;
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
