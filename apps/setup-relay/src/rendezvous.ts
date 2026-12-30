import { DurableObject } from "cloudflare:workers";
import { CloseCode, ownerToken, sha256, SLOT_LIFETIME_MS } from "./protocol";

const ENVELOPE_SENT = "envelope-sent";

export type DeliveryResult = "delivered" | "stored" | "occupied" | "closed";

// A dropped network can leave a socket that looks open for minutes, so a send
// proves nothing. The Player closes its socket when it has the envelope, and
// that close frame is the acknowledgement. This is how long a delivery waits
// for it before it reports the envelope as held.
export const ACKNOWLEDGE_TIMEOUT_MS = 5_000;

// One instance holds one rendezvous slot. A slot opens on first use, accepts
// one envelope, holds it until a Player acknowledges it, and is deleted when it
// expires. The Player socket hibernates while it waits. Players keep it open
// with WebSocket ping frames, which the runtime answers without waking the
// object and which are not billed.
export class Rendezvous extends DurableObject<Env> {
  // Set while a delivery waits for the acknowledgement of its envelope.
  private acknowledged: (() => void) | undefined;

  // Only the Worker calls this, with a WebSocket upgrade from the Player.
  async fetch(request: Request): Promise<Response> {
    const owner = await ownerHash(ownerToken(request.headers));
    if (await this.isClosed()) return new Response(null, { status: 410 });
    if (!(await this.isOwner(owner)))
      return new Response(null, { status: 409 });
    if (owner !== null) await this.ctx.storage.put("owner", owner);

    for (const previous of this.ctx.getWebSockets()) {
      previous.close(CloseCode.replaced, "Replaced by a newer connection.");
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);

    const envelope = await this.ctx.storage.get<string>("envelope");
    if (envelope !== undefined) this.send(server, envelope);
    return new Response(null, { status: 101, webSocket: client });
  }

  async deliver(envelope: string): Promise<DeliveryResult> {
    if (await this.isClosed()) return "closed";
    if ((await this.ctx.storage.get("envelope")) !== undefined) {
      return "occupied";
    }

    await this.ctx.storage.put("envelope", envelope);
    // A replaced socket stays listed until its close completes.
    const player = this.ctx
      .getWebSockets()
      .find((socket) => socket.readyState === WebSocket.OPEN);
    if (player === undefined) return "stored";

    const acknowledged = new Promise<DeliveryResult>((resolve) => {
      const timer = setTimeout(() => resolve("stored"), ACKNOWLEDGE_TIMEOUT_MS);
      this.acknowledged = () => {
        clearTimeout(timer);
        resolve("delivered");
      };
    });
    this.send(player, envelope);
    try {
      return await acknowledged;
    } finally {
      this.acknowledged = undefined;
    }
  }

  // Rotation abandons the recipient keys. Retain the same terminal marker
  // as delivery, including when no Player has connected yet, so a page that
  // already resolved the code cannot reopen or fill the abandoned slot.
  // Returns false, and changes nothing, for anyone but the owner.
  async revoke(token: string | null): Promise<boolean> {
    const owner = await ownerHash(token);
    if (!(await this.isOwner(owner))) return false;
    if (await this.isClosed()) return true;
    await this.markClosed();
    for (const socket of this.ctx.getWebSockets()) {
      socket.close(CloseCode.expired, "Revoked.");
    }
    return true;
  }

  async alarm(): Promise<void> {
    for (const socket of this.ctx.getWebSockets()) {
      socket.close(CloseCode.expired, "Expired.");
    }
    await this.ctx.storage.deleteAll();
  }

  // Players send no data messages; keepalive uses ping frames.
  webSocketMessage(socket: WebSocket): void {
    socket.close(CloseCode.unexpectedMessage, "Unexpected message.");
  }

  // A close frame from a socket that was sent the envelope means the Player
  // read it, because frames arrive in order. A connection that just broke has
  // no close frame, so the envelope stays for the next connection.
  async webSocketClose(
    socket: WebSocket,
    code: number,
    _reason: string,
    wasClean: boolean,
  ): Promise<void> {
    if (!wasClean || code === CloseCode.abnormal) return;
    if (socket.deserializeAttachment() !== ENVELOPE_SENT) return;
    await this.markClosed();
    this.acknowledged?.();
  }

  // The first Player that sends a token owns the slot. A slot without an owner
  // belongs to a Player from before the token, so any connection may use it.
  private async isOwner(owner: string | null): Promise<boolean> {
    const current = await this.ctx.storage.get<string>("owner");
    return current === undefined || current === owner;
  }

  private send(socket: WebSocket, envelope: string): void {
    // The attachment survives hibernation.
    socket.serializeAttachment(ENVELOPE_SENT);
    socket.send(envelope);
    socket.close(CloseCode.delivered, "Delivered.");
  }

  private async isClosed(): Promise<boolean> {
    const expiresAt = await this.ctx.storage.get<number>("expiresAt");
    if (expiresAt === undefined) {
      const at = Date.now() + SLOT_LIFETIME_MS;
      await this.ctx.storage.put("expiresAt", at);
      await this.ctx.storage.setAlarm(at);
      return false;
    }
    if (Date.now() >= expiresAt) return true;
    return (await this.ctx.storage.get("delivered")) === true;
  }

  // The slot stays until it expires so a later delivery is refused. Keep
  // the existing storage key for slots written by older relay versions.
  private async markClosed(): Promise<void> {
    await this.ctx.storage.delete("envelope");
    await this.ctx.storage.put("delivered", true);
  }
}

async function ownerHash(token: string | null): Promise<string | null> {
  return token === null ? null : sha256(token);
}
